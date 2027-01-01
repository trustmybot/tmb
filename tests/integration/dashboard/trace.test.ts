// GET /api/trace/:kind/:id over a running dashboard: the same change from each kind of record, across two sessions on two
// hosts, 404 for what the record does not hold, and a decision handed to somebody else: what rests on it with its reasons, what
// only mentions it apart, and nothing of unrelated work that shares its session, its area and its milestone.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TraceDetail, TraceRecord } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { mirrorRow } from "../../lib/mirrored-rows.ts";
import { gitRepo } from "../../lib/project.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";
const USER = { decidedBy: "human", family: null } as const;
const PLANNER = { decidedBy: "planner", family: "Claude" } as const;
const MILESTONE = "v1";
const AREA = ["area/costs"];

let scratch: string;
let dashboard: RunningDashboard;
let ids: ReturnType<typeof seed>;

/** A change two planners worked on, a second issue its decision applies to, and work that only looks related. */
function seed(store: Store) {
  const planner = (host: string) => {
    const session = store.openSession({ host, hostSessionId: host, role: "planner" });
    store.sessions.setHostName(HUMAN, session, `talk on ${host}`);
    return { kind: "agent", role: "planner", host, session } as const;
  };
  const [first, second] = [planner("host-a"), planner("host-b")];
  const mirrored = (number: number, title: string, body = "") => mirrorRow(store, REMOTE, "issue", `I${number}`, { title, body, state: "open", remote_url: `https://${REMOTE}/issues/${number}` });
  const goal = store.createIssue(HUMAN, { title: "The goal", body: "", milestone: MILESTONE });
  const issue = mirrored(12, "The change", "## Required outcomes\n\n- [x] it starts\n- [ ] it ends\n");
  store.updateIssue(HUMAN, issue, { milestone: MILESTONE, labels: AREA });
  store.linkIssues(issue, "parent", goal, HUMAN);
  const old = store.appendComment(first, { issueId: issue, kind: "decision", body: "Do it the old way" });
  const decision = store.appendComment(first, { issueId: issue, kind: "decision", body: "## Decision\n\nDo it **this** way", attribution: USER });
  store.decisionLinks.add(first, decision, { kind: "replaces", targetId: old, reason: "the old way was slow" });

  const feature = store.createFeature(first, { name: "feat/change", baseBranch: "main", baseCommit: "b0" });
  const done = store.appendTask(first, { issueId: issue, title: "First half", state: "in_progress", featureId: feature });
  store.endRun(first, store.appendRun(first, { taskId: done, role: "worker", requestedModel: "opus" }), { outcome: "finished", model: "gpt-6-codex" });
  store.updateTask(first, done, { state: "done", move: { cause: "merged", causeRef: null } });
  const open = store.appendTask(second, { issueId: issue, title: "Second half", state: "in_progress", featureId: feature });
  store.appendRun(second, { featureId: feature, role: "reviewer" });
  const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P40", { url: `https://${REMOTE}/pull/40`, title: "Deliver it", state: "open", feature_id: feature, link_source: "tmb" });

  const served = mirrored(15, "What builds on it");
  const applied = store.appendTask(second, { issueId: served, title: "Built on it", state: "in_progress" });
  store.decisionLinks.add(first, decision, { kind: "applies_to", targetId: served, reason: "it uses this way" });
  const waitsFor = mirrored(18, "What is missing");
  const assumption = store.appendComment(second, { issueId: served, kind: "note", body: "We assume it holds", attribution: PLANNER });
  store.decisionLinks.add(second, assumption, { kind: "waits_on", targetId: waitsFor, reason: "nothing records it yet" });
  const conflict = store.appendComment(second, { issueId: served, kind: "decision", body: "Do it another way", attribution: PLANNER });
  store.decisionLinks.add(second, conflict, { kind: "conflicts_with", targetId: decision, reason: "both cannot hold" });
  const mentions = mirrored(21, "Mentions it", "As settled in #12.");

  const unrelated = store.createIssue(first, { title: "Unrelated", body: "", milestone: MILESTONE, labels: AREA });
  const unrelatedTask = store.appendTask(first, { issueId: unrelated, title: "Unrelated work", state: "in_progress" });
  const bare = mirrorRow(store, REMOTE, "pull_request", "P50", { url: `https://${REMOTE}/pull/50`, title: "Alone", state: "open" });
  const onPullRequest = mirrorRow(store, REMOTE, "comment", "C1", { pull_request_id: bare, kind: "decision", body: "Not on an issue" });
  return { goal, issue, old, decision, done, open, pullRequest, served, applied, waitsFor, assumption, conflict, mentions, unrelated, unrelatedTask, bare, onPullRequest };
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-trace-")));
  gitRepo(scratch, { "README.md": "trace\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    writeSetting(opened.store, HUMAN, "sync", SYNC_OFF);
    ids = seed(opened.store);
  } finally {
    opened.store.close();
  }
  dashboard = await spawnDashboard(scratch);
});
afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const read = (kind: string, id: string) => fetch(new URL(`api/trace/${kind}/${id}`, dashboard.url));
async function trace(kind: string, id: string): Promise<TraceDetail> {
  const answer = await read(kind, id);
  expect(answer.status).toBe(200);
  return (await answer.json()) as TraceDetail;
}
const idsOf = (list: readonly { record: TraceRecord }[]) => list.map(({ record }) => record.id).sort();

