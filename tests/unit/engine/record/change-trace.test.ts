// change_trace follows one change through the record by its recorded links alone: the same answer from an issue, a
// task, a pull request or a decision, whichever session and host did the work, and nothing for work that only shares
// a session, an area or a milestone. Who decided is said only where the record holds it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import type { Actor, DecisionLinkKind, Store } from "../../../../src/engine/record/index.ts";
import { taskWorkDelivered } from "../../../../src/engine/record/issue-work.ts";
import { type ChangeTraceAnswer, changeTraceRead, UNTRUSTED_COMMENTS_NOTE } from "../../../../src/engine/tools/handlers/index.ts";
import { mirrorRow } from "../../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
const PULL_REQUEST = `https://${REMOTE}/pull/8`;

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
});
afterEach(() => record.close());

const trace = (id: string): ChangeTraceAnswer => changeTraceRead(store, HUMAN, { id });
/** An agent acting in a session of its own on `host`. */
const agent = (host: string, role: string): Extract<Actor, { kind: "agent" }> & { session: string } => ({ kind: "agent", role, host, session: store.openSession({ host, hostSessionId: `${host}-${role}`, role }) });
const ids = (items: readonly { id: string }[]): string[] => items.map(({ id }) => id).sort();

/** A change under a goal: two sessions on two hosts each did a task of it on one feature branch, whose pull request is open. */
function change() {
  const first = agent("host-a", "planner");
  const second = agent("host-b", "planner");
  const goal = store.createIssue(HUMAN, { title: "The goal", body: "Why it matters", milestone: "v1" });
  const issue = store.createIssue(HUMAN, { title: "The change", body: "## Required outcomes\n\n- [x] it starts\n- [ ] it ends\n", milestone: "v1" });
  store.linkIssues(issue, "parent", goal, HUMAN);
  const above = store.appendComment(first, { issueId: goal, kind: "decision", body: "Aim here", attribution: { decidedBy: "human", family: null } });
  const decision = store.appendComment(first, { issueId: issue, kind: "decision", body: "Do it this way", attribution: { decidedBy: "planner", family: "Claude" } });
  store.appendComment(first, { issueId: issue, kind: "note", body: "Only a note" });
  const feature = store.createFeature(first, { name: "feat/change", baseBranch: "main", baseCommit: "b0" });
  const done = store.appendTask(first, { issueId: issue, title: "First half", state: "in_progress", featureId: feature });
  store.appendRun(first, { taskId: done, role: "worker", requestedModel: "sonnet" });
  const open = store.appendTask(second, { issueId: issue, title: "Second half", state: "in_progress", featureId: feature });
  store.endRun(second, store.appendRun(second, { taskId: open, role: "worker" }), { outcome: "finished", model: "model-b" });
  store.updateFeature(first, feature, { prUrl: PULL_REQUEST, prHeadCommit: "c1" });
  const pullRequest = store.mirror.currentPullRequestOf(feature)!.id;
  return { first, second, goal, issue, above, decision, feature, done, open, pullRequest };
}

