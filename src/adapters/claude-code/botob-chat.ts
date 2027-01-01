// Whether the hook's process belongs to a main chat the user opened in Claude Code's desktop app or in a terminal. tmb's check is
// the only gate of a Claude chat's registration in BoToB, and a program a chat runs inherits the chat's variables, so what Claude
// Code says in the environment is compared with its own list of sessions and with the processes above the hook.
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { BotobChat, DirectBotobEnrollment } from "../host-adapter.ts";
import { hostFolder, readJsonObject } from "../common/index.ts";
import { FILES, HOST_COMMAND, HOST_ID } from "./host.ts";
import { listedSessions } from "./session-names.ts";
import { BOTOB_ENROLL_HOOKS } from "./settings.ts";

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

/** The options of a headless or background run, and of a session started as a configured agent. Claude Code's desktop app hides its own. */
const NOT_A_MAIN_CHAT = /(?:^|\s)(?:-[a-zA-Z]*p|--print|--agent|--bg|--background|--input-format|--output-format)(?=[\s=]|$)/;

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
    if (args === null || NOT_A_MAIN_CHAT.test(args)) return false;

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
  nameOf: (hostSessionId) => `cc-${hostSessionId}`,
  isUserChat: (chat, timeoutMs) => isUserChat(chat, timeoutMs),
};
