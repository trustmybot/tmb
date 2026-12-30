// The failed checks of a merge queue's combined commit, through a poll and a listener's fold: read once, tied to every pull request
// dropped with the commit, and ended by the commit that merged. The answers are small ones in GitHub's GraphQL shape. No network.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { QUEUE_FAILURES_ROW } from "../../../src/syncer/queue-failures.ts";
import { type Answer, type Ask, foldPullRequest, type Request, syncProject } from "../../../src/syncer/index.ts";
import { allFailedChecks, annotationsAnswer, asksAnnotations, dir, eventCount, failedChecksAnswer, graphqlStandIn, openedStore, pullRequestNode, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const PR = (number: number) => `https://${REMOTE}/pull/${number}`;
const START = Date.parse("2026-12-22T00:00:00Z");
/** A day, in minutes. */
const DAY = 24 * 60;
const minute = (at: number): string => new Date(START + at * 60_000).toISOString().replace(".000Z", "Z");
const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };

type Run = { name?: string; passed?: boolean; at: number };
/** `running` says a check has not ended, which GitHub's answer shows only as the status of its suite. */
type QueueCommit = { parents?: string[]; runs: Run[]; checks?: string | null; running?: boolean };
type Pull = { state: "open" | "closed" | "merged"; changedAt: number; drops: { commit: string; at: number; reason?: string }[]; mergeCommit?: string };

/** The remote: the queue's commits, those that merged included, and the pull requests. A test changes them between polls. */
let commits: Record<string, QueueCommit>;
let pulls: Record<number, Pull>;
let instead: (request: Request) => Answer | null;
let clock: number;
beforeEach(() => {
  set("base_branch", "dev");
  [commits, pulls, instead, clock] = [{}, {}, () => null, 0];
});

const resultOf = ({ runs, checks, running }: QueueCommit): string | null => (checks !== undefined ? checks : runs.some((run) => run.passed !== true) ? "FAILURE" : running === true ? "PENDING" : runs.length === 0 ? null : "SUCCESS");
const rollup = (commit: QueueCommit) => (resultOf(commit) === null ? null : { state: resultOf(commit) });
const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
/** The suite GitHub makes for an installed app that never starts a run: it stays queued for good. */
const idleSuite = (oid: string) => ({ id: `I_${oid}`, status: "QUEUED", app: { name: "Idle" }, workflowRun: null, checkRuns: page([]) });
const commitNode = (oid: string) => ({
  id: `C_${oid}`,
  oid,
  statusCheckRollup: rollup(commits[oid]!),
  status: null,
  checkSuites: page([idleSuite(oid), { id: `S_${oid}`, status: commits[oid]!.running === true ? "IN_PROGRESS" : "COMPLETED", app: { name: "GitHub Actions" }, workflowRun: { runAttempt: 1, workflow: { name: "CI" } }, checkRuns: page(commits[oid]!.runs.map((run) => ({ id: `${oid}-${run.name ?? "test"}-${run.at}`, name: run.name ?? "test", conclusion: run.passed === true ? "SUCCESS" : "FAILURE", completedAt: minute(run.at), detailsUrl: null }))) }]),
});
const listed = (number: number, { state, changedAt, mergeCommit = null }: Omit<Pull, "mergeCommit"> & { mergeCommit?: string | null }) => ({
  html_url: PR(number), node_id: `P${number}`, number, title: "Work", body: "", state: state === "open" ? "open" : "closed", merged_at: state === "merged" ? minute(changedAt) : null, merge_commit_sha: mergeCommit,
  draft: false, user: { login: "octocat" }, head: { sha: `head${number}`, ref: `feat/${number}`, repo: { full_name: "trustmybot/tmb" } }, base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
  labels: [], assignees: [], created_at: minute(-100), updated_at: minute(changedAt),
});
const node = (pull: Pull) => ({
  ...pullRequestNode({ state: pull.state === "open" ? "OPEN" : pull.state === "merged" ? "MERGED" : "CLOSED", checks: "SUCCESS" }),
  queueDrops: { nodes: pull.drops.map(({ commit, at, reason = "failed_checks" }) => ({ reason, createdAt: minute(at), beforeCommit: { id: `C_${commit}`, oid: commit, parents: { nodes: (commits[commit]!.parents ?? []).map((oid) => ({ oid })) }, statusCheckRollup: rollup(commits[commit]!) } })) },
});

