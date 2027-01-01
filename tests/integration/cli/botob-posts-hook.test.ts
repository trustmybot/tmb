// `tmb hook botob-posts`: whether BoToB's shared program takes the hook's place to give a Claude Code chat its unread group posts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { ChatRefusal, prepareBotobGroupPosts, type Runtime } from "../../../src/cli/program/index.ts";
import type { BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { openRecord, withRecordAt } from "../../lib/record.ts";
import { BTB_CAPABILITIES_EXIT_ZERO, BTB_CAPABILITIES_GROUPS, capabilitiesAnswer, placeSharedBtb, runtimeAnswer } from "../../lib/shared-btb.ts";
import { type ClaudeHook, standInClaude } from "../../lib/stand-in-claude.ts";

setDefaultTimeout(30_000);

const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
const other = "00000000-0000-4000-8000-000000000002";
const silent = { out: "", err: "", status: 0 };

let scratch: string;
let project: string;
let home: string;
let botobHome: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-posts-")));
  project = path.join(scratch, "project");
  home = path.join(scratch, "home");
  botobHome = path.join(home, ".btb");
  mkdirSync(project);
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  openRecord({ host_roles: { "claude-code": "planner", codex: "planner" }, sync: { enabled: false } }, project).close();
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const open = (over: object = {}) => withRecordAt(project, (store) => store.openSession({ host: "claude-code", hostSessionId: chat, role: "planner", launchFolder: ".", ...over }));
const register = (sessionId = open()) => withRecordAt(project, (store) => store.botobDelivery.saveBinding({ sessionId, hostSessionId: chat, name: `cc-${chat}`, bindingRef: "b".repeat(32), scope: project, verifiedAt: new Date().toISOString() }));
/** As BoToB does before the first group exists. */
const useGroups = () => {
  mkdirSync(botobHome, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(botobHome, "groups-in-use"), "");
};

describe.skipIf(process.platform !== "darwin")("in a real process below a stand-in Claude Code", () => {
  const args = "group-unread --hook --max-bytes 9000";
  const answer = { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "a post" } };
  const input = { session_id: "", cwd: "", hook_event_name: "UserPromptSubmit", prompt: "hi" };

  function fixture(capabilities: readonly string[] = BTB_CAPABILITIES_GROUPS) {
    const env = { HOME: home, TMB_STATE_DIR: path.join(home, "state"), CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"), BTB_HOME: botobHome, CLAUDE_PROJECT_DIR: project, TMB_TEST: "1", TMB_NO_UPDATE: "1", TMB_NO_FEEDBACK: "1" };
    const claude = standInClaude(scratch);
    const shared = placeSharedBtb(home);
    shared.answer("capabilities", capabilitiesAnswer(capabilities));
    shared.answer("group-unread", answer);
    const event = { ...input, session_id: chat, cwd: project };
    const run = (over: Partial<ClaudeHook> = {}) => claude.run({ event: "botob-posts", sessionId: chat, cwd: project, input: event, ...over, env: { ...env, ...over.env } });
    const posts = () => shared.calls().filter((call) => call.args.startsWith("group-unread"));
    return { claude, shared, run, posts, event };
  }

  test.each([["the desktop app", false], ["a terminal", true]])("in %s the program takes the hook's own process, gets the event unread and the host's own streams, and its answer is the hook's", (_name, terminal) => {
    register();
    useGroups();
    const f = fixture();
    f.shared.complainOnPosts("a word on standard error");
    const { pid, out, err, status } = f.run({ terminal });
    expect({ out, err, status }).toEqual({ out: JSON.stringify(answer), err: "a word on standard error", status: 0 });
    expect(f.posts()).toEqual([{ args, botobHome, locked: false, input: JSON.stringify(f.event) }]);
    expect(f.shared.askedForPostsWith()).toEqual({ parent: pid, cwd: project, sessionId: chat, scope: project, streams: Array(3).fill("socket blocking") });
    expect(f.claude.lists()).toBe(0);
  });

  test("a chat not registered yet is checked as for a registration, gets its posts, and nothing of it is kept", () => {
    open();
    useGroups();
    const f = fixture();
    expect(f.run()).toMatchObject({ out: JSON.stringify(answer), status: 0 });
    expect([f.claude.lists(), f.posts().length]).toEqual([1, 1]);
    expect(existsSync(path.join(home, "state", "botob-releases"))).toBe(false);
  });

  test("without the file no process is started, for a registered chat and for another", () => {
    const sessionId = open();
    const f = fixture();
    expect(f.run()).toMatchObject(silent);
    register(sessionId);
    expect(f.run()).toMatchObject(silent);
    expect([f.shared.calls(), f.claude.lists()]).toEqual([[], 0]);
  });

  test("a program without the capability is asked what it can do and nothing more", () => {
    register();
    useGroups();
    const f = fixture(BTB_CAPABILITIES_EXIT_ZERO);
    expect(f.run()).toMatchObject(silent);
    expect(f.shared.calls().map((call) => call.args)).toEqual(["capabilities --json", "runtime --json"]);
  });

  test.each<[string, (shared: ReturnType<typeof placeSharedBtb>) => void]>([
    ["is missing", ({ program }) => unlinkSync(program)],
    ["others can write", ({ program }) => chmodSync(program, 0o777)],
    ["does not answer", ({ refuse }) => refuse("capabilities")],
    ["cannot use its store", ({ answer: give }) => give("runtime", runtimeAnswer({ compatibility: { client_store: "incompatible", server_store: "not_applicable" } }))],
  ])("a program that %s leaves the prompt alone", (_name, spoil) => {
    register();
    useGroups();
    const f = fixture();
    spoil(f.shared);
    expect(f.run()).toMatchObject(silent);
    expect(f.posts()).toEqual([]);
  });

  test("a program that is slow to say what it can do holds the prompt for about 2 seconds and is not asked for posts", () => {
    register();
    useGroups();
    const f = fixture();
    f.shared.delay("capabilities", 8);
    const { ms, ...told } = f.run();
    expect(told).toMatchObject(silent);
    expect(ms).toBeGreaterThan(1_500);
    expect(ms).toBeLessThan(5_000);
    expect(f.posts()).toEqual([]);
  });

  test("a held writer lock changes nothing", () => {
    register();
    useGroups();
    mkdirSync(`${botobHome}.tmb-writer.lock`);
    const f = fixture();
    expect(f.run()).toMatchObject({ out: JSON.stringify(answer), status: 0 });
    expect(f.posts()).toMatchObject([{ args, locked: true }]);
    expect(existsSync(`${botobHome}.tmb-writer.lock`)).toBe(true);
  });

  test.each<[string, Partial<ClaudeHook>]>([
    ["a headless run started in the chat", { options: ["-p"] }],
    ["a Claude Code started by another one", { nested: true }],
    ["a background session", { kind: "background" }],
    ["a headless run", { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }],
    ["a session the host lists under another id", { listedId: other }],
    ["a role's start", { env: { TMB_START_ID: "start-1" } }],
    ["an unattended run", { env: { TMB_UNATTENDED: "1" } }],
    ["another host's session", { env: { CODEX_THREAD_ID: "other" } }],
  ])("%s gets nothing and runs nothing of BoToB", (_name, over) => {
    open();
    useGroups();
    const f = fixture();
    expect(f.run(over)).toMatchObject(silent);
    expect(f.shared.calls()).toEqual([]);
  });
});

describe("before it hands over", () => {
  const adapter = adapterById("claude-code");

  function fixture({ env = {}, id = chat, compiled = true, channel = "dev", platform = "darwin", isUserChat = true, chatMs = 0, programMs = 0, status = "ready", capabilities = BTB_CAPABILITIES_GROUPS }: {
    env?: Record<string, string | undefined>; id?: string; compiled?: boolean; channel?: string; platform?: string; isUserChat?: boolean; chatMs?: number; programMs?: number; status?: string; capabilities?: readonly string[];
  } = {}) {
    const stateDir = path.join(home, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const program = path.join(home, ".local", "bin", "btb");
    const asked = { chats: 0, programs: 0 };
    const clock = { ms: Date.now() };
    const started = clock.ms;
    const runtime = {
      env: { HOME: home, CLAUDE_CODE_SESSION_ID: id, CLAUDE_PROJECT_DIR: project, ...env }, compiled, installed: compiled ? "/bin/tmb-dev" : null,
      ports: { platform, ppid: 42 }, cwd: () => project, updaterOptions: () => ({ program: { channel }, stateDir }),
    } as unknown as Runtime;
    const host = { ...adapter, id: adapter.id, sessionIdVariable: adapter.sessionIdVariable, sessionProject: () => project, botobGroupPosts: adapter.botobGroupPosts,
      botobEnrollment: { ...adapter.botobEnrollment!, isUserChat: () => (asked.chats++, clock.ms += chatMs, isUserChat) } } as unknown as typeof adapter;
    const prepare = () => prepareBotobGroupPosts(runtime, host, started, {
      inspect: () => (asked.programs++, clock.ms += programMs, { status, capabilities, executable: program } as unknown as BotobRuntime),
      now: () => clock.ms,
    });
    return { prepare, asked, program, stateDir };
  }

  test("hands over the program itself, with no shell, and the variables of a registration", () => {
    register();
    useGroups();
    const f = fixture({ env: { TMB_HANDED_OVER: "1", KEPT: "yes" } });
    const given = f.prepare();
    expect(given).toEqual({
      file: f.program, args: [f.program, "group-unread", "--hook", "--max-bytes", "9000"],
      env: { HOME: home, BTB_HOME: botobHome, BTB_MAIN_SESSION_ID: chat, BTB_ENROLL_SCOPE: project, CLAUDE_CODE_SESSION_ID: chat, CLAUDE_PROJECT_DIR: project, KEPT: "yes" },
    });
    expect(f.asked).toEqual({ chats: 0, programs: 1 });
    expect(readdirSync(f.stateDir)).toEqual([]);
  });

  test.each<[string, () => void]>([
    ["no file", () => mkdirSync(botobHome, { mode: 0o700 })],
    ["no data folder", () => {}],
    ["a folder of the file's name", () => mkdirSync(path.join(botobHome, "groups-in-use"), { recursive: true, mode: 0o700 })],
    ["a link of the file's name", () => { mkdirSync(botobHome, { mode: 0o700 }); writeFileSync(path.join(scratch, "file"), ""); symlinkSync(path.join(scratch, "file"), path.join(botobHome, "groups-in-use")); }],
  ])("%s asks neither the processes nor the program, also for a chat not registered yet", (_name, prepare) => {
    open();
    prepare();
    const f = fixture();
    expect(f.prepare()).toBeNull();
    expect(f.asked).toEqual({ chats: 0, programs: 0 });
  });

  test.each<[string, Parameters<typeof fixture>[0], object?]>([
    ["a source run", { compiled: false }],
    ["another channel", { channel: "stable" }],
    ["another system", { platform: "linux" }],
    ["an unattended run", { env: { TMB_UNATTENDED: "1" } }],
    ["a role's start", { env: { TMB_START_ANYTHING: "" } }],
    ["a local model's session", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
    ["another host's session", { env: { CODEX_THREAD_ID: "other" } }],
    ["a program a Codex session runs", { env: { CODEX_CI: "1" } }],
    ["a process with a relative home", { env: { HOME: "home" } }],
    ["a BoToB folder that is no absolute path", { env: { BTB_HOME: "btb" } }],
    ["a session id that is none", { id: "../../x" }],
    ["a session with no row", { id: other }],
    ["a worker", {}, { role: "worker" }],
    ["a reviewer", {}, { role: "reviewer" }],
    ["a chat in a worktree of a task", {}, { startedInTask: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }],
    ["a chat first opened in a subfolder", {}, { launchFolder: "src" }],
    ["a chat whose Claude Code does not name the folder it was opened in", { env: { CLAUDE_PROJECT_DIR: undefined } }],
  ])("%s is refused before anything is asked", (_name, given, row = {}) => {
    open(row);
    useGroups();
    const f = fixture(given);
    expect(f.prepare()).toBeNull();
    expect(f.asked).toEqual({ chats: 0, programs: 0 });
  });

  test("so are an ended session and a child session", () => {
    useGroups();
    const id = open();
    open({ hostSessionId: other, parentId: id });
    withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
    for (const given of [{}, { id: other }]) {
      const f = fixture(given);
      expect(f.prepare()).toBeNull();
      expect(f.asked).toEqual({ chats: 0, programs: 0 });
    }
  });

  test("a chat opened elsewhere gets nothing until tmb holds it as registered", () => {
    const sessionId = open();
    useGroups();
    const opened = path.join(project, "src");
    mkdirSync(opened);
    const given = { env: { CLAUDE_PROJECT_DIR: opened } };
    const before = fixture(given);
    expect(before.prepare()).toBeNull();
    expect(before.asked).toEqual({ chats: 0, programs: 0 });
    register(sessionId);
    expect(fixture(given).prepare()?.env.BTB_ENROLL_SCOPE).toBe(project);
  });

  test("a registration from before the chat's last start is no longer enough", async () => {
    register();
    useGroups();
    await Bun.sleep(2);
    const f = fixture({ isUserChat: false });
    new ChatRefusal(path.join(f.stateDir, "botob-releases"), "claude-code", chat).keepStart(Date.now());
    expect(f.prepare()).toBeNull();
    expect(f.asked).toEqual({ chats: 1, programs: 0 });
  });

  test.each<[string, Parameters<typeof fixture>[0], object]>([
    ["a chat that is not proven", { isUserChat: false }, { chats: 1, programs: 0 }],
    ["a proof that took the time there is", { chatMs: 2_000 }, { chats: 1, programs: 0 }],
    ["a program that took the time there is", { programMs: 2_000 }, { chats: 1, programs: 1 }],
    ["a blocked program", { status: "blocked" }, { chats: 1, programs: 1 }],
    ["a store that is not made yet", { status: "empty" }, { chats: 1, programs: 1 }],
    ["a program without the capability", { capabilities: BTB_CAPABILITIES_EXIT_ZERO }, { chats: 1, programs: 1 }],
  ])("%s gives nothing, keeps nothing, and the next prompt asks again", (_name, given, asked) => {
    open();
    useGroups();
    for (let prompt = 0; prompt < 3; prompt++) {
      const f = fixture(given);
      expect(f.prepare()).toBeNull();
      expect(f.asked).toEqual(asked as typeof f.asked);
      expect(readdirSync(f.stateDir)).toEqual([]);
    }
    expect(fixture().prepare()).not.toBeNull();
  });
});
