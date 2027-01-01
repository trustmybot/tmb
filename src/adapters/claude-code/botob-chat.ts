// Whether the hook's process belongs to a main chat the user opened in Claude Code's desktop app or in a terminal. tmb's check is
// the only gate of a Claude chat's registration in BoToB, and a program a chat runs inherits the chat's variables, so what Claude
// Code says in the environment is compared with its own list of sessions and with the processes above the hook.
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { BotobChat, BotobGroupPosts, DirectBotobEnrollment } from "../host-adapter.ts";
import { hostFolder, readJsonObject } from "../common/index.ts";
import { FILES, GROUP_POSTS_MAX_BYTES, HOST_COMMAND, HOST_ID } from "./host.ts";
import { listedSessions } from "./session-names.ts";
import { BOTOB_ENROLL_HOOKS, BOTOB_POSTS_HOOK } from "./settings.ts";

/** What CLAUDE_CODE_ENTRYPOINT says in the desktop app and in a terminal. */
const DESKTOP = "claude-desktop";
const TERMINAL = "cli";

export type HostProcess = { pid: number; parent: number; terminal: string | null; program: string };
export type ChatPorts = {
  processes?: (timeoutMs: number) => HostProcess[];
  argumentsOf?: (pid: number, timeoutMs: number) => string | null;
  sessions?: typeof listedSessions;
  now?: () => number;
};

function ps(args: readonly string[], timeout: number): string | null {
  const reply = spawnSync("/bin/ps", ["-ww", ...args], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] });
  return reply.error || reply.status !== 0 ? null : reply.stdout;
}

function runningProcesses(timeoutMs: number): HostProcess[] {
  return (ps(["-ax", "-o", "pid=,ppid=,tty=,comm="], timeoutMs) ?? "").split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), parent: Number(match[2]), terminal: /^\?+$/.test(match[3]!) ? null : match[3]!, program: match[4]!.trim() }];
  });
}

const argumentsOfProcess = (pid: number, timeoutMs: number): string | null => ps(["-p", String(pid), "-o", "args="], timeoutMs);

/** The process `pid` and those above it, nearest first; empty when the line does not reach the system's first process. */
function lineage(pid: number, processes: readonly HostProcess[]): HostProcess[] {
  const byPid = new Map(processes.map((each) => [each.pid, each]));
  const line: HostProcess[] = [];
  for (let current = pid; current > 1;) {
    const found = byPid.get(current);
    if (found === undefined || line.includes(found)) return [];
    line.push(found);
    current = found.parent;
  }
  return line;
}

const isClaudeCode = ({ program }: HostProcess): boolean => path.basename(program) === HOST_COMMAND || /\/claude\/versions\/[^/]+$/.test(program);
const isDesktopApp = ({ program }: HostProcess): boolean => /\/Claude[^/]*\.app\/Contents\//.test(program);

/**
 * The options of an interactive chat the user opens, from code.claude.com/docs/en/cli-reference. Any other refuses, also one a later
 * Claude Code adds: `--settings` and `--setting-sources` can name an agent, and the rest are of print mode, background and cloud runs, agents,
 * teams, remote control, or replace what Claude Code says to the model.
 */
const INTERACTIVE_OPTIONS: ReadonlySet<string> = new Set([
  "-c", "--continue", "-r", "--resume", "--fork-session", "--session-id", "--from-pr", "-n", "--name",
  "--model", "--fallback-model", "--effort", "--autocompact",
  "--permission-mode", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--disable-slash-commands",
  "--add-dir", "--mcp-config", "--strict-mcp-config", "--plugin-dir",
  "-w", "--worktree", "--tmux", "--ide", "--chrome", "--no-chrome", "--ax-screen-reader",
  "--verbose", "-d", "--debug", "--debug-file",
]);
/** All that the desktop app lets `ps` show of its chat's options; the others are in a variable of that process. */
const HIDDEN_OPTIONS = "--args-from-env";

/** The options in a word of the command line: none in a value or a prompt, each letter of a bundle such as `-rc`. */
function optionsIn(word: string): string[] {
  if (!word.startsWith("-")) return [];
  return /^-[a-zA-Z]+$/.test(word) ? [...word.slice(1)].map((letter) => `-${letter}`) : [word.startsWith("--") ? word.split("=", 1)[0]! : word];
}

/** Whether each option is known to be an interactive chat's. `ps` gives one line without quoting, so a dash before a word of the first prompt refuses too. */
function isInteractive(args: string, { program }: HostProcess, entry: string): boolean {
  const options = args === program || args.startsWith(`${program} `) ? args.slice(program.length) : args;
  return options.split(/\s+/).flatMap(optionsIn).every((option) => INTERACTIVE_OPTIONS.has(option) || (entry === DESKTOP && option === HIDDEN_OPTIONS));
}

/** Whether the settings start every session here as a configured agent, which the processes do not show. */
function startsAsAgent({ projectDir, env }: BotobChat): boolean {
  const files = [path.join(hostFolder(env, "CLAUDE_CONFIG_DIR", ".claude"), "settings.json"), path.join(projectDir, ".claude", "settings.json"), path.join(projectDir, FILES.settings)];
  return files.some((file) => readJsonObject(file).agent !== undefined);
}

export function isUserChat(chat: BotobChat, timeoutMs: number, { processes = runningProcesses, argumentsOf = argumentsOfProcess, sessions = listedSessions, now = Date.now }: ChatPorts = {}): boolean {
  const { hostSessionId, env, parentPid } = chat;
  const entry = env.CLAUDE_CODE_ENTRYPOINT;
  const end = now() + timeoutMs;
  const left = () => Math.max(1, Math.floor(end - now()));
  try {
    if (entry !== DESKTOP && entry !== TERMINAL) return false;
    if (env.CLAUDE_PID !== String(parentPid) || (env.CLAUDE_CODE_SESSION_ATTENDED !== undefined && env.CLAUDE_CODE_SESSION_ATTENDED !== "1")) return false;
    if (startsAsAgent(chat)) return false;

    const [claude, ...above] = lineage(parentPid, processes(left()));
    if (claude === undefined || above.some(isClaudeCode)) return false;
    if (entry === DESKTOP ? !above.some(isDesktopApp) : claude.terminal === null) return false;
    const args = argumentsOf(parentPid, left());
    if (args === null || !isInteractive(args.trim(), claude, entry)) return false;

    const binary = Bun.which(HOST_COMMAND, { PATH: env.PATH ?? "" }) ?? env.CLAUDE_CODE_EXECPATH ?? null;
    const listed = sessions(env, left(), binary).filter(({ sessionId }) => sessionId === hostSessionId);
    return listed.length === 1 && listed[0]!.pid === parentPid && listed[0]!.kind === "interactive" && now() < end;
  } catch {
    return false;
  }
}

export const botobEnrollment: DirectBotobEnrollment = {
  hooks: BOTOB_ENROLL_HOOKS,
  capability: "claude_enrollment_v2",
  hostApp: HOST_ID,
  openedFolder: (env) => env.CLAUDE_PROJECT_DIR ?? null,
  isUserChat: (chat, timeoutMs) => isUserChat(chat, timeoutMs),
};

export const botobGroupPosts: BotobGroupPosts = { hook: BOTOB_POSTS_HOOK, maxBytes: GROUP_POSTS_MAX_BYTES };
