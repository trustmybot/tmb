// What proves that a hook belongs to a main chat the user opened: each fact Claude Code gives, and each run that lacks one.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobEnrollment, type ChatPorts, type HostProcess, isUserChat } from "../../../../src/adapters/claude-code/botob-chat.ts";
import { executableIn } from "../../../lib/stand-in-process.ts";

setDefaultTimeout(30_000);

const ID = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
const CLAUDE = 40;
let folder: string;

beforeEach(() => void (folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-chat-")))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const DESKTOP_PROGRAM = "/Users/me/Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude";
const DESKTOP_ARGS = `${DESKTOP_PROGRAM} --args-from-env`;
const DESKTOP: HostProcess[] = [
  { pid: CLAUDE, parent: 30, terminal: null, program: DESKTOP_PROGRAM },
  { pid: 30, parent: 20, terminal: null, program: "/Applications/Claude.app/Contents/Helpers/disclaimer" },
  { pid: 20, parent: 1, terminal: null, program: "/Applications/Claude.app/Contents/MacOS/Claude" },
];
const TERMINAL: HostProcess[] = [
  { pid: CLAUDE, parent: 30, terminal: "ttys001", program: "claude" },
  { pid: 30, parent: 20, terminal: "ttys001", program: "-zsh" },
  { pid: 20, parent: 1, terminal: null, program: "/Applications/Terminal.app/Contents/MacOS/Terminal" },
];

type Case = { entry?: string; env?: NodeJS.ProcessEnv; processes?: HostProcess[]; args?: string | null; listed?: object[]; slowMs?: number };

function proves({ entry = "claude-desktop", env = {}, processes = entry === "cli" ? TERMINAL : DESKTOP, args = entry === "cli" ? "claude --resume" : DESKTOP_ARGS, listed = [{ sessionId: ID, pid: CLAUDE, kind: "interactive" }], slowMs = 0 }: Case = {}): boolean {
  let now = 0;
  const ports = { processes: () => processes, argumentsOf: () => args, sessions: () => ((now += slowMs), listed), now: () => now } as ChatPorts;
  const project = path.join(folder, "project");
  return isUserChat({ hostSessionId: ID, projectDir: project, parentPid: CLAUDE, env: { CLAUDE_CONFIG_DIR: folder, CLAUDE_CODE_ENTRYPOINT: entry, CLAUDE_PID: String(CLAUDE), ...env } }, 1_000, ports);
}

test("a listed interactive chat of the desktop app or of a terminal is the user's", () => {
  expect([proves(), proves({ entry: "cli" }), proves({ env: { CLAUDE_CODE_SESSION_ATTENDED: "1" } })]).toEqual([true, true, true]);
});

test("the folder a chat was opened in is the project dir Claude Code names, and none without it", () => {
  expect([botobEnrollment.openedFolder({ CLAUDE_PROJECT_DIR: "/a/project", PWD: "/a/project/src" }), botobEnrollment.openedFolder({ PWD: "/a/project" })]).toEqual(["/a/project", null]);
});

test.each<[string, Case]>([
  ["an entry point of a program", { entry: "sdk-ts" }],
  ["no entry point", { env: { CLAUDE_CODE_ENTRYPOINT: undefined } }],
  ["an unattended session", { env: { CLAUDE_CODE_SESSION_ATTENDED: "0" } }],
  ["a Claude Code other than the hook's parent", { env: { CLAUDE_PID: "41" } }],
  ["a Claude Code that names no process", { env: { CLAUDE_PID: undefined } }],
  ["processes that could not be read", { processes: [] }],
  ["a line of processes with a gap", { processes: DESKTOP.slice(0, 2) }],
  ["a desktop chat below no desktop app", { processes: TERMINAL }],
  ["a terminal chat without a terminal", { entry: "cli", processes: TERMINAL.map((each) => ({ ...each, terminal: null })) }],
  ["a run below another Claude Code", { processes: [{ pid: CLAUDE, parent: 35, terminal: null, program: "claude" }, { pid: 35, parent: 30, terminal: null, program: "/home/me/.local/share/claude/versions/2.1.358" }, ...DESKTOP.slice(1)] }],
  ["arguments that could not be read", { args: null }],
  ["no listed session", { listed: [] }],
  ["another listed session", { listed: [{ sessionId: "other", pid: CLAUDE, kind: "interactive" }] }],
  ["a session listed for another process", { listed: [{ sessionId: ID, pid: 41, kind: "interactive" }] }],
  ["a background session", { listed: [{ sessionId: ID, pid: CLAUDE, kind: "background" }] }],
  ["a session of no kind", { listed: [{ sessionId: ID, pid: CLAUDE }] }],
  ["an answer past the time there is", { slowMs: 1_000 }],
])("%s is not proven", (_name, given) => expect(proves(given)).toBe(false));

const inTerminal = (args: string, program = "claude"): boolean =>
  proves({ entry: "cli", args: `${program}${args === "" ? "" : ` ${args}`}`, processes: [{ ...TERMINAL[0]!, program }, ...TERMINAL.slice(1)] });

test.each([
  "-p", "--print", "-cp hi", "-pc hi", "--agent worker", "--agent=worker", "--agents {}", '--settings {"agent":"reviewer"}', "--settings=a.json", "--setting-sources user",
  "--agent-id r@t --agent-name r --team-name t", "--bg", "--background", "--remote-control", "--output-format json", "--input-format=stream-json", "--args-from-env",
  "--some-new-option", "--model-x", "-x", "-cx", "-c=hi", "--", "-", "--model opus -p", "a prompt that names --print", "constructor --constructor",
])("a Claude Code started with %s is not proven", (options) => expect(inTerminal(options)).toBe(false));

test.each([
  "", "-c", "--continue", `-r ${ID}`, `--resume ${ID}`, `--resume=${ID}`, "-rc", "--model x", "--model x a first prompt", "--permission-mode plan", "--resume my-p",
  "-c --fork-session --dangerously-skip-permissions", "--allowedTools Bash(git:*) Edit --add-dir ../lib", "-w --tmux=classic", "-n desk-a -d",
])("one started in a terminal with '%s' is", (options) => expect(inTerminal(options)).toBe(true));

test("the program's own path is never read as options, and options after it are", () => {
  for (const program of ["/Users/me/.local/share/claude/versions/2.1.358", "/Users/me/my -p folder/claude"]) {
    expect([inTerminal("", program), inTerminal("-c", program), inTerminal("-p", program)]).toEqual([true, true, false]);
  }
});

test("the desktop app's chat shows only that its options are hidden, which passes there alone, below the app", () => {
  expect(proves({ args: DESKTOP_ARGS })).toBe(true);
  expect(proves({ args: DESKTOP_PROGRAM })).toBe(true);
  expect(proves({ args: `${DESKTOP_ARGS} --print` })).toBe(false);
  expect(proves({ args: DESKTOP_ARGS, processes: [DESKTOP[0]!, { pid: 30, parent: 1, terminal: null, program: "/bin/zsh" }] })).toBe(false);
  expect(proves({ entry: "cli", args: DESKTOP_ARGS, processes: [{ ...DESKTOP[0]!, terminal: "ttys001" }, ...DESKTOP.slice(1)] })).toBe(false);
});

test.skipIf(process.platform === "win32").each([
  ["ignores SIGTERM", "trap '' TERM\nexec sleep 5"],
  ["leaves a child that keeps its output open", "sleep 5 &\necho '[]'"],
])("a claude that %s holds the check no longer than its time", (_name, script) => {
  const bin = path.join(folder, "bin");
  executableIn(bin, "claude", `#!/bin/sh\n${script}\n`);
  const chat = { hostSessionId: ID, projectDir: folder, parentPid: CLAUDE, env: { PATH: `${bin}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: folder, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_PID: String(CLAUDE) } };
  const began = performance.now();
  expect(isUserChat(chat, 500, { processes: () => TERMINAL, argumentsOf: () => "claude" })).toBe(false);
  expect(performance.now() - began).toBeLessThan(2_000);
});

test.each([["settings.json"], [path.join("project", ".claude", "settings.json")], [path.join("project", ".claude", "settings.local.json")]])("a chat that %s starts as a configured agent is not proven, and neither is one whose settings cannot be read", (name) => {
  const file = path.join(folder, name);
  mkdirSync(path.dirname(file), { recursive: true });
  for (const text of ['{"agent":"reviewer"}', "{"]) {
    writeFileSync(file, text);
    expect(proves()).toBe(false);
  }
  writeFileSync(file, "{}");
  expect(proves()).toBe(true);
});
