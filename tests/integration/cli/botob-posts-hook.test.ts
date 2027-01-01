// `tmb hook botob-posts`: whether BoToB's shared program takes the hook's place to give a Claude Code chat its unread group posts, and
// whether tmb's native helper does to give them to a Codex chat.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { ChatRefusal, prepareBotobGroupPosts, prepareCodexGroupPosts, type Runtime } from "../../../src/cli/program/index.ts";
import type { BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { openRecord, withRecordAt } from "../../lib/record.ts";
import { BTB_CAPABILITIES_EXIT_ZERO, BTB_CAPABILITIES_GROUPS, builtEnrollmentHelper, capabilitiesAnswer, compiled, enrollmentAnswer, placeSharedBtb, runtimeAnswer, startCodex } from "../../lib/shared-btb.ts";
import { type ClaudeHook, standInClaude } from "../../lib/stand-in-claude.ts";
import { executableIn, until } from "../../lib/stand-in-process.ts";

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

  test("an answer of 200,000 bytes arrives whole", () => {
    register();
    useGroups();
    const f = fixture();
    const long = { hookSpecificOutput: { ...answer.hookSpecificOutput, additionalContext: "a".repeat(200_000) } };
    f.shared.answer("group-unread", long);
    expect(f.run()).toMatchObject({ out: JSON.stringify(long), err: "", status: 0 });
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

/** Runs its arguments with pipes as standard output and error, and prints how the process left each, as a program that takes its place would find it. */
const STREAM_MODES_SOURCE = String.raw`
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
int main(int argc, char **argv) {
  int out[2], err[2], status = 0;
  pid_t child;
  if (argc < 2 || pipe(out) || pipe(err)) return 1;
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, out[1], 1);
  posix_spawn_file_actions_adddup2(&actions, err[1], 2);
  if (posix_spawn(&child, argv[1], &actions, 0, argv + 1, environ) || waitpid(child, &status, 0) < 0) return 1;
  for (int at = 0; at < 2; at++) puts(fcntl(at ? err[1] : out[1], F_GETFL) & O_NONBLOCK ? "nonblocking" : "blocking");
  return status != 0;
}
`;

test.skipIf(process.platform !== "darwin")("tmb's entry leaves standard output and error as they were given until it writes to them", () => {
  const modesAfter = (...args: string[]) => {
    const env = { PATH: "/usr/bin:/bin", HOME: home, TMB_STATE_DIR: path.join(home, "state"), CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"), BTB_HOME: botobHome, TMB_TEST: "1", TMB_NO_UPDATE: "1", TMB_NO_FEEDBACK: "1" };
    const entry = path.resolve(import.meta.dir, "../../../src/cli/index.ts");
    const { exitCode, stdout } = Bun.spawnSync([compiled("stream-modes", STREAM_MODES_SOURCE), process.execPath, entry, ...args], { cwd: project, env, stdin: new Blob(["{}"]) });
    return { exitCode, modes: stdout.toString().trim().split("\n") };
  };
  for (const host of ["claude-code", "codex"]) expect(modesAfter("hook", "--host", host, "botob-posts")).toEqual({ exitCode: 0, modes: ["blocking", "blocking"] });
  expect(modesAfter("--version")).toEqual({ exitCode: 0, modes: ["nonblocking", "blocking"] });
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

describe("on Codex", () => {
  const args = "group-unread --hook --host codex --max-bytes 9000";
  const answer = (text = "a post") => ({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } });
  const openCodex = (over: object = {}) => withRecordAt(project, (store) => store.openSession({ host: "codex", hostSessionId: chat, role: "planner", launchFolder: ".", ...over }));

  /** The user's Codex folder with the chat's rollout, tmb's state folder, and the owner's approval, as they are once a chat can register. */
  function place({ meta = {}, approved = true }: { meta?: object; approved?: boolean } = {}) {
    const stateDir = path.join(home, "state");
    const managedDir = path.join(stateDir, "botob-releases");
    const services = path.join(managedDir, "services");
    const results = path.join(managedDir, "enrollment", "results");
    const sessions = path.join(home, ".codex", "sessions");
    for (const folder of [services, results, sessions]) mkdirSync(folder, { recursive: true, mode: 0o700 });
    const marker = path.join(services, `${createHash("sha256").update(JSON.stringify([project, botobHome])).digest("hex")}.key.enrollment`);
    if (approved) writeFileSync(marker, "", { mode: 0o600 });
    const rollout = path.join(sessions, `rollout-first-${chat}.jsonl`);
    writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: chat, cwd: project, originator: "codex-tui", source: "cli", thread_source: "user", ...meta } })}\n`, { mode: 0o600 });
    return { stateDir, results, rollout, event: { session_id: chat, turn_id: "t", transcript_path: rollout, cwd: project, hook_event_name: "UserPromptSubmit", prompt: "hi" } };
  }

  describe.skipIf(process.platform !== "darwin")("in a real process below a stand-in Codex", () => {
    function fixture({ capabilities = BTB_CAPABILITIES_GROUPS, ...given }: { capabilities?: readonly string[]; meta?: object; approved?: boolean } = {}) {
      const at = place(given);
      const shared = placeSharedBtb(home);
      shared.answer("capabilities", capabilitiesAnswer(capabilities));
      shared.answer("group-unread", answer());
      // A built tmb carries the helper; the stand-in for an installed one gets it before it starts.
      const bytes = readFileSync(builtEnrollmentHelper());
      const carried = path.join(scratch, "carried-helper.ts");
      writeFileSync(carried, `globalThis.TMB_BOTOB_ENROLLMENT_HELPER = ${JSON.stringify({ data: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") })};\n`);
      const installed = path.resolve(import.meta.dir, "../../lib/installed-tmb.ts");
      const tmb = executableIn(path.join(scratch, "tmb-bin"), "tmb-dev", `#!/bin/sh\nTMB_STAND_IN_FILE="$0" exec '${process.execPath}' --preload '${carried}' '${installed}' "$@"\n`);
      const env = { HOME: home, TMB_STATE_DIR: at.stateDir, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"), BTB_HOME: botobHome, CODEX_THREAD_ID: chat, TMB_TEST: "1", TMB_NO_UPDATE: "1", TMB_NO_FEEDBACK: "1" };
      const run = async ({ name = "botob-posts", cwd = project, env: over = {}, event = {} }: { name?: string; cwd?: string; env?: Record<string, string>; event?: object } = {}) =>
        (await startCodex(cwd, { ...env, ...over })).run([tmb, "hook", "--host", "codex", "--shared", name], JSON.stringify({ ...at.event, ...event }));
      const posts = () => shared.calls().filter((call) => call.args.startsWith("group-unread"));
      return { ...at, shared, run, posts };
    }

    test("the helper takes the hook's own process and starts the program as its child, whose answer is the hook's, and nothing is kept", async () => {
      openCodex();
      useGroups();
      const f = fixture();
      f.shared.complainOnPosts("a word on standard error");
      const { pid, out, err } = await f.run();
      expect({ out, err }).toEqual({ out: JSON.stringify(answer()), err: "" });
      expect(f.posts()).toMatchObject([{ args, botobHome, locked: false }]);
      expect(JSON.parse(f.posts()[0]!.input)).toEqual({ version: 1, event: "UserPromptSubmit", session_id: chat, role: "main", cwd: project, occurred_ms: expect.any(Number) });
      expect(f.shared.askedForPostsWith()).toMatchObject({ parent: pid, cwd: project, streams: Array(3).fill("other blocking") });
      expect(readdirSync(f.results)).toEqual([]);
      expect(withRecordAt(project, (store) => store.botobDelivery.getBinding(store.sessionOf("codex", chat)!.id))).toBeNull();
    });

    test("an answer longer than 16,384 bytes and later than 2 seconds arrives whole", async () => {
      openCodex();
      useGroups();
      const f = fixture();
      const long = answer("a".repeat(200_000));
      f.shared.answer("group-unread", long);
      f.shared.delay("group-unread", 3);
      expect((await f.run()).out).toBe(JSON.stringify(long));
    });

    test.each<[string, Parameters<typeof fixture>[0], (shared: ReturnType<typeof placeSharedBtb>) => void, string[]]>([
      ["no file", {}, () => rmSync(path.join(botobHome, "groups-in-use")), []],
      ["no approval", { approved: false }, () => {}, []],
      ["no program", {}, ({ program }) => unlinkSync(program), []],
      ["a program others can write", {}, ({ program }) => chmodSync(program, 0o777), []],
      ["a program without the capability", { capabilities: BTB_CAPABILITIES_EXIT_ZERO }, () => {}, ["capabilities --json", "runtime --json"]],
      ["a program that breaks off", {}, ({ breakOff }) => breakOff("group-unread", "exit 1"), ["capabilities --json", "runtime --json", args]],
    ])("with %s the hook says nothing and ends well", async (_name, given, spoil, calls) => {
      openCodex();
      useGroups();
      const f = fixture(given);
      spoil(f.shared);
      expect(await f.run()).toMatchObject({ out: "", err: "" });
      expect(f.shared.calls().map((call) => call.args)).toEqual(calls);
      expect(readdirSync(f.results)).toEqual([]);
    });

    test("a registration at the same prompt, which holds the writer lock, and the posts do not disturb each other", async () => {
      openCodex();
      useGroups();
      const f = fixture();
      f.shared.answer("enroll", enrollmentAnswer(chat, "b".repeat(32)));
      f.shared.delay("enroll", 1);
      const [posts] = await Promise.all([f.run(), f.run({ name: "user-prompt-submit" })]);
      expect(posts.out).toBe(JSON.stringify(answer()));
      expect(f.posts()).toHaveLength(1);
      expect(f.shared.calls().filter((call) => call.args.startsWith("enroll"))).toMatchObject([{ args: "enroll --json --host codex --binding-ref --no-migrate", locked: true }]);
      const binding = () => withRecordAt(project, (store) => store.botobDelivery.getBinding(store.sessionOf("codex", chat)!.id));
      await until(() => binding() !== null);
      expect(binding()).toMatchObject({ hostSessionId: chat, bindingRef: "b".repeat(32) });
    });

    test.each<[string, Parameters<ReturnType<typeof fixture>["run"]>[0], object?]>([
      ["a subagent", { event: { agent_id: "a", agent_type: "worker" } }],
      ["a worker", {}, { role: "worker" }],
      ["a chat below Claude Code", { env: { CLAUDE_CODE_SESSION_ID: other } }],
      ["an unattended run", { env: { TMB_UNATTENDED: "1" } }],
    ])("%s gets nothing and runs nothing of BoToB", async (_name, over, row = {}) => {
      openCodex(row);
      useGroups();
      const f = fixture();
      expect(await f.run(over)).toMatchObject({ out: "", err: "" });
      expect(f.shared.calls()).toEqual([]);
    });
  });

  describe("before the helper takes over", () => {
    const adapter = adapterById("codex");

    function fixture({ env = {}, event = {}, meta, approved, cwd = project, compiled = true, channel = "dev", platform = "darwin", trusted = true, silent: isSilent = false, shared = true, parentMs = 0, programMs = 0, status = "ready", capabilities = BTB_CAPABILITIES_GROUPS, handsOver = true }: {
      env?: Record<string, string | undefined>; event?: object; meta?: object; approved?: boolean; cwd?: string; compiled?: boolean; channel?: string; platform?: string; trusted?: boolean; silent?: boolean; shared?: boolean; parentMs?: number; programMs?: number; status?: string; capabilities?: readonly string[]; handsOver?: boolean;
    } = {}) {
      const at = place({ meta, approved });
      const program = path.join(home, ".local", "bin", "btb");
      const helper = path.join(at.stateDir, "botob-releases", "enrollment", "tmb-codex-enrollment");
      const file = path.join(at.results, "handoff");
      const asked = { parents: 0, programs: 0 };
      const handoffs: unknown[] = [];
      const clock = { ms: Date.now() };
      const started = clock.ms + 0.5;
      const runtime = {
        env: { HOME: home, CODEX_THREAD_ID: chat, ...env }, compiled, installed: compiled ? "/bin/tmb-dev" : null,
        ports: { platform, ppid: 42 }, cwd: () => cwd, updaterOptions: () => ({ program: { channel }, stateDir: at.stateDir }),
      } as unknown as Runtime;
      const host = new Proxy(adapter, { get: (target, name) => {
        if (name === "sharedHookStaysSilent") return () => isSilent;
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const prepare = () => prepareCodexGroupPosts(runtime, host, JSON.stringify({ ...at.event, ...event }), shared, started, {
        trustedParent: () => (asked.parents++, clock.ms += parentMs, trusted),
        inspect: () => (asked.programs++, clock.ms += programMs, { status, capabilities, executable: program } as unknown as BotobRuntime),
        now: () => clock.ms,
        handoff: (input) => (handoffs.push(input), writeFileSync(file, ""), handsOver ? { helper, file, args: [helper, "posts"] } : null),
      });
      return { ...at, prepare, asked, handoffs, program, helper, file, occurredMs: Math.floor(started) };
    }

    test("hands over what the helper needs, counted from the hook's start, and can take it back", () => {
      openCodex();
      useGroups();
      const f = fixture({ env: { OPENAI_API_KEY: "excluded-test-value" } });
      const { abandon, ...given } = f.prepare()!;
      expect(given).toEqual({ file: f.helper, args: [f.helper, "posts"], env: { HOME: home, CODEX_HOME: path.join(home, ".codex"), BTB_HOME: botobHome, CODEX_THREAD_ID: chat } });
      expect(f.handoffs).toEqual([{ managedDir: path.join(f.stateDir, "botob-releases"), home, executable: f.program, scope: project, botobHome, sessionId: chat, occurredMs: f.occurredMs, rollout: f.rollout, maxBytes: 9_000 }]);
      abandon!();
      expect(existsSync(f.file)).toBe(false);
      expect(existsSync(path.join(f.stateDir, "botob-releases", "botob-home.json"))).toBe(false);
    });

    test.each<[string, Parameters<typeof fixture>[0], object?]>([
      ["a source run", { compiled: false }],
      ["another channel", { channel: "stable" }],
      ["another system", { platform: "linux" }],
      ["an unattended run", { env: { TMB_UNATTENDED: "1" } }],
      ["a role's start", { env: { TMB_START_ID: "start-1" } }],
      ["a local model's session", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
      ["a chat below another host", { env: { CLAUDE_CODE_SESSION_ID: other } }],
      ["another thread's process", { env: { CODEX_THREAD_ID: other } }],
      ["a BoToB folder that is no absolute path", { env: { BTB_HOME: "btb" } }],
      ["a subagent", { event: { agent_id: "a", agent_type: "worker" } }],
      ["the event of a session start", { event: { hook_event_name: "SessionStart" } }],
      ["an event without a rollout", { event: { transcript_path: null } }],
      ["a prompt in another folder", { event: { cwd: tmpdir() } }],
      ["a hook run in another folder", { cwd: tmpdir() }],
      ["a session with no row", { event: { session_id: other }, env: { CODEX_THREAD_ID: other } }],
      ["a worker", {}, { role: "worker" }],
      ["a reviewer", {}, { role: "reviewer" }],
      ["a chat in a worktree of a task", {}, { startedInTask: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }],
      ["a chat first opened in a subfolder", {}, { launchFolder: "src" }],
      ["a project whose own file wires the hook too", { silent: true }],
    ])("%s is refused before any process is asked", (_name, given, row = {}) => {
      openCodex(row);
      useGroups();
      const f = fixture(given);
      expect(f.prepare()).toBeNull();
      expect([f.asked, f.handoffs]).toEqual([{ parents: 0, programs: 0 }, []]);
    });

    test("without the file nothing is asked, not even which files wire the hook", () => {
      openCodex();
      mkdirSync(botobHome, { mode: 0o700 });
      const f = fixture();
      expect(f.prepare()).toBeNull();
      expect([f.asked, f.handoffs]).toEqual([{ parents: 0, programs: 0 }, []]);
    });

    test("the project's own hook answers where the shared one stays silent", () => {
      openCodex();
      useGroups();
      expect(fixture({ silent: true, shared: false }).prepare()).not.toBeNull();
    });

    test.each<[string, Parameters<typeof fixture>[0], object]>([
      ["a parent that is not Codex", { trusted: false }, { parents: 1, programs: 0 }],
      ["a fork's rollout", { meta: { id: other } }, { parents: 1, programs: 0 }],
      ["a subagent's rollout", { meta: { thread_source: "subagent" } }, { parents: 1, programs: 0 }],
      ["an exec run's rollout", { meta: { originator: "codex_exec", source: "exec" } }, { parents: 1, programs: 0 }],
      ["a project without the owner's approval", { approved: false }, { parents: 1, programs: 0 }],
      ["a proof that took the time there is", { parentMs: 2_000 }, { parents: 1, programs: 0 }],
      ["a program that took the time there is", { programMs: 2_000 }, { parents: 1, programs: 1 }],
      ["a blocked program", { status: "blocked" }, { parents: 1, programs: 1 }],
      ["a store that is not made yet", { status: "empty" }, { parents: 1, programs: 1 }],
      ["a program without the capability", { capabilities: BTB_CAPABILITIES_EXIT_ZERO }, { parents: 1, programs: 1 }],
    ])("%s gives nothing, and the next prompt asks again", (_name, given, asked) => {
      openCodex();
      useGroups();
      for (let prompt = 0; prompt < 3; prompt++) {
        const f = fixture(given);
        expect(f.prepare()).toBeNull();
        expect(f.asked).toEqual(asked as typeof f.asked);
        expect([f.handoffs, readdirSync(f.results)]).toEqual([[], []]);
      }
      expect(fixture().prepare()).not.toBeNull();
    });

    test("another process's write lock on the record holds no prompt, also while the record still has an older shape", () => {
      openCodex();
      useGroups();
      const f = fixture();
      const record = path.join(project, ".tmb", "trajectory.db");
      const holder = new Database(record, { readwrite: true, create: false });
      const { user_version: shape } = holder.query("PRAGMA user_version").get() as { user_version: number };
      const timed = () => {
        const from = performance.now();
        const given = f.prepare();
        return { isGiven: given !== null, isInTime: performance.now() - from < 2_000 };
      };
      try {
        holder.run("BEGIN IMMEDIATE");
        expect(timed()).toEqual({ isGiven: true, isInTime: true });
        holder.run("ROLLBACK");
        holder.run(`PRAGMA user_version = ${shape - 1}`);
        holder.run("BEGIN IMMEDIATE");
        expect(timed()).toEqual({ isGiven: false, isInTime: true });
        expect(holder.query("PRAGMA user_version").get()).toEqual({ user_version: shape - 1 });
      } finally {
        holder.close();
      }
    });

    test("no handoff gives nothing", () => {
      openCodex();
      useGroups();
      expect(fixture({ handsOver: false }).prepare()).toBeNull();
    });
  });
});