describe("the start", () => {
  test("an issue, a task, a pull request and a decision of one change give the same trace, across two sessions and two hosts", () => {
    const made = change();
    const fromIssue = trace(made.issue);
    expect(fromIssue.start).toMatchObject({ kind: "issue", id: made.issue, issues: [{ id: made.issue, title: "The change", state: "open" }] });
    for (const [kind, id] of [["task", made.open], ["pull_request", made.pullRequest], ["decision", made.decision]] as const) {
      const { start, affected, ...rest } = trace(id);
      expect(affected === undefined).toBe(kind !== "decision");
      expect({ ...rest, start: { ...start, kind: "issue", id: made.issue } }).toEqual(fromIssue);
      expect(start).toMatchObject({ kind, id });
    }
    expect(fromIssue.goal).toMatchObject([{ issueId: made.issue, milestone: { title: "v1" }, parents: [{ id: made.goal, title: "The goal", body: "Why it matters" }] }]);
    expect(fromIssue.work.sessions).toEqual([
      { id: made.first.session, host: "host-a", role: "planner" },
      { id: made.second.session, host: "host-b", role: "planner" },
    ]);
    expect(fromIssue.work.tasks).toMatchObject([
      { id: made.done, featureBranch: "feat/change", sessions: [made.first.session], agents: [{ host: "host-a", role: "worker", model: null, requestedModel: "sonnet", runs: 1 }], pullRequests: [made.pullRequest] },
      { id: made.open, sessions: [made.second.session], agents: [{ host: "host-b", role: "worker", model: "model-b", runs: 1 }], pullRequests: [made.pullRequest] },
    ]);
    expect(fromIssue.work.pullRequests).toMatchObject([{ id: made.pullRequest, url: PULL_REQUEST, state: "open" }]);
  });

  test("the agents of the runs on a task's branch that belong to no task stand after its own, marked as of the branch", () => {
    const { first, feature, done, open } = change();
    for (let round = 0; round < 2; round++) store.appendRun(first, { role: "reviewer", featureId: feature, requestedModel: "opus" });
    const elsewhere = store.createFeature(first, { name: "feat/other", baseBranch: "main", baseCommit: "b0" });
    store.appendRun(first, { role: "planner", featureId: elsewhere });
    const issue = store.getTask(done)!.issueId;
    const unbranched = store.appendTask(first, { issueId: issue, title: "On no branch", state: "in_progress" });
    const reviewer = { host: "host-a", role: "reviewer", model: null, requestedModel: "opus", runs: 2, of: "branch" };
    const agents = new Map(trace(issue).work.tasks.map((task) => [task.id, task.agents]));
    expect(agents.get(done)).toEqual([{ host: "host-a", role: "worker", model: null, requestedModel: "sonnet", runs: 1 }, reviewer] as never);
    expect(agents.get(open)).toMatchObject([{ host: "host-b", role: "worker" }, reviewer]);
    expect(agents.get(open)![0]).not.toHaveProperty("of");
    expect(agents.get(unbranched)).toEqual([]);
  });

  test("a pull request reaches the issue it closes and the issues of the tasks it is linked to one by one", () => {
    const closed = mirrorRow(store, REMOTE, "issue", "I7", { title: "Closed by it", body: "", state: "open", remote_url: `https://${REMOTE}/issues/7` });
    const held = store.createIssue(HUMAN, { title: "Its commit is in it" });
    const task = store.appendTask(HUMAN, { issueId: held, title: "t", state: "done" });
    const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: PULL_REQUEST, state: "open", closes: [7], assignees: [] });
    store.pullRequestTasks.recordTasks(SYNCER, pullRequest, [{ task, linkSource: "commit" }]);
    expect(ids(trace("o/r#8").start.issues)).toEqual([closed, held].sort());
    expect(ids(trace(closed).work.pullRequests)).toEqual([pullRequest]);
    expect(trace(held).work.tasks[0]!.pullRequests).toEqual([pullRequest]);
  });

  test("a pull request tied to no work gives itself and no issue", () => {
    const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: PULL_REQUEST, state: "open", closes: [], assignees: [] });
    const answer = trace(pullRequest);
    expect(answer.start.issues).toEqual([]);
    expect(answer.work).toMatchObject({ tasks: [], sessions: [], pullRequests: [{ id: pullRequest }] });
  });

  test("a note is refused with the issue to name, and an id the record lacks is not found", () => {
    const issue = store.createIssue(HUMAN, { title: "t" });
    const note = store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "n" });
    expect(() => trace(note)).toThrow(issue);
    expect(() => trace("01KA0000000000000000000000")).toThrow("no issue");
  });
});

test("a decision or a note of a pull request is refused as one, with the pull request to trace", () => {
  const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: PULL_REQUEST, state: "open", closes: [], assignees: [] });
  for (const kind of ["decision", "note"] as const) {
    const id = store.appendComment(HUMAN, { pullRequestId: pullRequest, kind, body: "On it" });
    expect(() => trace(id)).toThrow(`${id} is a ${kind} of a pull request, not of an issue: trace that pull request, ${pullRequest}.`);
  }
});