describe("the read", () => {
  test("gives the same change from its issue, a task, its pull request and a decision, each with its own start", async () => {
    const starts = [["issue", ids.issue], ["task", ids.open], ["pull_request", ids.pullRequest], ["decision", ids.decision], ["note", ids.assumption]] as const;
    const [fromIssue, ...others] = await Promise.all(starts.slice(0, 4).map(([kind, id]) => trace(kind, id)));
    for (const other of others) expect({ ...other, start: null, affected: null }).toEqual({ ...fromIssue!, start: null, affected: null } as never);
    for (const [i, each] of [fromIssue!, ...others].entries()) expect(each.start).toMatchObject({ kind: starts[i]![0], id: starts[i]![1] });
    expect((await trace(...starts[4])).goal.map(({ issue }) => issue.id)).toEqual([ids.served]);
  });

  test("holds the goal, the work across sessions and hosts with its agents, and what waits", async () => {
    const { goal, tasks, waiting, linked_issues, affected, other_pull_requests } = await trace("issue", ids.issue);
    expect(goal).toMatchObject([{ issue: { id: ids.issue }, parents: [{ id: ids.goal, title: "The goal" }], milestone: { title: MILESTONE, id: expect.any(String) } }]);
    expect(tasks.map(({ task, merged, pull_requests }) => [task.id, merged, pull_requests.map(({ id }) => id)])).toEqual([[ids.open, false, [ids.pullRequest]], [ids.done, true, [ids.pullRequest]]]);
    expect(tasks.flatMap(({ conversations }) => conversations.map(({ ran_as, session }) => [session?.name, ran_as]))).toEqual([["talk on host-b", [{ role: "planner", host: "host-b" }]], ["talk on host-a", [{ role: "planner", host: "host-a" }]]]);
    expect(tasks[1]!.agents).toMatchObject([
      { role: "worker", host: "host-a", model: "gpt-6-codex", requested_model: "opus", ran_another_model: true, maker: "OpenAI", runs: 1, of_branch: false },
      { role: "reviewer", host: "host-b", model: null, of_branch: true },
    ]);
    expect(waiting).toMatchObject({ tasks: [{ id: ids.open }], issues: [{ issue: { id: ids.issue }, outcomes: [{ status: "unmet", evidence: "it ends" }] }] });
    expect(linked_issues).toMatchObject([{ relation: "parent", from: { id: ids.issue }, to: { id: ids.goal }, reason: null }]);
    expect(affected).toBeNull();
    expect(other_pull_requests).toEqual([]);
  });

  test("says who decided, or that it is not recorded, and each status with its reason, a conflict included", async () => {
    const { decisions, linked_entries } = await trace("issue", ids.issue);
    expect(decisions.map(({ entry, decided_by, status }) => [entry.id, decided_by, status])).toEqual([[ids.decision, "user", "in conflict"], [ids.old, "not recorded", "replaced"]]);
    expect(decisions.map(({ because }) => because.map(({ other, reason }) => [other.id, reason]))).toEqual([[[ids.conflict, "both cannot hold"]], [[ids.decision, "the old way was slow"]]]);
    expect(decisions[0]!.applies_to).toMatchObject([{ record: { id: ids.served }, reason: "it uses this way" }]);
    expect(linked_entries).toMatchObject([{ entry: { id: ids.conflict }, status: "in conflict", link: { relation: "conflicts_with", reason: "both cannot hold" } }]);
  });

  test("names the issue that has work and no decision", async () => {
    expect((await trace("issue", ids.unrelated)).without_decision.map(({ id }) => id)).toEqual([ids.unrelated]);
  });

  test("gives a pull request tied to no work alone", async () => {
    expect(await trace("pull_request", ids.bare)).toMatchObject({ goal: [], decisions: [], tasks: [], other_pull_requests: [{ id: ids.bare }] });
  });

  test("answers 404 for a record it does not hold, one of another kind, a kind it does not know, and a decision on a pull request", async () => {
    const missing = [["issue", "01NOTHING"], ["decision", ids.issue], ["note", ids.decision], ["milestone", ids.issue], ["toString", ids.issue], ["decision", ids.onPullRequest]] as const;
    expect(await Promise.all(missing.map(async ([kind, id]) => (await read(kind, id)).status))).toEqual(missing.map(() => 404));
  });
});

