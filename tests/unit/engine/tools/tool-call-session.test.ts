// The session each tool call is recorded under (ADAPTERS.md "The tool server learns its session
// the host's way"): the id from the server's environment when the host gave one, else the id a
// reader finds in that call's `_meta`, else none. The reader here is a fake that reads `sessionId`,
// so this test names no host.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { type Connections, handleEvent, openProjectStore, projectDbPath, registerRememberedProjects, routeOutsideChanges, type Store } from "../../../../src/engine/index.ts";
import { listSessions, openCopiedProjectStore } from "../../../lib/record.ts";
import { readSessionId } from "../../../lib/session-meta.ts";

setDefaultTimeout(30_000);

const HOST = "test-host";

let project: string;
const sessions: ToolSession[] = [];

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tool-call-session-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
});

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  rmSync(project, { recursive: true, force: true });
});

/** A tool session as the command line builds it: the environment's id, and the reader when given. */
function toolSession(hostSessionId: string | null, reader?: (meta: unknown) => string | null): ToolSession {
  const opened = new ToolSession(project, HOST, false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, hostSessionId, undefined, undefined, reader);
  sessions.push(opened);
  return opened;
}

/** Creates an issue through the tool, with `meta` as the call's `_meta`; returns its id. */
async function createIssue(tools: ToolSession, title: string, meta?: unknown): Promise<string> {
  const result = await tools.call("issue_create", { title }, meta);
  const text = (result.content[0] as { text: string }).text;
  if (result.isError) throw new Error(text);
  return (JSON.parse(text) as { id: string }).id;
}

function rows<T>(sql: string, ...params: string[]): T[] {
  const db = new Database(projectDbPath(project), { readonly: true });
  try {
    return db.query(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

/** An issue the user made that the session is given as an outside change; returns its event. */
function givenChange(store: Store, hostSessionId: string): string {
  const session = store.openSession({ host: HOST, hostSessionId, role: "planner" });
  routeOutsideChanges(store, session);
  const change = store.history(store.createIssue({ kind: "human" }, { title: "Export" }))[0]!.id;
  routeOutsideChanges(store, session);
  return change;
}

/** The host session id each issue's creating event is recorded under, null when none. */
function hostSessionOfIssue(issueId: string): string | null {
  const [row] = rows<{ host_session_id: string | null }>(
    "SELECT s.host_session_id FROM events e LEFT JOIN sessions s ON s.id = e.actor_session WHERE e.record_id = ? AND e.actor_kind = 'agent' ORDER BY e.rowid LIMIT 1",
    issueId,
  );
  if (row === undefined) throw new Error(`no event records issue ${issueId}`);
  return row.host_session_id;
}

describe("a tool call's session, from its _meta", () => {
  test("with no id in the environment, a call whose _meta carries one is recorded under it, opened when the record has none", async () => {
    const tools = toolSession(null, readSessionId);
    const first = await createIssue(tools, "First", { sessionId: "host-a" });
    const second = await createIssue(tools, "Second", { sessionId: "host-a" });
    expect(rows("SELECT host, host_session_id FROM sessions")).toEqual([{ host: HOST, host_session_id: "host-a" }]);
    expect(hostSessionOfIssue(first)).toBe("host-a");
    expect(hostSessionOfIssue(second)).toBe("host-a");
  });

  test("a session the record already holds is found, not opened again", async () => {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    const held = opened.store.openSession({ host: HOST, hostSessionId: "host-a", role: "planner" });
    opened.store.close();
    const tools = toolSession(null, readSessionId);
    const issue = await createIssue(tools, "Goal", { sessionId: "host-a" });
    expect(rows("SELECT id FROM sessions")).toEqual([{ id: held }]);
    expect(hostSessionOfIssue(issue)).toBe("host-a");
  });

  test("two calls on one server whose _meta name two ids are recorded under two sessions", async () => {
    const tools = toolSession(null, readSessionId);
    const a = await createIssue(tools, "From A", { sessionId: "host-a" });
    const b = await createIssue(tools, "From B", { sessionId: "host-b" });
    const againA = await createIssue(tools, "From A again", { sessionId: "host-a" });
    expect(rows("SELECT host_session_id FROM sessions ORDER BY host_session_id")).toEqual([{ host_session_id: "host-a" }, { host_session_id: "host-b" }]);
    expect([hostSessionOfIssue(a), hostSessionOfIssue(b), hostSessionOfIssue(againA)]).toEqual(["host-a", "host-b", "host-a"]);
  });

  test("with an id in the environment, every call is recorded under it whatever its _meta holds", async () => {
    const tools = toolSession("from-env", readSessionId);
    const withMeta = await createIssue(tools, "Meta names another", { sessionId: "host-a" });
    const withoutMeta = await createIssue(tools, "No meta");
    expect(rows("SELECT host_session_id FROM sessions")).toEqual([{ host_session_id: "from-env" }]);
    expect(hostSessionOfIssue(withMeta)).toBe("from-env");
    expect(hostSessionOfIssue(withoutMeta)).toBe("from-env");
  });

  test("with neither an id in the environment nor one in _meta, no session is named", async () => {
    const tools = toolSession(null, readSessionId);
    const noMeta = await createIssue(tools, "No meta");
    const otherMeta = await createIssue(tools, "Meta without an id", { progressToken: 1 });
    const blank = await createIssue(tools, "Blank id", { sessionId: "  " });
    expect(rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 0 }]);
    for (const issue of [noMeta, otherMeta, blank]) expect(hostSessionOfIssue(issue)).toBeNull();
  });

  test("with no reader, a call's _meta names no session", async () => {
    const tools = toolSession(null);
    const issue = await createIssue(tools, "Goal", { sessionId: "host-a" });
    expect(rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 0 }]);
    expect(hostSessionOfIssue(issue)).toBeNull();
  });

  test("after one clear and after two, a server that keeps the first id acts as the live session, and its claim is that session's", async () => {
    const tools = toolSession("first");
    expect(hostSessionOfIssue(await createIssue(tools, "Before"))).toBe("first");
    const event = { projectDir: project, host: HOST } as const;
    let live = "first";
    for (const next of ["second", "third"]) {
      handleEvent({ type: "session-end", ...event, hostSessionId: live, cleared: true });
      handleEvent({ type: "session-start", ...event, hostSessionId: next, unattended: false, cleared: true });
      live = next;
      expect(hostSessionOfIssue(await createIssue(tools, `In ${next}`))).toBe(next);
    }
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    const { store } = opened;
    try {
      const change = givenChange(store, "third");
      expect((await tools.call("change_claim", { action: "claim", change })).isError).toBeFalsy();
      expect(store.messages.ofChange(change)!.heldBy).toBe(store.sessionOf(HOST, "third")!.id);
    } finally {
      store.close();
    }
  });
});