/** The remote's ask, with the queue's commits it was asked to read, by id or as a merge commit. */
function remote(): { ask: Ask; read: string[][]; batched: Request[] } {
  const read: string[][] = [];
  const batched: Request[] = [];
  const all = Object.entries(pulls).map(([number, pull]) => listed(Number(number), pull));
  const lists = recordedAsk([...all.map((each): [string, Answer] => [`/pulls/${each.number}`, json(each)]), ["/pulls?", json(all)], ["repos/", json([])]]);
  const details = graphqlStandIn(Object.fromEntries(Object.entries(pulls).map(([number, pull]) => [`P${number}`, node(pull)])));
  const ask: Ask = async (request) => {
    if (request.graphql === undefined) return lists.ask(request);
    if (asksAnnotations(request)) return annotationsAnswer(["a test broke", "FAILURE"]);
    const { variables } = request.graphql;
    if (Array.isArray(variables.commits)) read.push((variables.commits as string[]).map((id) => id.slice(2)));
    if (typeof variables.oid === "string") read.push([variables.oid]);
    if (Array.isArray(variables.ids)) batched.push(request);
    const other = instead(request);
    if (other !== null) return other;
    if (Array.isArray(variables.commits)) return json({ data: { nodes: (variables.commits as string[]).map((id) => commitNode(id.slice(2))) } });
    if (typeof variables.oid === "string") return json({ data: { repository: { object: commitNode(variables.oid) } } });
    return typeof variables.id === "string" ? failedChecksAnswer([]) : details(request);
  };
  return { ask, read, batched };
}
async function poll() {
  clock += 5;
  const now = new Date(minute(clock));
  const { ask, ...asked } = remote();
  expect((await syncProject(dir, { askFor: () => ask, force: true, now: () => now, fetchGit: async () => ({ ok: true, stdout: "", stderr: "", status: 0 }) }))[0]).toMatchObject({ ok: true });
  return asked;
}
async function fold(number: number) {
  const { ask, ...asked } = remote();
  expect(await foldPullRequest(openedStore(), ".", REPO, ask, number, { now: () => new Date(minute(clock)) })).toMatchObject({ ok: true });
  return asked;
}
const queued = (...numbers: number[]): void => { for (const number of numbers) pulls[number] = { state: "open", changedAt: -90, drops: [] }; };
const drop = (number: number, commit: string, at: number, reason?: string): void => { Object.assign(pulls[number]!, { changedAt: at }).drops.push({ commit, at, ...(reason === undefined ? {} : { reason }) }); };
const end = (number: number, state: "merged" | "closed", at: number, mergeCommit?: string): void => void Object.assign(pulls[number]!, { state, changedAt: at, mergeCommit });

const held = () =>
  withStore((store) => allFailedChecks().map((check) => ({ on: check.headCommit, next: check.nextPass?.commit ?? null, noPass: check.noPass, prs: store.failedChecks.pullRequestsTiedTo(check.id).map((id) => Number(String(store.mirror.rowOf("pull_request", id)!.url).split("/").at(-1))).sort() })));
const row = () => withStore((store) => store.mirror.syncRows(REMOTE).find((each) => each.list === QUEUE_FAILURES_ROW));