describe("decisions", () => {
  test("each names its issue and who decided, newest first, and one with no author recorded says so", () => {
    const { goal, issue, above, decision } = change();
    const old = store.appendComment(HUMAN, { issueId: issue, kind: "decision", body: "The user agreed: keep it", attribution: null });
    const answer = trace(issue);
    expect(answer.decisions).toEqual([
      { id: old, kind: "decision", issueId: issue, at: expect.any(String), decidedBy: "not recorded", status: "no later link recorded", text: "The user agreed: keep it" },
      { id: decision, kind: "decision", issueId: issue, at: expect.any(String), decidedBy: "planner", status: "no later link recorded", text: "Do it this way" },
      { id: above, kind: "decision", issueId: goal, at: expect.any(String), decidedBy: "user", status: "no later link recorded", text: "Aim here" },
    ]);
    expect(answer.noRecordedRationale).toEqual([]);
    expect(answer.linkedEntries).toEqual([]);
  });

  test("an issue with a task and no decision of its own has no recorded rationale; one with no task is not named", () => {
    const { goal } = change();
    const worked = store.createIssue(HUMAN, { title: "Worked on" });
    store.linkIssues(worked, "parent", goal, HUMAN);
    expect(trace(worked).noRecordedRationale).toEqual([]);
    store.appendTask(HUMAN, { issueId: worked, title: "t", state: "done" });
    const answer = trace(worked);
    expect(answer.noRecordedRationale).toEqual([worked]);
    expect(answer.decisions.map(({ issueId }) => issueId)).toEqual([goal]);
  });
});