describe("a decision handed to somebody else", () => {
  test("shows open work, merged work and follow-ups apart, each with the link that is its reason", async () => {
    const { open_work, merged, follow_ups } = (await trace("decision", ids.decision)).affected!;
    expect(idsOf(open_work)).toEqual([ids.open, ids.served, ids.applied].sort());
    expect(idsOf(merged)).toEqual([ids.done]);
    expect(idsOf(follow_ups)).toEqual([ids.old, ids.assumption, ids.conflict].sort());
    const reasonOf = (id: string) => [...open_work, ...merged, ...follow_ups].find(({ record }) => record.id === id)!.because;
    expect(reasonOf(ids.applied)).toMatchObject([{ relation: "applies_to", from: { id: ids.decision }, to: { id: ids.served, title: "What builds on it" }, reason: "it uses this way" }]);
    expect(reasonOf(ids.done)).toMatchObject([{ relation: "own_issue", to: { id: ids.issue }, reason: null }]);
    expect(reasonOf(ids.assumption)).toMatchObject([{ relation: "waits_on", from: { is_assumption: true }, to: { id: ids.waitsFor } }]);
  });

  test("keeps what only mentions its issue apart, with where", async () => {
    expect((await trace("decision", ids.decision)).affected!.possible).toMatchObject([{ record: { id: ids.mentions }, where: { names: "issue", field: "body", line: 1, mention: "#12" } }]);
  });

  test("holds nothing of unrelated work of the same session, area and milestone", async () => {
    const answer = JSON.stringify(await trace("decision", ids.decision));
    for (const unrelated of [ids.unrelated, ids.unrelatedTask, "Unrelated"]) expect(answer).not.toContain(unrelated);
  });
});

test("the issue's page read names a decision's status only where a link gives it one", async () => {
  const { comments } = (await (await fetch(new URL(`api/issues/${ids.issue}`, dashboard.url))).json()) as { comments: { id: string; link_status: string | null }[] };
  expect(comments.map(({ id, link_status }) => [id, link_status])).toEqual([[ids.old, "replaced"], [ids.decision, "in conflict"]]);
  const other = (await (await fetch(new URL(`api/issues/${ids.served}`, dashboard.url))).json()) as { comments: Record<string, unknown>[] };
  expect(other.comments.find(({ id }) => id === ids.assumption)).not.toHaveProperty("link_status");
});