describe("a pull request dropped from a merge queue", () => {
  test("with a red commit has that commit's failure recorded once, with what failed inside it", async () => {
    queued(7);
    await poll();
    commits.q7 = { parents: ["base"], runs: [{ at: 6 }, { name: "lint", passed: true, at: 6 }] };
    drop(7, "q7", 7);
    expect((await poll()).read).toEqual([["q7"]]);
    expect(allFailedChecks()).toMatchObject([{ ranOn: "merge_queue", branch: "dev", pullRequestId: null, name: "test", workflow: "CI", headCommit: "q7", conclusion: "failure", failures: ["a test broke"], noPass: false }]);
    expect(held()).toEqual([{ on: "q7", next: null, noPass: false, prs: [7] }]);
    withStore((store) => expect(store.history(allFailedChecks()[0]!.id)[0]!.data.past).toBeUndefined());
    // It changes again, and its old drop comes with the answer.
    pulls[7]!.changedAt = 11;
    const events = eventCount();
    expect((await poll()).read).toEqual([]);
    expect(allFailedChecks()).toHaveLength(1);
    expect(eventCount()).toBe(events + 1);
  });

  test("with a commit built on others' ties those dropped with these too, not one that merged or one the record lacks", async () => {
    queued(5, 6, 7, 8);
    await poll();
    Object.assign(commits, { q5: { runs: [] }, q6: { parents: ["q5"], runs: [] }, q7: { parents: ["q6"], runs: [] }, q8: { parents: ["q7"], runs: [{ at: 6 }] } });
    end(5, "merged", 6, "q5");
    pulls[5]!.drops.push({ commit: "q5", at: 6, reason: "merged" });
    for (const number of [6, 7, 8]) drop(number, `q${number}`, 7);
    expect((await poll()).read).toEqual([["q8"]]);
    expect(held()).toEqual([{ on: "q8", next: null, noPass: false, prs: [6, 7, 8] }]);
  });

  test("and read by a listener's event is recorded then, and one read by a later event joins the failure", async () => {
    queued(7, 8);
    await poll();
    Object.assign(commits, { q7: { runs: [] }, q8: { parents: ["q7"], runs: [{ at: 6 }] } });
    drop(7, "q7", 7);
    drop(8, "q8", 7);
    expect((await fold(8)).read).toEqual([["q8"]]);
    expect(allFailedChecks()).toMatchObject([{ failures: ["a test broke"] }]);
    expect(held()).toMatchObject([{ prs: [8] }]);
    expect((await fold(7)).read).toEqual([]);
    expect(held()).toMatchObject([{ prs: [7, 8] }]);
  });

  test("while its commit is green or has no check costs no request", async () => {
    queued(7);
    commits.q7 = { runs: [{ passed: true, at: 1 }] };
    drop(7, "q7", 2, "manual");
    expect((await poll()).read).toEqual([]);
    expect(allFailedChecks()).toEqual([]);
  });

  test("while its commit still runs is read again until it ended", async () => {
    queued(7);
    await poll();
    commits.q7 = { runs: [], checks: "PENDING" };
    drop(7, "q7", 6);
    expect((await poll()).read).toEqual([["q7"]]);
    commits.q7 = { runs: [{ at: 11 }] };
    expect((await poll()).read).toEqual([["q7"]]);
    expect(held()).toMatchObject([{ on: "q7" }]);
    expect((await poll()).read).toEqual([]);
  });

  test("while other checks of its red commit still run is read again until they ended, so a later failure is recorded too", async () => {
    queued(7, 8);
    await poll();
    commits.q7 = { runs: [{ name: "lint", at: 6 }], running: true };
    drop(7, "q7", 7);
    drop(8, "q7", 7);
    expect((await poll()).read).toEqual([["q7"]]);
    expect(held()).toEqual([{ on: "q7", next: null, noPass: false, prs: [7, 8] }]);
    const events = eventCount();
    expect((await poll()).read).toEqual([["q7"]]);
    expect(eventCount()).toBe(events);
    commits.q7 = { runs: [{ name: "lint", at: 6 }, { name: "test", at: 16 }] };
    expect((await poll()).read).toEqual([["q7"]]);
    expect(allFailedChecks().map(({ name }) => name).sort()).toEqual(["lint", "test"]);
    expect(held()).toEqual([{ on: "q7", next: null, noPass: false, prs: [7, 8] }, { on: "q7", next: null, noPass: false, prs: [7, 8] }]);
    expect((await poll()).read).toEqual([]);
  });

  test("with a check that never ends on its red commit is given up after a day", async () => {
    queued(7);
    await poll();
    commits.q7 = { runs: [{ name: "lint", at: 6 }], running: true };
    drop(7, "q7", 7);
    await poll();
    clock = 7 + DAY - 6;
    expect((await poll()).read).toEqual([["q7"]]);
    // The first read past the day is the last one.
    expect((await poll()).read).toEqual([["q7"]]);
    expect((await poll()).read).toEqual([]);
    expect(allFailedChecks()).toHaveLength(1);
  });

  test("before the first poll has its failure recorded as past", async () => {
    queued(7);
    commits.q7 = { runs: [{ at: -10 }] };
    drop(7, "q7", -9);
    await poll();
    withStore((store) => expect(store.history(allFailedChecks()[0]!.id)[0]!.data.past).toBe(true));
  });
});