describe("a decision's status", () => {
  let issue: string;
  beforeEach(() => void (issue = store.createIssue(HUMAN, { title: "The change" })));
  const write = (kind: "decision" | "note", body: string, on = issue) => store.appendComment(HUMAN, { issueId: on, kind, body });
  const decide = (body: string, on = issue) => write("decision", body, on);
  const link = (entry: string, kind: DecisionLinkKind, targetId: string) => store.decisionLinks.add(HUMAN, entry, { kind, targetId, reason: `why ${kind}` });
  /** The status of each entry and what gives it, by id. */
  const statuses = (of = issue): Record<string, (string | string[])[]> => Object.fromEntries(trace(of).decisions.map(({ id, status, because = [] }) => [id, [status, ...because.map((each) => [each.status, each.otherId, each.reason])]]));
  const UNLINKED = ["no later link recorded"];

  test("a replaced one names which replaced it and why, and a newer decision no link joins leaves it untouched", () => {
    const [first, second, unrelated] = [decide("Auto"), decide("Dark"), decide("Fonts")];
    expect(statuses()).toEqual({ [first]: UNLINKED, [second]: UNLINKED, [unrelated]: UNLINKED });
    link(second, "replaces", first);
    expect(statuses()).toEqual({ [first]: ["replaced", ["replaced", second, "why replaces"]], [second]: UNLINKED, [unrelated]: UNLINKED });
    store.decisionLinks.remove(HUMAN, second, "replaces", first);
    expect(statuses()[first]).toEqual(UNLINKED);
  });

  test("two in conflict both show it until one is replaced", () => {
    const [a, b] = [decide("A"), decide("B")];
    link(b, "conflicts_with", a);
    expect(statuses()).toEqual({ [a]: ["in conflict", ["in conflict", b, "why conflicts_with"]], [b]: ["in conflict", ["in conflict", a, "why conflicts_with"]] });
    const c = decide("C");
    link(c, "replaces", a);
    expect(statuses()).toEqual({ [a]: ["replaced", ["replaced", c, "why replaces"]], [b]: UNLINKED, [c]: UNLINKED });
  });

  test("one that became the user's after the planner's link reads in conflict at both ends, not replaced or narrowed", () => {
    let posts = 0;
    const planners = (on = issue) => mirrorRow(store, REMOTE, "comment", `D${++posts}`, { issue_id: on, kind: "decision", body: "Ours", decided_by: "planner", agent_family: "Claude" });
    const other = store.createIssue(HUMAN, { title: "Elsewhere" });
    const [first, second] = [planners(), planners()];
    const [replacing, narrowing] = [planners(other), planners(other)];
    link(replacing, "replaces", first);
    link(narrowing, "narrows", second);
    expect(Object.values(statuses()).map(([status]) => status)).toEqual(["narrowed", "replaced"]);
    for (const id of [first, second]) store.mirror.takeEditedText(SYNCER, "comment", id, { body: "Mine", decided_by: "human", agent_family: null }, null);
    expect(statuses()).toEqual({ [first]: ["in conflict", ["in conflict", replacing, "why replaces"]], [second]: ["in conflict", ["in conflict", narrowing, "why narrows"]] });
    expect(statuses(other)).toEqual({ [replacing]: ["in conflict", ["in conflict", first, "why replaces"]], [narrowing]: ["in conflict", ["in conflict", second, "why narrows"]] });
    expect(trace(issue).linkedEntries).toMatchObject([replacing, narrowing].map((id) => ({ id, status: "in conflict", link: { kind: "conflicts_with" } })));
    expect(trace(first).affected!.followUps).toMatchObject([{ id: replacing, because: [{ relation: "conflicts_with", reason: "why replaces" }] }]);
  });

  test("an assumption waits on an open issue and is due another look once it closes; a note with no link is left out", () => {
    const blocker = store.createIssue(HUMAN, { title: "Blocker" });
    const assumption = write("note", "We assume it is fast");
    write("note", "Only a note");
    link(assumption, "waits_on", blocker);
    expect(trace(issue).decisions).toMatchObject([{ id: assumption, kind: "note", status: "waiting", because: [{ otherId: blocker }] }]);
    store.updateIssue(HUMAN, blocker, { state: "closed" });
    expect(statuses()).toEqual({ [assumption]: ["due another look", ["due another look", blocker, "why waits_on"]] });
    expect(trace(issue).noRecordedRationale).toEqual([]);
  });

  test("a replaced entry's own links no longer count, but what it replaced stays replaced", () => {
    const [oldest, wide, middle, newest] = [decide("1"), decide("2"), decide("3"), decide("4")];
    link(middle, "replaces", oldest);
    link(middle, "narrows", wide);
    link(middle, "applies_to", issue);
    expect(statuses()[wide]).toEqual(["narrowed", ["narrowed", middle, "why narrows"]]);
    expect(trace(issue).decisions.find(({ id }) => id === middle)!.appliesTo).toEqual([{ kind: "issue", id: issue, reason: "why applies_to" }]);
    link(newest, "replaces", middle);
    expect(statuses()).toMatchObject({ [oldest]: ["replaced", ["replaced", middle, "why replaces"]], [wide]: UNLINKED, [middle]: ["replaced", ["replaced", newest, "why replaces"]] });
    expect(trace(issue).decisions.find(({ id }) => id === middle)!.appliesTo).toBeUndefined();
  });

  test("the status that matters most comes first and the others stay beside it", () => {
    const blocker = store.createIssue(HUMAN, { title: "Blocker" });
    const [a, b] = [decide("A"), decide("B")];
    link(b, "narrows", a);
    link(a, "waits_on", blocker);
    link(a, "conflicts_with", b);
    expect(trace(issue).decisions.find(({ id }) => id === a)).toMatchObject({ status: "in conflict", because: [{ status: "in conflict" }, { status: "waiting" }, { status: "narrowed" }] });
  });

  test("an entry elsewhere that a link joins to the trace is named with its issue and the link, unless it was replaced", () => {
    const other = store.createIssue(HUMAN, { title: "Elsewhere" });
    const task = store.appendTask(HUMAN, { issueId: issue, title: "t", state: "in_progress" });
    const here = decide("Here");
    const [replacing, applying, unlinked] = [decide("far", other), decide("far too", other), decide("apart", other)];
    link(replacing, "replaces", here);
    link(applying, "applies_to", task);
    const named = () => trace(issue).linkedEntries.map(({ id, kind, issue: on, link }) => [id, kind, on!.title, link.kind, link.targetId]);
    expect(named()).toEqual([[replacing, "decision", "Elsewhere", "replaces", here], [applying, "decision", "Elsewhere", "applies_to", task]]);
    expect(JSON.stringify(trace(issue))).not.toContain(unlinked);
    expect(trace(other).linkedEntries).toMatchObject([{ id: here, issue: { title: "The change" }, link: { kind: "replaces", entryId: replacing } }]);
    link(unlinked, "replaces", applying);
    expect(named()).toEqual([[replacing, "decision", "Elsewhere", "replaces", here]]);
  });
});