describe("a lone tool call of a chat that works in another project", () => {
  let other: string;
  const connections: Connections = { sessions: [{ host: HOST, hostSessionId: "chat" }], unnamed: false, namingHosts: [HOST] };

  beforeEach(() => {
    other = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tool-call-other-")));
    const opened = openCopiedProjectStore(other);
    if (!opened.ok) throw opened.error;
    opened.store.close();
    registerRememberedProjects({ folders: () => [project, other] });
  });

  afterEach(() => {
    registerRememberedProjects(null);
    rmSync(other, { recursive: true, force: true });
  });

  function inProject<T>(dir: string, use: (store: Store) => T): T {
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  const startIn = (projectDir: string) => handleEvent({ type: "session-start", projectDir, host: HOST, hostSessionId: "chat", unattended: false });
  /** The open chats of the project while its tool server is connected to the chat, as the lists, the Live page and the routing of news read them. */
  const listed = (asking: string | null = null) => inProject(project, (store) => listSessions(store, asking, { connections: () => connections }));
  const openIn = (dir: string) => inProject(dir, (store) => store.unendedSessions().map(({ hostSessionId }) => hostSessionId));

  test("is answered under its own session, which is no open planner here, and stays open where it works", async () => {
    startIn(other);
    const tools = toolSession("chat");
    for (const title of ["First", "Second"]) expect(hostSessionOfIssue(await createIssue(tools, title))).toBe("chat");
    expect(openIn(project)).toEqual([]);
    expect(openIn(other)).toEqual(["chat"]);
    expect(listed()).toEqual([]);

    // Nobody here is told of news, the calling chat included.
    inProject(project, (store) => {
      const session = store.sessionOf(HOST, "chat")!.id;
      const signs = { connections: () => connections };
      routeOutsideChanges(store, session, signs);
      const change = store.history(store.createIssue({ kind: "human" }, { title: "Export" }))[0]!.id;
      routeOutsideChanges(store, session, signs);
      expect(store.deliveries.ofEvents([change])).toEqual([]);
      expect(listSessions(store, session, signs)).toEqual([]);
    });

    startIn(project);
    expect(listed()).toHaveLength(1);
    expect(openIn(other)).toEqual([]);
  });

  test("of a chat whose session here had ended leaves it closed", async () => {
    startIn(project);
    handleEvent({ type: "session-end", projectDir: project, host: HOST, hostSessionId: "chat" });
    startIn(other);
    await createIssue(toolSession("chat"), "Goal");
    expect(listed()).toEqual([]);
    expect(openIn(other)).toEqual(["chat"]);
  });

  test("opens a planner session as before when no other project holds the chat open", async () => {
    inProject(other, (store) => store.openSession({ host: HOST, hostSessionId: "another", role: "planner" }));
    const issue = await createIssue(toolSession("chat"), "Goal");
    expect(hostSessionOfIssue(issue)).toBe("chat");
    expect(openIn(project)).toEqual(["chat"]);
    expect(listed()).toHaveLength(1);
  });

  test("opens a planner session as before when the other record cannot be read", async () => {
    startIn(other);
    for (const side of ["-wal", "-shm"]) rmSync(`${projectDbPath(other)}${side}`, { force: true });
    writeFileSync(projectDbPath(other), "not a database".repeat(200));
    await createIssue(toolSession("chat"), "Goal");
    expect(openIn(project)).toEqual(["chat"]);
  });
});

describe("a change_claim call its host shows to come from a subagent", () => {
  const LOCAL = { server: "http://127.0.0.1:1", model: "local-model" };
  const FROM_SUBAGENT = { sessionId: "main", subagent: true };
  const FROM_MAIN = { sessionId: "main" };
  const REFUSAL = /planner's own session.*reports to the agent that started it/;

  /** A tool session whose host marks a subagent's call in the call's own metadata. */
  function claimingSession({ hostSessionId = null, local = false }: { hostSessionId?: string | null; local?: boolean } = {}): ToolSession {
    const none = undefined;
    const isSubagentCall = (meta: unknown) => (meta as { subagent?: boolean } | undefined)?.subagent === true;
    const opened = new ToolSession(
      project, HOST, false, none, none, none, none, none, none, none, none, hostSessionId, none, none, readSessionId, none, none, none, none, none, none,
      local ? LOCAL : none, none, none, none, none, none, none, none, none, none, isSubagentCall,
    );
    sessions.push(opened);
    return opened;
  }

  /** Every row of the record, by table. */
  function wholeRecord(): Record<string, unknown[]> {
    const tables = rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'");
    return Object.fromEntries(tables.map(({ name }) => [name, rows(`SELECT * FROM "${name}"`)]));
  }

  /** A change given to a planner's session: the main one, or another with the main one not in the record. */
  function changeGivenTo(hostSessionId: string): string {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return givenChange(opened.store, hostSessionId);
    } finally {
      opened.store.close();
    }
  }

  const textOf = (answer: { content: unknown[] }) => (answer.content[0] as { text: string }).text;

  test.each(["main", "other"])("is refused for every action on a change given to the session %p, and nothing is written", async (given) => {
    const change = changeGivenTo(given);
    const tools = claimingSession();
    const before = wholeRecord();
    const calls = [{ action: "list" }, { action: "claim", change }, { action: "done", change }, { action: "give_up", change, why: "No time" }];
    for (const input of calls.flatMap((call) => [call, { ...call, role: "planner" }])) {
      const answer = await tools.call("change_claim", input, FROM_SUBAGENT);
      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toMatch(REFUSAL);
    }
    expect(wholeRecord()).toEqual(before);
    const own = await tools.call("change_claim", { action: "claim", change }, FROM_MAIN);
    expect(own.isError).toBeFalsy();
    expect(textOf(own)).toContain(change);
  });

  test("is refused through tool_call too, whichever input names the role, while the main session's call passes", async () => {
    changeGivenTo("main");
    const tools = claimingSession({ local: true });
    const before = wholeRecord();
    const run = { name: "change_claim", input: { action: "list" } };
    for (const args of [run, { ...run, role: "planner" }, { ...run, input: { ...run.input, role: "planner" } }]) {
      expect(textOf(await tools.call("tool_call", args, FROM_SUBAGENT))).toMatch(REFUSAL);
    }
    expect(wholeRecord()).toEqual(before);
    expect((await tools.call("tool_call", run, FROM_MAIN)).isError).toBeFalsy();
  });

  test("that names another role keeps the permission check's answer", async () => {
    changeGivenTo("main");
    const tools = claimingSession();
    for (const role of ["worker", "reviewer"]) {
      const input = { action: "list", role };
      const fromSubagent = await tools.call("change_claim", input, FROM_SUBAGENT);
      expect(fromSubagent).toEqual(await tools.call("change_claim", input, FROM_MAIN));
      expect(fromSubagent.isError).toBe(true);
      expect(textOf(fromSubagent)).not.toMatch(REFUSAL);
    }
  });

  test("is the only call refused: a call with no metadata passes, and a subagent's other tools answer as the main session's do", async () => {
    changeGivenTo("main");
    const tools = claimingSession({ hostSessionId: "main" });
    expect((await tools.call("change_claim", { action: "list" })).isError).toBeFalsy();
    const id = await createIssue(tools, "Goal", FROM_MAIN);
    for (const [name, input] of [["issue_get", { id }], ["issue_get", { id, role: "worker" }], ["run_list", {}], ["run_list", { role: "reviewer" }]] as const) {
      const answer = await tools.call(name, input, FROM_SUBAGENT);
      expect(answer.isError).toBeFalsy();
      expect(answer).toEqual(await tools.call(name, input, FROM_MAIN));
    }
  });

  test("a call of session_message is refused with what took its place, also through tool_call, and writes nothing", async () => {
    changeGivenTo("main");
    const tools = claimingSession({ local: true });
    const before = wholeRecord();
    const input = { action: "notice", text: "Hold merges" };
    for (const answer of [await tools.call("session_message", input, FROM_MAIN), await tools.call("tool_call", { name: "session_message", input }, FROM_MAIN)]) {
      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain("session_message is gone: claim an outside change with change_claim, and write to another planner session with BoToB (~/.local/bin/btb send)");
    }
    expect(wholeRecord()).toEqual(before);
  });
});
