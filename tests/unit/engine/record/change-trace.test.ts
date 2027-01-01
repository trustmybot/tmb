// change_trace follows one change through the record by its recorded links alone: the same answer from an issue, a
// task, a pull request or a decision, whichever session and host did the work, and nothing for work that only shares
// a session, an area or a milestone. Who decided is said only where the record holds it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type ChangeTraceAnswer, changeTraceRead, DECISIONS_NOTE, UNTRUSTED_COMMENTS_NOTE } from "../../../../src/engine/tools/handlers/index.ts";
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
      const { start, ...rest } = trace(id);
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

describe("decisions", () => {
  test("each names its issue and who decided, oldest first, and one with no author recorded says so", () => {
    const { goal, issue, above, decision } = change();
    const old = store.appendComment(HUMAN, { issueId: issue, kind: "decision", body: "The user agreed: keep it", attribution: null });
    const answer = trace(issue);
    expect(answer.decisions).toEqual([
      { id: above, issueId: goal, at: expect.any(String), decidedBy: "user", text: "Aim here" },
      { id: decision, issueId: issue, at: expect.any(String), decidedBy: "planner", text: "Do it this way" },
      { id: old, issueId: issue, at: expect.any(String), decidedBy: "not recorded", text: "The user agreed: keep it" },
    ]);
    expect(answer.noRecordedRationale).toEqual([]);
    expect(answer.decisionsNote).toBe(DECISIONS_NOTE);
    expect(DECISIONS_NOTE).toContain("still applies is not recorded");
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