test("merged work, finished work not merged, open tasks and unticked outcomes are told apart, and a task names the one it replaced", () => {
  const { issue, done, open } = change();
  store.updateTask(HUMAN, done, { state: "done", move: { cause: "merged", causeRef: null } });
  const dropped = store.appendTask(HUMAN, { issueId: issue, title: "Dropped", state: "abandoned" });
  const again = store.appendTask(HUMAN, { issueId: issue, title: "Again", state: "done", replaces: dropped });
  const { work, waiting } = trace(issue);
  expect(work.tasks.map(({ id, state, merged, replaces }) => ({ id, state, merged, replaces }))).toEqual([
    { id: done, state: "done", merged: true, replaces: undefined },
    { id: open, state: "in_progress", merged: false, replaces: undefined },
    { id: dropped, state: "abandoned", merged: false, replaces: undefined },
    { id: again, state: "done", merged: false, replaces: dropped },
  ]);
  expect(waiting).toEqual({ openTasks: [open], issues: [{ issueId: issue, merged: false, acceptance: expect.stringContaining("1 required outcome is unmet"), outcomes: [{ status: "unmet", evidence: "it ends" }] }] });
});

describe("work merged by a pull request", () => {
  const [EARLY, LATE] = ["2020-01-01T00:00:00Z", "2100-01-01T00:00:00Z"];
  let issue: string;
  let pulls: number;
  beforeEach(() => {
    issue = store.createIssue(HUMAN, { title: "The change" });
    pulls = 20;
  });
  /** A pull request the record holds as merged at `at`. */
  const mergedPull = (at: string | null, data: Record<string, unknown> = {}) =>
    mirrorRow(store, REMOTE, "pull_request", `P${++pulls}`, { url: `https://${REMOTE}/pull/${pulls}`, state: "merged", closes: [], assignees: [], remote_merged_at: at, ...data });
  const start = (featureId?: string): string => store.appendTask(HUMAN, { issueId: issue, title: "t", state: "in_progress", ...(featureId === undefined ? {} : { featureId }) });
  const finish = (task: string, cause: "folded" | "passed_no_remote" = "passed_no_remote", commitSha?: string) => store.updateTask(HUMAN, task, { state: "done", ...(commitSha === undefined ? {} : { commitSha }), move: { cause, causeRef: null } });
  const reopen = (task: string) => store.updateTask(HUMAN, task, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "again" } });
  const branch = (name = "feat/x"): string => store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: "b0" });
  const isMerged = (task: string): boolean => {
    const { merged } = trace(issue).work.tasks.find(({ id }) => id === task)!;
    const decision = store.appendComment(HUMAN, { issueId: store.createIssue(HUMAN, { title: "Elsewhere" }), kind: "decision", body: "Settled" });
    store.decisionLinks.add(HUMAN, decision, { kind: "applies_to", targetId: task, reason: "why" });
    const { affected } = trace(decision);
    expect([affected!.merged, affected!.openWork].map((list) => list.map(({ id }) => id))).toEqual(merged ? [[task], []] : [[], [task]]);
    return merged;
  };

  test("holds its own task and each task it is linked to, though the record learned of the work only after the merge", () => {
    const [own, linked, neither] = [start(), start(), start()];
    for (const task of [own, linked, neither]) finish(task);
    mergedPull(EARLY, { task_id: own });
    store.pullRequestTasks.recordTasks(SYNCER, mergedPull(EARLY), [{ task: linked, linkSource: "commit" }]);
    expect([own, linked, neither].map(isMerged)).toEqual([true, true, false]);
    for (const task of [own, linked]) expect(taskWorkDelivered(store, store.getTask(task)!)).toBe(false);
  });

  test("holds no task while it is open or was closed without a merge", () => {
    const [open, closed] = [start(), start()];
    for (const [task, state] of [[open, "open"], [closed, "closed"]] as const) {
      finish(task);
      mergedPull(null, { task_id: task, state });
    }
    expect([open, closed].map(isMerged)).toEqual([false, false]);
  });

  test("holds the tasks folded into its feature branch before the merge, and none folded or started after it", () => {
    const [before, after] = [branch(), branch("feat/y")];
    const [held, notDone, folded, started] = [start(before), start(before), start(after), start(after)];
    finish(held, "folded");
    finish(folded, "folded");
    finish(started);
    mergedPull(LATE, { feature_id: before });
    mergedPull(EARLY, { feature_id: after });
    expect([held, notDone, folded, started].map(isMerged)).toEqual([true, false, false, false]);
  });

  test("does not hold a task whose commit the record names as left out of the merge", () => {
    const feature = branch();
    const [held, left] = [start(feature), start(feature)];
    finish(held, "folded", "c1");
    finish(left, "folded", "c2");
    mergedPull(new Date().toISOString(), { feature_id: feature });
    Bun.sleepSync(5);
    store.updateFeature(HUMAN, feature, { state: "open" }, { merged_head: "c1b", tip: "c2", undelivered: ["c2"] });
    expect([held, left].map(isMerged)).toEqual([true, false]);
  });

  test.each([["its own", null], ["its feature branch's", "feat/x"]] as const)("work done again after the merge of %s pull request is open until a later merge holds it", (_, name) => {
    const feature = name === null ? undefined : branch(name);
    const task = start(feature);
    const fold = (): void => finish(task, feature === undefined ? undefined : "folded");
    const holder = feature === undefined ? { task_id: task } : { feature_id: feature };
    fold();
    Bun.sleepSync(5);
    mergedPull(new Date().toISOString(), holder);
    expect(isMerged(task)).toBe(true);
    Bun.sleepSync(5);
    reopen(task);
    expect(isMerged(task)).toBe(false);
    fold();
    expect(isMerged(task)).toBe(false);
    mergedPull(LATE, holder);
    expect(isMerged(task)).toBe(true);
  });

  test("a task reopened before the merge is held by it, and a merge with no time counts from when the record learned of it", () => {
    const task = start();
    finish(task);
    reopen(task);
    finish(task);
    Bun.sleepSync(5);
    mergedPull(null, { task_id: task });
    expect(isMerged(task)).toBe(true);
    Bun.sleepSync(5);
    reopen(task);
    finish(task);
    expect(isMerged(task)).toBe(false);
  });

  test("makes the issue's waiting outcomes say that its work is merged", () => {
    store.updateIssue(HUMAN, issue, { body: "## Required outcomes\n\n- [ ] it ends\n" });
    const task = start();
    finish(task);
    mergedPull(EARLY, { task_id: task });
    expect(trace(issue).waiting.issues).toMatchObject([{ merged: true, acceptance: expect.stringContaining("the work is merged, but") }]);
  });

  test("is read once for all the tasks, however many there are", () => {
    const count = (): number => {
      const read = spyOn(store.sessionWork, "mergesHolding");
      trace(issue);
      const { length } = read.mock.calls;
      read.mockRestore();
      return length;
    };
    for (let n = 0; n < 20; n++) finish(start());
    expect(count()).toBe(1);
  });
});