describe("a failure in a merge queue ends", () => {
  /** Pull requests 7 and 8, dropped with one red commit. */
  const dropped = async (): Promise<void> => {
    queued(7, 8);
    await poll();
    commits.q7 = { runs: [{ at: 6 }] };
    drop(7, "q7", 7);
    drop(8, "q7", 7);
    await poll();
    expect(held()).toEqual([{ on: "q7", next: null, noPass: false, prs: [7, 8] }]);
  };

  test("by the pass on the commit that one of its pull requests later merged as, read once", async () => {
    await dropped();
    commits.m7 = { runs: [{ passed: true, at: 11 }] };
    end(7, "merged", 12, "m7");
    drop(7, "m7", 12, "merged");
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: "m7", noPass: false }]);
    expect((await poll()).read).toEqual([]);
  });

  test("by a pass that comes late on a red merge commit, which is read until its checks ended", async () => {
    await dropped();
    commits.m7 = { runs: [{ name: "lint", at: 11 }], running: true };
    end(7, "merged", 12, "m7");
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: null, noPass: false }]);
    commits.m7 = { runs: [{ name: "lint", at: 11 }, { passed: true, at: 17 }] };
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: "m7", noPass: false }]);
    expect((await poll()).read).toEqual([]);
  });

  test("by a pass on a red merge commit at once, though another check there still runs", async () => {
    await dropped();
    commits.m7 = { runs: [{ name: "lint", at: 11 }, { passed: true, at: 11 }], running: true };
    end(7, "merged", 12, "m7");
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: "m7" }]);
    expect((await poll()).read).toEqual([]);
  });

  test("with no pass a day after the merge when a check of the merge commit never ends", async () => {
    await dropped();
    commits.m7 = { runs: [{ name: "lint", at: 11 }], running: true };
    end(7, "merged", 12, "m7");
    end(8, "closed", 12);
    await poll();
    clock = 12 + DAY - 6;
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ noPass: false }]);
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: null, noPass: true }]);
    expect((await poll()).read).toEqual([]);
  });

  test("with no pass only once all its pull requests ended", async () => {
    await dropped();
    commits.m7 = { runs: [{ name: "lint", passed: true, at: 11 }] };
    end(7, "merged", 12, "m7");
    expect((await poll()).read).toEqual([["m7"]]);
    expect(held()).toMatchObject([{ next: null, noPass: false }]);
    expect((await poll()).read).toEqual([]);
    end(8, "closed", 21);
    expect((await poll()).read).toEqual([]);
    expect(held()).toMatchObject([{ next: null, noPass: true }]);
  });

  test("in a listener's event of the merge too", async () => {
    await dropped();
    commits.m8 = { runs: [{ passed: true, at: 11 }] };
    end(8, "merged", 12, "m8");
    expect((await fold(8)).read).toEqual([["m8"]]);
    expect(held()).toMatchObject([{ next: "m8" }]);
  });
});

describe("a merge queue that cannot be read", () => {
  test("for a refused commit costs nothing else, is kept on the row, and is asked again", async () => {
    queued(7);
    await poll();
    commits.q7 = { runs: [{ at: 6 }] };
    drop(7, "q7", 7);
    instead = (request) => (request.graphql?.variables.commits === undefined ? null : down);
    await poll();
    expect(allFailedChecks()).toEqual([]);
    expect(row()!.lastError).toStartWith("failed: the merge queue's failed checks: the remote answered 502");
    withStore((store) => { for (const each of store.mirror.syncRows(REMOTE)) if (each.list !== QUEUE_FAILURES_ROW) expect(each.lastError).toBeNull(); });
    instead = () => null;
    expect((await poll()).read).toEqual([["q7"]]);
    expect(held()).toMatchObject([{ on: "q7", prs: [7] }]);
    expect(row()!.lastError).toBeNull();
  });

  test("as the server lacks a suite's status still has what failed recorded, and is not read again", async () => {
    queued(7);
    await poll();
    commits.q7 = { runs: [{ at: 6 }], running: true };
    drop(7, "q7", 7);
    const lacks = { errors: [{ message: "Field 'status' doesn't exist on type 'CheckSuite'", extensions: { code: "undefinedField", typeName: "CheckSuite", fieldName: "status" } }] };
    instead = (request) => {
      if (request.graphql?.query.includes("id status app") === true) return json(lacks);
      const asked = request.graphql?.variables.commits as string[] | undefined;
      if (asked === undefined) return null;
      const nodes = asked.map((id) => commitNode(id.slice(2)));
      return json({ data: { nodes: nodes.map((each) => ({ ...each, checkSuites: page(each.checkSuites.nodes.map((suite) => ({ ...(suite as object), status: undefined }))) })) } });
    };
    expect((await poll()).read).toEqual([["q7"]]);
    expect(held()).toMatchObject([{ on: "q7", prs: [7] }]);
    expect((await poll()).read).toEqual([]);
    expect(row()!.lastError).toBeNull();
  });

  // Each in the form GitHub's GraphQL gives, made by hand.
  test.each([
    ["the event's type", "No such type RemovedFromMergeQueueEvent, so it can't be a fragment condition"],
    ["the event's kind", "Argument 'itemTypes' on Field 'timelineItems' has an invalid value ([REMOVED_FROM_MERGE_QUEUE_EVENT]). Expected type '[PullRequestTimelineItemsItemType!]'."],
  ])("as the server lacks %s is left out alone: the place in the queue and the timeline are still read", async (_, message) => {
    queued(7);
    instead = (request) => (request.graphql?.query.includes("RemovedFromMergeQueueEvent") === true ? json({ errors: [{ message }] }) : null);
    const { batched } = await poll();
    expect(batched).toHaveLength(2);
    const { query } = batched[1]!.graphql!;
    for (const kept of ["isInMergeQueue", "mergeQueueEntry", "ReviewRequestedEvent", "IssueFieldAddedEvent", "PinnedEvent"]) expect(query).toContain(kept);
    withStore((store) => expect(store.mirror.pullRequestAt(PR(7))).toMatchObject({ checks: "success" }));
    expect(row()!.lastError).toBeNull();
  });
});
