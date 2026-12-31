// The planners' sessions behind each piece of work on the Trajectory pages: a task's, a run's, a check's, a pull
// request's and an issue's, on their lists and their own pages, named as each session is now.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { NO_RUN_FILTERS } from "../../../src/dashboard/record/run-filters.ts";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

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

/** Each planner a row names, with its host's own session ids. */
const plannersIn = (row: unknown) => ((row as AnyRow)["planners"] as { name: string; host_session_ids: string[] }[]).map(({ name, host_session_ids }) => [name, ...host_session_ids]);
const listed = (rows: readonly unknown[], id: string) => plannersIn((rows as AnyRow[]).find((row) => row["id"] === id));
const list = (key: "planner" | "started_at" = "started_at", desc = true) => queries.runList({ filters: NO_RUN_FILTERS, sort: { key, desc }, offset: 0 }).rows.map(({ row }) => row as AnyRow);
const ofIssue = (id: string) => ({ list: listed(queries.issues(), id), page: plannersIn(queries.issueDetail(id)!["issue"]) });
const ofPullRequest = (id: string) => ({ list: listed(queries.pullRequests(), id), page: plannersIn(queries.pullRequestDetail(id)!.pull_request) });
const both = (planners: string[][]) => ({ list: planners, page: planners });

describe("the planner behind", () => {
  test("a task is the session that made it", () => {
    const id = taskBy(planner("Dashboard"));
    expect(listed(queries.tasks(), id)).toEqual([["Dashboard", "Dashboard-id"]]);
    expect(plannersIn(queries.taskDetail(id)!["task"])).toEqual([["Dashboard", "Dashboard-id"]]);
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
    for (const { name, run, check } of made) for (const id of [run, check]) expect(listed(rows, id)).toEqual([[name, `${name}-id`]]);
  });

  test("a pull request is each session that made its tasks, the newest task's first, else the one that made its feature branch", () => {
    const [first, second, brancher] = [planner("First"), planner("Second"), planner("Brancher")];
    const worked = feature(brancher, "feat/worked");
    const issueId = issueBy(HUMAN);
    for (const actor of [first, second, first, second]) taskBy(actor, issueId, worked);
    expect(ofPullRequest(pullRequest(1, { feature_id: worked }))).toEqual(both([["Second", "Second-id"], ["First", "First-id"]]));
    expect(ofPullRequest(pullRequest(2, { feature_id: feature(brancher, "feat/empty") }))).toEqual(both([["Brancher", "Brancher-id"]]));
    expect(ofPullRequest(pullRequest(3, { task_id: taskBy(first) }))).toEqual(both([["First", "First-id"]]));
    expect(ofPullRequest(pullRequest(4, {}))).toEqual(both([]));
  });

  test("an issue is each session that made its tasks, the newest task's first, and with no task the one that wrote it", () => {
    const [writer, first, second] = [planner("Writer"), planner("First"), planner("Second")];
    const id = issueBy(writer);
    expect(ofIssue(id)).toEqual(both([["Writer", "Writer-id"]]));
    for (const actor of [second, first]) taskBy(actor, id);
    expect(ofIssue(id)).toEqual(both([["First", "First-id"], ["Second", "Second-id"]]));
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
  expect(listed(queries.tasks(), taskId)).toEqual([["After", "Before-id"]]);
  expect(ofIssue(issueId)).toEqual(both([["After", "Before-id"]]));
});

test("after a clear, work reads by the newest session's name with the id of the one that did it, and one name holds both ids when both worked", () => {
  const cleared = planner("Cleared");
  const issueId = issueBy(HUMAN);
  const before = taskBy(cleared, issueId);
  const next = planner("Next");
  store.conversations.join(HUMAN, next.session, store.conversations.ofSession(cleared.session)!.id);
  store.sessions.setHostName(HUMAN, next.session, "Next");
  expect(listed(queries.tasks(), before)).toEqual([["Next", "Cleared-id"]]);
  taskBy(next, issueId);
  expect(ofIssue(issueId)).toEqual(both([["Next", "Next-id", "Cleared-id"]]));
});

test("the runs list sorts by the planner's name", () => {
  for (const actor of [planner("Zeta"), planner("alpha"), NO_SESSION]) store.appendRun(actor, { taskId: taskBy(actor), role: "worker" });
  const names = (desc: boolean) => list("planner", desc).map((row) => plannersIn(row)[0]?.[0] ?? null);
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
