// The planners' sessions behind each piece of work on the Trajectory pages: a task's, a run's, a check's, a pull
// request's and an issue's, on their lists and their own pages, named as each session is now.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import type { GraphReads } from "../../../src/dashboard/graph/index.ts";
import { type RouteRequest, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { NO_RUN_FILTERS } from "../../../src/dashboard/record/run-filters.ts";
import { type ConnectionReader, type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { messageActs, openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

type AnyRow = Record<string, unknown>;
type Planner = Extract<Actor, { kind: "agent" }> & { session: string };

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const NO_SESSION: Actor = { kind: "agent", role: "planner", host: "codex" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

function planner(name: string, host = "codex"): Planner {
  const session = store.openSession({ host, hostSessionId: `${name}-id`, role: "planner" });
  store.sessions.setHostName(HUMAN, session, name);
  return { kind: "agent", role: "planner", host, session };
}
const issueBy = (actor: Actor) => store.createIssue(actor, { title: "An issue" });
const taskBy = (actor: Actor, issueId = issueBy(HUMAN), featureId?: string) => store.appendTask(actor, { issueId, title: "A task", featureId });
const feature = (actor: Actor, name: string) => store.createFeature(actor, { name, baseBranch: "main", baseCommit: "0".repeat(40) });
const pullRequest = (number: number, fields: AnyRow) =>
  store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: `P${number}`, link_source: "tmb", ...fields });

/** Each planner a row names. */
const plannersIn = (row: unknown) => ((row as AnyRow)["planners"] as { name: string }[]).map(({ name }) => name);
const listed = (rows: readonly unknown[], id: string) => plannersIn((rows as AnyRow[]).find((row) => row["id"] === id));
const list = (key: "planner" | "started_at" = "started_at", desc = true) => queries.runList({ filters: NO_RUN_FILTERS, sort: { key, desc }, offset: 0 }).rows.map(({ row }) => row as AnyRow);
const ofIssue = (id: string) => ({ list: listed(queries.issues(), id), page: plannersIn(queries.issueDetail(id)!["issue"]) });
const ofPullRequest = (id: string) => ({ list: listed(queries.pullRequests(), id), page: plannersIn(queries.pullRequestDetail(id)!.pull_request) });
const both = (planners: string[]) => ({ list: planners, page: planners });

describe("the planner behind", () => {
  test("a task is the session that made it", () => {
    const id = taskBy(planner("Dashboard"));
    expect(listed(queries.tasks(), id)).toEqual(["Dashboard"]);
    expect(plannersIn(queries.taskDetail(id)!["task"])).toEqual(["Dashboard"]);
  });

  test("a run or a check is the session it ran under, its parent when it ran in a subagent's own, else its task's planner", () => {
    const [maker, runner] = [planner("Maker"), planner("Runner")];
    const taskId = taskBy(maker);
    const child = store.openSession({ host: "codex", hostSessionId: "child", role: "worker", parentId: runner.session });
    const orphan = store.openSession({ host: "codex", hostSessionId: "orphan", role: "worker" });
    const worker = (session?: string): Actor => ({ kind: "agent", role: "worker", host: "codex", session });
    const cases = [
      [worker(runner.session), "Runner"],
      [worker(child), "Runner"],
      [worker(orphan), "Maker"],
      [worker(), "Maker"],
    ] as const;
    const made = cases.map(([actor, name]) => ({ name, run: store.appendRun(actor, { taskId, role: "worker" }), check: store.appendCheckRun(actor, { taskId, commitSha: "a".repeat(40) }) }));
    const rows = list();
    for (const { name, run, check } of made) for (const id of [run, check]) expect(listed(rows, id)).toEqual([name]);
  });

  test("a pull request is each session that made its tasks, the newest task's first, else the one that made its feature branch", () => {
    const [first, second, brancher] = [planner("First"), planner("Second"), planner("Brancher")];
    const worked = feature(brancher, "feat/worked");
    const issueId = issueBy(HUMAN);
    for (const actor of [first, second, first, second]) taskBy(actor, issueId, worked);
    expect(ofPullRequest(pullRequest(1, { feature_id: worked }))).toEqual(both(["Second", "First"]));
    expect(ofPullRequest(pullRequest(2, { feature_id: feature(brancher, "feat/empty") }))).toEqual(both(["Brancher"]));
    expect(ofPullRequest(pullRequest(3, { task_id: taskBy(first) }))).toEqual(both(["First"]));
    expect(ofPullRequest(pullRequest(4, {}))).toEqual(both([]));
  });

  test("an issue is each session that made its tasks, the newest task's first, and with no task the one that wrote it", () => {
    const [writer, first, second] = [planner("Writer"), planner("First"), planner("Second")];
    const id = issueBy(writer);
    expect(ofIssue(id)).toEqual(both(["Writer"]));
    for (const actor of [second, first]) taskBy(actor, id);
    expect(ofIssue(id)).toEqual(both(["First", "Second"]));
    expect(ofIssue(issueBy(HUMAN))).toEqual(both([]));
  });

  test("work whose maker names no session, or one the record does not hold, is none, also on an issue a planner wrote", () => {
    const issueId = issueBy(planner("Writer"));
    const taskId = taskBy(NO_SESSION, issueId);
    const run = store.appendRun(NO_SESSION, { taskId, role: "worker" });
    const expectNone = () => {
      expect(listed(queries.tasks(), taskId)).toEqual([]);
      expect(listed(list(), run)).toEqual([]);
      expect(ofIssue(issueId)).toEqual(both([]));
    };
    expectNone();
    store["log"].db.query("UPDATE tasks SET created_by = ? WHERE id = ?").run(JSON.stringify({ ...NO_SESSION, session: "01M00000000000000000000000" }), taskId);
    expectNone();
  });
});

test("a renamed session reads by its new name on the work it did before", () => {
  const actor = planner("Before");
  const issueId = issueBy(HUMAN);
  const taskId = taskBy(actor, issueId);
  store.sessions.setHostName(HUMAN, actor.session, "After");
  expect(listed(queries.tasks(), taskId)).toEqual(["After"]);
  expect(ofIssue(issueId)).toEqual(both(["After"]));
});

test("after a clear, work reads by the newest session's name and is one planner when both worked", () => {
  const cleared = planner("Cleared");
  const issueId = issueBy(HUMAN);
  const before = taskBy(cleared, issueId);
  const next = planner("Next");
  store.conversations.join(HUMAN, next.session, store.conversations.ofSession(cleared.session)!.id);
  store.sessions.setHostName(HUMAN, next.session, "Next");
  expect(listed(queries.tasks(), before)).toEqual(["Next"]);
  taskBy(next, issueId);
  expect(ofIssue(issueId)).toEqual(both(["Next"]));
  expect(JSON.stringify(queries.issueDetail(issueId)!["issue"])).not.toMatch(/host_session_ids|Next-id|Cleared-id/);
});

test("the runs list sorts by the planner's name", () => {
  for (const actor of [planner("Zeta"), planner("alpha"), NO_SESSION]) store.appendRun(actor, { taskId: taskBy(actor), role: "worker" });
  const names = (desc: boolean) => list("planner", desc).map((row) => plannersIn(row)[0] ?? null);
  expect(names(true)).toEqual(["Zeta", "alpha", null]);
  expect(names(false)).toEqual([null, "alpha", "Zeta"]);
});

test("each list runs as many queries for many rows of one session as for one", () => {
  const actor = planner("Dashboard");
  const add = (number: number) => {
    const branch = feature(actor, `feat/${number}`);
    const taskId = taskBy(actor, issueBy(actor), branch);
    store.appendRun(actor, { taskId, role: "worker" });
    store.appendCheckRun(actor, { taskId, commitSha: "a".repeat(40) });
    pullRequest(number, { feature_id: branch });
  };
  const queriesOf = () =>
    [() => queries.issues(), () => queries.tasks(), () => queries.pullRequests(), () => list("planner")].map((read) => {
      const spy = spyOn(db, "query");
      read();
      const calls = spy.mock.calls.length;
      spy.mockRestore();
      return calls;
    });
  add(1);
  const one = queriesOf();
  for (let number = 2; number < 12; number += 1) add(number);
  expect(queriesOf()).toEqual(one);
});

describe("of conversations of one name whose sessions have no end, every page shows", () => {
  const PORT = 7479;
  const DAY_AND_A_HALF = 36 * 60 * 60_000;
  const quietly = <T>(act: () => T, since = new Date(Date.now() - DAY_AND_A_HALF)): T => {
    setSystemTime(since);
    try {
      return act();
    } finally {
      setSystemTime();
    }
  };

  /** A conversation with a task, a run and a message of its own, at the address `address`. */
  function working(address: string, name = "area/botob"): { issueId: string } {
    const session = store.openSession({ host: "codex", hostSessionId: address, role: "planner" });
    store.sessions.setHostName(HUMAN, session, name);
    store.sessions.setName(HUMAN, session, address, "tmb");
    const actor: Planner = { kind: "agent", role: "planner", host: "codex", session };
    const issueId = issueBy(actor);
    store.appendRun(actor, { taskId: taskBy(actor, issueId), role: "worker" });
    messageActs(store, actor, {}).notice(`From ${address}`);
    return { issueId };
  }

  type Named = { address: string; told_by: string };
  const toldBy = (named: readonly Named[]) => Object.fromEntries(named.map(({ address, told_by }) => [address, told_by]));

  /** What tells each conversation on each page, read through the routes the dashboard serves. */
  async function pages(issueIds: readonly string[], connections?: ConnectionReader) {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const none = { refresh: () => undefined, route: () => () => new Response(null) };
    const table = new DashboardRoutes(store, HUMAN, queries, guard, none as unknown as GraphReads, none as unknown as PullRequestRefresher, { projectDir: record.dir }, undefined, connections).table(null) as unknown as Record<string, (req: RouteRequest) => Promise<Response>>;
    const get = async <T>(route: string, params: Record<string, string> = {}): Promise<T> => {
      const answer = await table[route]!(Object.assign(new Request(`http://127.0.0.1:${PORT}${route}`, { headers: { host: `127.0.0.1:${PORT}` } }), { params }));
      expect(answer.status).toBe(200);
      return (await answer.json()) as T;
    };
    const live = await get<{ conversations: Named[] }>("/api/live");
    const runs = await get<{ planners: Named[] }[]>("/api/runs");
    const messages = await get<{ rows: { sender: Named }[] }>("/api/messages");
    const issues = await Promise.all(issueIds.map((id) => get<{ issue: { planners: Named[] } }>("/api/issues/:id", { id })));
    return {
      live: toldBy(live.conversations),
      runs: toldBy(runs.flatMap(({ planners }) => planners)),
      messages: toldBy(messages.rows.map(({ sender }) => sender)),
      issue: toldBy(issues.flatMap(({ issue }) => issue.planners)),
    };
  }
  const onEach = (told: Record<string, string>) => ({ live: told, runs: told, messages: told, issue: told });

  test("the one in use by its name alone, and one quiet past the engine's window by its address", async () => {
    const quiet = quietly(() => working("codex-15"));
    const used = working("codex-21");
    expect(await pages([quiet.issueId, used.issueId])).toEqual(onEach({ "codex-15": "address", "codex-21": "name" }));
  });

  test("two in use at once by their addresses", async () => {
    const made = [working("codex-15"), working("codex-21")];
    expect(await pages(made.map(({ issueId }) => issueId))).toEqual(onEach({ "codex-15": "address", "codex-21": "address" }));
  });

  describe("with none in use,", () => {
    const [EARLIEST, EARLIER, LAST] = [4, 3, 2].map((days) => new Date(Date.now() - days * DAY_AND_A_HALF)) as [Date, Date, Date];
    const quietSince = (since: Record<string, Date>) => Object.entries(since).map(([address, at]) => quietly(() => working(address), at).issueId);

    test("the one of two used last by its name alone, and the other by its address", async () => {
      const issues = quietSince({ "codex-21": LAST, "codex-15": EARLIER });
      expect(await pages(issues)).toEqual(onEach({ "codex-15": "address", "codex-21": "name" }));
    });

    test("the one of three used last by its name alone, and each earlier one by its address", async () => {
      const issues = quietSince({ "codex-15": EARLIER, "codex-21": LAST, "codex-9": EARLIEST });
      expect(await pages(issues)).toEqual(onEach({ "codex-9": "address", "codex-15": "address", "codex-21": "name" }));
    });

    test("two with one last event by their addresses", async () => {
      const issues = quietSince({ "codex-15": LAST, "codex-21": LAST });
      expect(await pages(issues)).toEqual(onEach({ "codex-15": "address", "codex-21": "address" }));
    });

    test("one with no end by its name alone beside an ended one used later, which shows its address", async () => {
      const issues = quietSince({ "codex-15": EARLIER, "codex-21": LAST });
      store.endSession("codex", "codex-21");
      expect(await pages(issues)).toEqual(onEach({ "codex-15": "name", "codex-21": "address" }));
    });
  });

  test("one its connection holds open as in use, however quiet it is", async () => {
    const made = [quietly(() => working("codex-15")), working("codex-21")];
    const connected: ConnectionReader = () => ({ sessions: ["codex-15", "codex-21"].map((hostSessionId) => ({ host: "codex", hostSessionId })), unnamed: false, namingHosts: ["codex"] });
    expect(await pages(made.map(({ issueId }) => issueId), connected)).toEqual(onEach({ "codex-15": "address", "codex-21": "address" }));
  });

  test("what is open read once for a list, and never where no name is shared", () => {
    let reads = 0;
    queries.sessionSigns = { connections: () => ((reads += 1), null) };
    const readsOf = (read: () => unknown) => ((reads = 0), read(), reads);
    const { issueId } = working("codex-15");
    working("codex-16", "another");
    const lists = [() => queries.issues(), () => queries.issueDetail(issueId), () => queries.tasks(), () => list()];
    expect(lists.map(readsOf)).toEqual([0, 0, 0, 0]);
    for (const address of ["codex-21", "codex-22"]) working(address);
    expect(lists.map(readsOf)).toEqual([1, 1, 1, 1]);
  });
});