describe("the handoff: two goals in one session and one area", () => {
  test("a trace from any record of the first goal shows all of it, and the other goal's work only where its text names the first, as possible", () => {
    const [shared, later] = [agent("host-a", "planner"), agent("host-b", "planner")];
    const labels = ["area/engine"];
    const onRemote = (number: number, title: string, body = "") => {
      const id = mirrorRow(store, REMOTE, "issue", `I${number}`, { title, body, state: "open", remote_url: `https://${REMOTE}/issues/${number}` });
      store.updateIssue(HUMAN, id, { labels });
      return id;
    };
    const work = (by: Actor, issueId: string, featureId: string, title: string, spec = "") => {
      const task = store.appendTask(by, { issueId, title, state: "in_progress", featureId, spec });
      store.appendRun(by, { taskId: task, role: "worker", requestedModel: `model of ${title}` });
      return task;
    };
    const branch = (by: Actor, name: string, number: number) => {
      const feature = store.createFeature(by, { name, baseBranch: "main", baseCommit: "b0" });
      return { feature, pullRequest: mirrorRow(store, REMOTE, "pull_request", `P${number}`, { url: `https://${REMOTE}/pull/${number}`, title: name, state: "open", feature_id: feature, link_source: "tmb" }) };
    };

    const goal = onRemote(1, "First goal");
    const parts = [onRemote(2, "First part"), onRemote(3, "Second part")];
    for (const part of parts) store.linkIssues(part, "parent", goal, HUMAN);
    const decision = store.appendComment(shared, { issueId: goal, kind: "decision", body: "Aim here", attribution: { decidedBy: "human", family: null } });
    const first = branch(shared, "feat/first", 40);
    const tasks = [work(shared, parts[0]!, first.feature, "one"), work(later, parts[1]!, first.feature, "two")];
    for (const part of parts) store.decisionLinks.add(shared, decision, { kind: "applies_to", targetId: part, reason: "it is a part of it" });

    const other = onRemote(11, "Other goal");
    const naming = onRemote(12, "Other part", "Much like o/r#1.");
    store.linkIssues(naming, "parent", other, HUMAN);
    const otherDecision = store.appendComment(shared, { issueId: other, kind: "decision", body: "Aim elsewhere" });
    const second = branch(shared, "feat/second", 41);
    const otherTasks = [work(shared, other, second.feature, "three"), work(shared, naming, second.feature, "four")];
    const strangers = [other, otherDecision, second.feature, second.pullRequest, ...otherTasks];

    // The pull request and the decision reach every part of the goal; an issue or a task its own part, with the goal and the decision above it.
    for (const start of [first.pullRequest, decision, ...parts, ...tasks]) {
      const { affected, ...confirmed } = trace(start);
      for (const stranger of [...strangers, naming, "Other"]) expect(JSON.stringify(confirmed)).not.toContain(stranger);
      expect(confirmed.decisions.map(({ id }) => id)).toContain(decision);
      expect(JSON.stringify(confirmed)).toContain(goal);
      const own = new Set(confirmed.start.issues.map(({ id }) => id));
      expect(ids(confirmed.work.tasks)).toEqual([...new Set([...tasks.filter((id) => own.has(store.getTask(id)!.issueId))])].sort());
      if (start === decision) {
        expect(ids(affected!.openWork)).toEqual([...parts, ...tasks].sort());
        expect([...affected!.merged, ...affected!.followUps]).toEqual([]);
        expect(affected!.possible).toMatchObject([{ id: naming, where: { names: "issue", field: "body", line: 1, mention: "o/r#1" } }]);
        for (const stranger of strangers) expect(JSON.stringify(affected)).not.toContain(stranger);
      } else expect(affected).toBeUndefined();
    }
    const whole = trace(first.pullRequest);
    expect(ids(whole.work.tasks)).toEqual([...tasks].sort());
    expect(ids(whole.work.sessions)).toEqual([shared.session, later.session].sort());
    expect(whole.work.tasks.flatMap(({ agents }) => agents.map(({ host, requestedModel }) => [host, requestedModel]))).toEqual([["host-a", "model of one"], ["host-b", "model of two"]]);
  });
});

