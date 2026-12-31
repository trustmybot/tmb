// The desktop app's chat files, read from folders each test makes: never the developer's own.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appChatsFolder, chatNamed, chatOfSession, chatsHolding, HOST_CONVERSATION_VARIABLE, registerAppChats } from "../../../../src/adapters/claude-code/app-chats.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { openRecord } from "../../../lib/record.ts";
import { ATTENDED, createRecord, preToolUse, project, useTempProject } from "./hook-fixture.ts";

setDefaultTimeout(30_000);
useTempProject();

const CHAT = "local_1";
let folder: string;

beforeEach(() => void (folder = mkdtempSync(path.join(tmpdir(), "tmb-app-chats-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Writes a copy of a chat's file, last written at `minute`. */
function write(held: unknown, { chat = CHAT, account = "account", minute = 0 }: { chat?: string; account?: string; minute?: number } = {}): void {
  const dir = path.join(folder, account, "workspace");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${chat}.json`);
  writeFileSync(file, typeof held === "string" ? held : JSON.stringify(held));
  utimesSync(file, minute * 60, minute * 60);
}
const inChat = (chat = CHAT) => ({ [HOST_CONVERSATION_VARIABLE]: chat });
const read = (session: string, env: Record<string, string> = inChat()) => chatOfSession(session, env, folder);

describe("the chat of a session", () => {
  test("is the one the variable names, for its current session and for an earlier one", () => {
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"], title: "Billing" });
    const chat = { id: CHAT, hostSessionIds: ["a", "b"], currentHostSessionId: "b" };
    expect(read("b")).toEqual(chat);
    expect(read("a")).toEqual(chat);
    write({ sessionId: CHAT, cliSessionId: "a" });
    expect(read("a")).toEqual({ id: CHAT, hostSessionIds: ["a"], currentHostSessionId: "a" });
  });

  test("is none for a session that only inherits the variable, with no variable, one that names no file, or no app folder", () => {
    write({ sessionId: CHAT, cliSessionId: "a" });
    expect(read("inside")).toBeNull();
    expect(read("a", {})).toBeNull();
    expect(read("a", inChat("local_2"))).toBeNull();
    expect(read("a", inChat("../workspace/local_1"))).toBeNull();
    expect(chatOfSession("a", inChat(), path.join(folder, "none"))).toBeNull();
    expect(chatOfSession("a", inChat(), null)).toBeNull();
  });

  test.each([
    ["broken JSON", '{"sessionId":"local_1","cliSessionId":"a"'],
    ["no object", ["a"]],
    ["another chat's id", { sessionId: "local_2", cliSessionId: "a" }],
    ["no current session", { sessionId: CHAT, priorCliSessionIds: ["a"] }],
    ["earlier sessions of another shape", { sessionId: CHAT, cliSessionId: "a", priorCliSessionIds: "a" }],
    ["an earlier session that is no text", { sessionId: CHAT, cliSessionId: "a", priorCliSessionIds: [1] }],
  ])("is none when a copy of its file holds %s", (_, held) => {
    write(held);
    expect(read("a")).toBeNull();
    write({ sessionId: CHAT, cliSessionId: "a" }, { account: "second", minute: 5 });
    expect(read("a")).toBeNull();
  });

  test("takes the sessions of all copies that differ, and the current one from the copy written last", () => {
    write({ sessionId: CHAT, cliSessionId: "c", priorCliSessionIds: ["a"] }, { account: "a-newer", minute: 9 });
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] }, { account: "b-older", minute: 1 });
    expect(read("b")).toEqual({ id: CHAT, hostSessionIds: ["a", "b", "c"], currentHostSessionId: "c" });
  });

  test("takes the current one from no copy that is behind, though it was written last, unless each copy is behind another", () => {
    write({ sessionId: CHAT, cliSessionId: "a" }, { account: "behind", minute: 9 });
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] }, { account: "ahead", minute: 1 });
    expect(read("a")).toEqual({ id: CHAT, hostSessionIds: ["a", "b"], currentHostSessionId: "b" });
    write({ sessionId: CHAT, cliSessionId: "a", priorCliSessionIds: ["b"] }, { account: "behind", minute: 9 });
    expect(read("a")).toMatchObject({ currentHostSessionId: "a" });
  });
});

test("the chat the variable names is given though its file lists no such session, and none for no variable, one that names no file, or no app folder", () => {
  expect(chatNamed(inChat(), folder)).toBe(CHAT);
  expect(chatNamed(inChat(` ${CHAT} `), folder)).toBe(CHAT);
  expect(chatNamed({}, folder)).toBeNull();
  expect(chatNamed(inChat("../workspace/local_1"), folder)).toBeNull();
  expect(chatNamed(inChat(), path.join(folder, "none"))).toBeNull();
  expect(chatNamed(inChat(), null)).toBeNull();
  expect(chatNamed({ ...inChat(), TMB_TEST: "1" })).toBeNull();
});

test("the chats that hold a recorded session are found with no variable, without the broken ones, and none in a folder that is not there", () => {
  write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
  write({ sessionId: "local_2", cliSessionId: "x" }, { chat: "local_2" });
  write("{", { chat: "local_3" });
  write(["a"], { chat: "plugins" });
  expect(chatsHolding(["a", "unknown"], folder)).toEqual([{ id: CHAT, hostSessionIds: ["a", "b"], currentHostSessionId: "b" }]);
  expect(chatsHolding(["a"], path.join(folder, "none"))).toEqual([]);
  expect(chatsHolding(["a"], null)).toEqual([]);
});

test("the app's folder is its data folder on macOS and Windows, none elsewhere, and none in a test run", () => {
  const env = { HOME: path.join("/", "home"), APPDATA: path.join("/", "roaming") };
  expect(appChatsFolder(env, "darwin")).toBe(path.join("/", "home", "Library", "Application Support", "Claude", "claude-code-sessions"));
  expect(appChatsFolder(env, "win32")).toBe(path.join("/", "roaming", "Claude", "claude-code-sessions"));
  expect(appChatsFolder({ HOME: env.HOME }, "win32")).toBeNull();
  expect(appChatsFolder(env, "linux")).toBeNull();
  expect(appChatsFolder({ ...env, TMB_TEST: "1" }, "darwin")).toBeNull();
});

test("an edited chat goes on in its conversation, and a session started from inside it has one of its own", () => {
  createRecord();
  registerAppChats(inChat(), () => folder);
  const { store } = openRecord({}, project);
  try {
    const start = (session: string) => adapter.answerHook("session-start", JSON.stringify({ cwd: project, session_id: session, source: "startup" }), ATTENDED);
    write({ sessionId: CHAT, cliSessionId: "a" });
    start("a");
    start("inside");
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
    start("b");
    const conversation = (session: string) => store.conversations.ofSession(store.sessionOf("claude-code", session)!.id)!;
    expect(conversation("a")).toMatchObject({ hostConversationId: CHAT, sessionIds: ["a", "b"].map((id) => store.sessionOf("claude-code", id)!.id) });
    expect(conversation("inside")).toMatchObject({ hostConversationId: null, sessionIds: [store.sessionOf("claude-code", "inside")!.id] });
  } finally {
    store.close();
    registerAppChats();
  }
});

describe("a chat cleared in the app, whose file lists the new session only after its first prompt", () => {
  const hook = (name: "session-start" | "session-end" | "user-prompt-submit", session: string, input: Record<string, unknown> = {}) => adapter.answerHook(name, JSON.stringify({ cwd: project, session_id: session, ...input }), ATTENDED);
  const start = (session: string) => hook("session-start", session, { source: "startup" });
  const prompt = (session: string) => hook("user-prompt-submit", session, { prompt: "go on" });
  const conversation = (session: string) => {
    const { store } = openRecord({}, project);
    try {
      const { name, sessionIds, hostConversationId } = store.conversations.ofSession(store.sessionOf("claude-code", session)!.id)!;
      return { name, hostConversationId, sessions: sessionIds.map((id) => store.getSession(id)!).map(({ hostSessionId, endedAt }) => [hostSessionId, endedAt === null]) };
    } finally {
      store.close();
    }
  };

  /** A chat of session "a" whose address is "billing". */
  function openChat(): void {
    createRecord();
    registerAppChats(inChat(), () => folder);
    start("a");
    write({ sessionId: CHAT, cliSessionId: "a" });
    prompt("a");
    const { store } = openRecord({}, project);
    try {
      store.sessions.setName({ kind: "human" }, store.sessionOf("claude-code", "a")!.id, "billing", "user");
    } finally {
      store.close();
    }
  }
  const billing = (...sessions: [string, boolean][]) => ({ name: "billing", hostConversationId: CHAT, sessions });

  afterEach(() => registerAppChats());

  test("goes on under its address from the new session's start on", () => {
    openChat();
    hook("session-end", "a", { reason: "other" });
    start("b");
    expect(conversation("b")).toEqual(billing(["a", false], ["b", true]));
    prompt("b");
    expect(conversation("b")).toEqual(billing(["a", false], ["b", true]));
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
    prompt("b");
    expect(conversation("b")).toEqual(billing(["a", false], ["b", true]));
  });

  test("does not go on in a session started from inside it, nor in a fork or one with no variable", () => {
    openChat();
    start("inside");
    hook("session-end", "a", { reason: "other" });
    prompt("inside");
    registerAppChats(inChat("local_2"), () => folder);
    start("fork");
    registerAppChats({}, () => folder);
    start("terminal");
    for (const session of ["inside", "fork", "terminal"]) expect(conversation(session)).toEqual({ name: null, hostConversationId: null, sessions: [[session, true]] });
    expect(conversation("a")).toEqual(billing(["a", false]));
  });

  test("cleared before its second prompt goes on from the new session's start when its file listed the old one by its end", () => {
    createRecord();
    registerAppChats(inChat(), () => folder);
    start("a");
    prompt("a");
    write({ sessionId: CHAT, cliSessionId: "a" });
    hook("session-end", "a", { reason: "other" });
    start("b");
    expect(conversation("b")).toEqual({ name: null, hostConversationId: CHAT, sessions: [["a", false], ["b", true]] });
  });

  test("joins a chat not on record yet only when its file lists the new session", () => {
    createRecord();
    registerAppChats(inChat(), () => folder);
    start("a");
    hook("session-end", "a", { reason: "other" });
    start("b");
    prompt("b");
    expect(conversation("b")).toEqual({ name: null, hostConversationId: null, sessions: [["b", true]] });
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
    prompt("b");
    expect(conversation("b")).toMatchObject({ hostConversationId: CHAT, sessions: [["a", false], ["b", true]] });
  });
});

describe("a worker's hooks after an edit, before the new session's next prompt", () => {
  const AGENT = { agent_id: "agent-1", agent_type: "worker" };
  const hook = (name: "session-start" | "subagent-stop", input: Record<string, unknown>) => adapter.answerHook(name, JSON.stringify({ cwd: project, ...input }), ATTENDED);

  /** A worker's run started under session "a". */
  function startWorker(): void {
    const { store } = openRecord({}, project);
    try {
      const planner = { kind: "agent", role: "planner", host: "claude-code" } as const;
      const issueId = store.createIssue(planner, { title: "goal" });
      const taskId = store.appendTask(planner, { issueId, title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) });
      hook("session-start", { session_id: "a", source: "startup" });
      preToolUse("Agent", { subagent_type: "worker", prompt: `task_id=${taskId}` }, { session_id: "a" });
    } finally {
      store.close();
    }
  }
  const run = () => {
    const { store } = openRecord({}, project);
    try {
      const { runs } = store.pageRuns({ role: "worker", limit: 10, offset: 0 });
      expect(runs).toHaveLength(1);
      return store.getRun(runs[0]!.id)!;
    } finally {
      store.close();
    }
  };

  afterEach(() => registerAppChats());

  test("the stop ends its run once the chat's file lists the session, and a later call of the joined session does not look for the app's folder", () => {
    createRecord();
    let looks = 0;
    registerAppChats(inChat(), () => (looks++, folder));
    startWorker();
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
    looks = 0;
    hook("subagent-stop", { session_id: "b", ...AGENT });
    expect(looks).toBe(1);
    expect(run().endedAt).not.toBeNull();
    preToolUse("mcp__tmb__task_brief", {}, { session_id: "b", ...AGENT });
    expect(run().endedAt).toBeNull();
    expect(looks).toBe(1);
  });

  test("the stop changes no run with no chat named, as in a terminal", () => {
    createRecord();
    registerAppChats({}, () => folder);
    startWorker();
    write({ sessionId: CHAT, cliSessionId: "b", priorCliSessionIds: ["a"] });
    hook("subagent-stop", { session_id: "b", ...AGENT });
    expect(run().endedAt).toBeNull();
  });
});