describe("links", () => {
  test("unrelated work of the same session, area and milestone is nowhere in the trace", () => {
    const { first, issue, pullRequest } = change();
    const unrelated = store.createIssue(first, { title: "Unrelated", milestone: "v1", labels: ["area/engine"] });
    store.updateIssue(HUMAN, issue, { labels: ["area/engine"] });
    const decision = store.appendComment(first, { issueId: unrelated, kind: "decision", body: "Elsewhere" });
    const feature = store.createFeature(first, { name: "feat/unrelated", baseBranch: "main", baseCommit: "b0" });
    const task = store.appendTask(first, { issueId: unrelated, title: "Unrelated task", state: "in_progress", featureId: feature });
    store.appendRun(first, { taskId: task, role: "worker" });
    store.updateFeature(first, feature, { prUrl: `https://${REMOTE}/pull/9` });
    expect(trace(unrelated).work.sessions).toMatchObject([{ id: first.session }]);
    for (const start of [issue, pullRequest]) {
      const text = JSON.stringify(trace(start));
      for (const stranger of [unrelated, decision, feature, task, "nrelated", "Elsewhere", "pull/9"]) expect(text).not.toContain(stranger);
    }
  });

  test("each linked issue carries the kind of its link, from either end, and a removed link is gone", () => {
    const { goal, issue } = change();
    const blocker = store.createIssue(HUMAN, { title: "Blocker" });
    const copy = store.createIssue(HUMAN, { title: "Copy" });
    store.linkIssues(issue, "blocked_by", blocker, HUMAN);
    store.linkIssues(copy, "duplicate_of", issue, HUMAN);
    const linked = () => trace(issue).linked.map(({ kind, issueId, targetId, other }) => [kind, issueId, targetId, other.title]).sort();
    const kept = [["duplicate_of", copy, issue, "Copy"], ["parent", issue, goal, "The goal"]];
    expect(linked()).toEqual([["blocked_by", issue, blocker, "Blocker"], ...kept]);
    store.unlinkIssues(issue, "blocked_by", blocker, HUMAN);
    expect(linked()).toEqual(kept);
    store.unlinkIssues(issue, "parent", goal, HUMAN);
    const answer = trace(issue);
    expect(answer.goal[0]!.parents).toEqual([]);
    expect(answer.decisions.map(({ issueId }) => issueId)).toEqual([issue]);
  });
});

describe("text written on the remote", () => {
  const post = (login: string, role: string) => {
    const by = { remote_author: login, author_association: role };
    const mirrored = (number: number, title: string, body: string) => mirrorRow(store, REMOTE, "issue", `I${number}`, { title, body, state: "open", remote_url: `https://${REMOTE}/issues/${number}`, ...by });
    const parent = mirrored(5, "quokkaparent", "quokkaparentbody");
    const blocker = mirrored(6, "quokkablocker", "");
    const issue = mirrored(7, "quokkatitle", "## Required outcomes\n\n- [ ] quokkaoutcome\n");
    store.linkIssues(issue, "parent", parent, HUMAN);
    store.linkIssues(issue, "blocked_by", blocker, HUMAN);
    mirrorRow(store, REMOTE, "pull_request", "P8", { url: PULL_REQUEST, state: "open", closes: [7], assignees: [], title: "quokkapull", body: "quokkapullbody", author: login, author_association: role });
    return issue;
  };

  test("a stranger's words are left out, with who wrote them, and the answer is marked", () => {
    const answer = trace(post("mallory", "NONE"));
    expect(JSON.stringify(answer)).not.toContain("quokka");
    const withheld = { title: "", remoteAuthor: "mallory", authorAssociation: "NONE", textWithheld: expect.any(String) };
    expect(answer.start.issues).toMatchObject([withheld]);
    expect(answer.goal[0]!.parents).toMatchObject([{ ...withheld, body: "" }]);
    expect(answer.linked.map(({ other }) => other)).toMatchObject([withheld, withheld]);
    expect(answer.work.pullRequests).toMatchObject([{ url: PULL_REQUEST, remoteAuthor: "mallory", textWithheld: expect.any(String) }]);
    expect(answer.waiting.issues[0]!.outcomes).toEqual([{ status: "blocked", evidence: "" }]);
    expect(answer.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("a linked entry on a stranger's issue is named without the issue's title", () => {
    const theirs = post("mallory", "NONE");
    const issue = store.createIssue(HUMAN, { title: "Ours" });
    const here = store.appendComment(HUMAN, { issueId: issue, kind: "decision", body: "Here" });
    const there = store.appendComment(HUMAN, { issueId: theirs, kind: "decision", body: "There" });
    store.decisionLinks.add(HUMAN, there, { kind: "narrows", targetId: here, reason: "why" });
    const answer = trace(issue);
    expect(answer.linkedEntries).toMatchObject([{ id: there, issue: { id: theirs, title: "", remoteAuthor: "mallory", textWithheld: expect.any(String) } }]);
    expect(JSON.stringify(answer)).not.toContain("quokka");
    expect(answer.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("a member's words are shown and marked", () => {
    const answer = trace(post("ann", "MEMBER"));
    expect(answer.start.issues).toMatchObject([{ title: "quokkatitle", remoteAuthor: "ann", authorAssociation: "MEMBER" }]);
    expect(answer.work.pullRequests).toMatchObject([{ title: "quokkapull", remoteAuthor: "ann" }]);
    expect(answer.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("an answer with the project's own text alone carries no mark", () => {
    expect(trace(change().issue).untrusted).toBeUndefined();
  });
});
