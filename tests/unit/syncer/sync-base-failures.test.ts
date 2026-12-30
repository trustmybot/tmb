// The failed checks of a repo's base branch, through a poll: which are recorded, with which passes and pull requests, and what the
// reading costs. The remote is a small stand-in that answers in GitHub's GraphQL shape. No network.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FailedCheck } from "../../../src/engine/index.ts";
import { BASE_FAILURES_ROW } from "../../../src/syncer/base-failures.ts";
import { BASE_REQUESTS_MAX } from "../../../src/syncer/base-reads.ts";
import { CHECK_FIELDS_ROW } from "../../../src/syncer/failed-checks.ts";
import { BASE_HISTORY_COMMITS, COMMIT_CHECKS_BATCH } from "../../../src/syncer/github.ts";
import { type Answer, type Ask, type Request, syncProject } from "../../../src/syncer/index.ts";
import { allFailedChecks, annotationsAnswer, asksAnnotations, dir, eventCount, failedChecksAnswer, graphqlStandIn, pullRequestNode, recordedAsk, REMOTE, set, settings, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
import { git } from "../../lib/git.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A check run; `event` is what started its workflow run, a push when left out, and null for a suite of another CI, with no workflow run. */
type Run = { name?: string; workflow?: string; passed?: boolean; at?: number; event?: string | null };
/** A commit of the base branch: the runs on it, its commit statuses and the pull request it came with. `running` says a check has not ended,
 * which GitHub's answer shows only as the status of its suite. */
type Commit = { running?: boolean; oid: string; runs?: Run[]; statuses?: { context: string; state: string; at: number }[]; pr?: number; parent?: string };

const START = Date.parse("2026-12-22T00:00:00Z");
/** A time some minutes after the first poll; a negative one is before it. */
const minute = (at: number): string => new Date(START + at * 60_000).toISOString().replace(".000Z", "Z");
const PR = (number: number) => `https://${REMOTE}/pull/${number}`;
const runId = (oid: string, run: Run) => `${oid}-${run.workflow ?? "CI"}-${run.name ?? "test"}-${run.at ?? 0}`;
const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };

/** The remote: its base branch's commits, oldest first, and the numbers of the merged pull requests its lists give. A test changes them between polls. */
let base: Commit[];
let merged: number[];
/** Answers a request instead of the stand-in, null to leave it to it. */
let instead: (request: Request) => Answer | null;
let clock: number;
/** Whether the lists name the commit each merge made. */
let namesMergeCommit: boolean;
/** The number of a pull request open from the base branch into another; null for none. */
let release: number | null;

beforeEach(() => {
  set("base_branch", "dev");
  [base, merged, instead, clock, namesMergeCommit, release] = [[], [], () => null, 0, false, null];
});

/** GitHub's combined result of a commit, which leaves scheduled runs out. */
const resultOf = ({ runs = [], statuses = [], running }: Commit): string | null => {
  const counted = [...latest(runs.filter(({ event }) => event !== "schedule")).map(({ passed }) => passed === true), ...statuses.map(({ state }) => state === "SUCCESS")];
  return counted.includes(false) ? "FAILURE" : running === true ? "PENDING" : counted.length === 0 ? null : "SUCCESS";
};
const latest = (runs: Run[]): Run[] => [...new Map(runs.map((run) => [`${run.workflow} ${run.name}`, run])).values()];

const statusOf = ({ statuses }: Commit) =>
  statuses === undefined ? null : { contexts: statuses.map(({ context, state, at }) => ({ id: `${context}-${at}`, context, state, createdAt: minute(at), targetUrl: null })) };
/** The check suites of a commit, with their runs: one for each workflow and event. `names` are the checks whose passes alone are asked for. */
const suitesOf = (commit: Commit, names: string[] | null = null) => {
  const runsOf = (runs: Run[]) => page(runs.map((run) => ({ id: runId(commit.oid, run), name: run.name ?? "test", conclusion: run.passed === true ? "SUCCESS" : "FAILURE", completedAt: minute(run.at ?? 0), detailsUrl: `https://ci.example/${runId(commit.oid, run)}` })));
  const lists = (runs: Run[]) => (names === null ? { checkRuns: runsOf(runs) } : Object.fromEntries(names.map((name, index) => [`passed${index}`, runsOf(runs.filter((run) => run.passed === true && (run.name ?? "test") === name))])));
  const started = Map.groupBy(commit.runs ?? [], ({ workflow = "CI", event = "push" }) => `${workflow} ${event}`);
  return [
    // The suite GitHub makes for an installed app that never starts a run: it stays queued for good.
    { id: `I_${commit.oid}`, status: "QUEUED", conclusion: null, updatedAt: minute(0), app: { name: "Idle" }, workflowRun: null, ...lists([]) },
    ...(commit.running === true ? [{ id: `R_${commit.oid}`, status: "IN_PROGRESS", conclusion: null, updatedAt: minute(0), app: { name: "GitHub Actions" }, workflowRun: { event: "push", runAttempt: 1, workflow: { name: "Slow" } }, ...lists([]) }] : []),
    ...[...started].map(([key, runs]) => {
      const { workflow = "CI", event = "push" } = runs[0]!;
      return {
        id: `S_${commit.oid}_${key}`,
        status: "COMPLETED",
        conclusion: latest(runs).every(({ passed }) => passed === true) ? "SUCCESS" : "FAILURE",
        updatedAt: minute(Math.max(...runs.map(({ at = 0 }) => at))),
        app: { name: event === null ? workflow : "GitHub Actions" },
        workflowRun: event === null ? null : { event, runAttempt: 1, workflow: { name: workflow } },
        ...lists(runs),
      };
    }),
  ];
};

const history = (query: string) => ({
  ref: {
    target: {
      history: {
        nodes: base
          .map((commit, index) => ({
            id: `C_${commit.oid}`,
            oid: commit.oid,
            parents: { nodes: index === 0 ? [] : [{ oid: commit.parent ?? base[index - 1]!.oid }] },
            statusCheckRollup: resultOf(commit) === null ? null : { state: resultOf(commit) },
            status: statusOf(commit),
            ...(query.includes("checkSuites") ? { checkSuites: { totalCount: suitesOf(commit).length, nodes: suitesOf(commit).slice(0, 30) } } : {}),
            ...(query.includes("associatedPullRequests") ? { associatedPullRequests: { nodes: commit.pr === undefined ? [] : [{ id: `P${commit.pr}` }] } } : {}),
          }))
          .reverse()
          .slice(0, BASE_HISTORY_COMMITS),
      },
    },
  },
});
const commitNode = (id: string, names: string[] | null = null) => {
  const commit = base.find((each) => `C_${each.oid}` === id)!;
  return { id, oid: commit.oid, statusCheckRollup: resultOf(commit) === null ? null : { state: resultOf(commit) }, status: statusOf(commit), checkSuites: page(suitesOf(commit, names)) };
};

const pull = (number: number) => ({
  html_url: PR(number),
  node_id: `P${number}`,
  number,
  title: "Work",
  body: "",
  state: "closed",
  merged_at: minute(number),
  merge_commit_sha: namesMergeCommit ? `m${number}` : null,
  draft: false,
  user: { login: "octocat" },
  head: { sha: `head${number}`, ref: `feat/${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
  labels: [],
  assignees: [],
  created_at: minute(0),
  updated_at: minute(number),
});
/** A pull request open from the base branch into `main`, as a release is. */
const releasePull = (number: number) => ({ ...pull(number), state: "open", merged_at: null, merge_commit_sha: null, head: { sha: base.at(-1)!.oid, ref: "dev", repo: { full_name: "trustmybot/tmb" } }, base: { sha: "abc1234", ref: "main", repo: { full_name: "trustmybot/tmb" } }, updated_at: minute(clock) });

/** One poll, five minutes after the last. `own` are the requests it made for the base branch alone: `history`, or the commits it read. */
async function poll(): Promise<{ own: ("history" | string[])[]; batched: Request[] }> {
  clock += 5;
  const now = new Date(minute(clock));
  const own: ("history" | string[])[] = [];
  const batched: Request[] = [];
  const lists = recordedAsk([["/pulls?", json([...merged.map(pull), ...(release === null ? [] : [releasePull(release)])])], ["repos/", json([])]]);
  const ask: Ask = async (request) => {
    if (request.graphql === undefined) return lists.ask(request);
    const { query, variables } = request.graphql;
    if (asksAnnotations(request)) return instead(request) ?? annotationsAnswer(["a test broke", "FAILURE"]);
    if (Array.isArray(variables.commits)) own.push((variables.commits as string[]).map((id) => id.slice(2)));
    else if (Array.isArray(variables.ids)) batched.push(request);
    else if (variables.ref !== undefined) own.push("history");
    const other = instead(request);
    if (other !== null) return other;
    if (Array.isArray(variables.commits)) return json({ data: { nodes: (variables.commits as string[]).map((id) => commitNode(id)) } });
    if (typeof variables.id === "string") {
      const names = Object.entries(variables).flatMap(([key, value]) => (key.startsWith("name") ? [String(value)] : []));
      return failedChecksAnswer(variables.id === `P${release}` ? base.map(({ oid }) => commitNode(`C_${oid}`, names.length === 0 ? null : names)) : []);
    }
    if (variables.ids === undefined) return json({ data: { repository: history(query) } });
    const answer = graphqlStandIn({
      ...Object.fromEntries(merged.map((number) => [`P${number}`, pullRequestNode({ state: "MERGED", mergedBy: "ann", checks: "SUCCESS" })])),
      ...(release === null ? {} : { [`P${release}`]: pullRequestNode({ state: "OPEN", checks: "FAILURE" }) }),
    })(request) as Extract<Answer, { sent: true }>;
    const body = JSON.parse(answer.body);
    return variables.ref === undefined ? answer : json({ ...body, data: { ...body.data, repository: history(query) } });
  };
  const [outcome] = await syncProject(dir, { askFor: () => ask, force: true, now: () => now, fetchGit: async () => ({ ok: true, stdout: "", stderr: "", status: 0 }) });
  expect(outcome).toMatchObject({ ok: true });
  return { own, batched };
}
/** Merges a pull request, whose commit on the base branch then has these runs. */
const merge = (number: number, runs: Run[] = []): void => {
  merged.push(number);
  base.push({ oid: `m${number}`, pr: number, runs });
};
const on = (oid: string): Commit => base.find((commit) => commit.oid === oid)!;
const pass = (at: number, more: Run = {}): Run => ({ passed: true, at, ...more });
const fail = (at: number, more: Run = {}): Run => ({ at, ...more });
const NIGHTLY: Run = { name: "nightly", workflow: "Nightly soak", event: "schedule" };
/** Whether a request asks for the checks of commits, of this one when it is named. */
const reads = (request: Request, oid?: string): boolean => {
  const commits = request.graphql?.variables.commits as string[] | undefined;
  return commits !== undefined && (oid === undefined || commits.includes(`C_${oid}`));
};

/** The failures held, the first that ended first, as commit and passes, the pull requests by number, and whether each is past. */
const held = () =>
  withStore((store) =>
    store.failedChecks
      .pageFailedChecks({ limit: 100, offset: 0 })
      .checks.reverse()
      .map((check: FailedCheck) => ({
        on: check.headCommit,
        next: check.nextPass?.commit ?? null,
        last: check.lastPass?.commit ?? null,
        prs: store.failedChecks.pullRequestsTiedTo(check.id).map((id) => Number(String(store.mirror.rowOf("pull_request", id)!.url).split("/").at(-1))).sort((a, b) => a - b),
        past: store.history(check.id)[0]!.data.past === true,
      })),
  );
const row = () => withStore((store) => store.mirror.syncRows(REMOTE).find((each) => each.list === BASE_FAILURES_ROW));

/** A base branch that passed on pull request 1, already polled. */
const greenBase = async (): Promise<void> => {
  merge(1, [pass(-60)]);
  await poll();
  expect(allFailedChecks()).toEqual([]);
};

describe("a check that failed on the base branch", () => {
  test("after a merge is recorded with its commit, link, workflow, failed tests and the pull request merged since its last pass", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    expect(allFailedChecks()).toMatchObject([{ ranOn: "base_branch", branch: "dev", pullRequestId: null, name: "test", workflow: "CI", headCommit: "m2", conclusion: "failure", endedAt: minute(6), url: "https://ci.example/m2-CI-test-6", failures: ["a test broke"], lastPass: { commit: "m1", at: minute(-60) } }]);
    expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
    const events = eventCount();
    await poll();
    expect(eventCount()).toBe(events);
  });

  test("on a schedule is recorded, whatever its workflow is called, with every pull request merged since it last passed", async () => {
    merge(1, [pass(-60), pass(-50, NIGHTLY)]);
    merge(2, [pass(-40)]);
    merge(3, [pass(-30)]);
    await poll();
    on("m3").runs!.push(fail(7, NIGHTLY));
    await poll();
    expect(allFailedChecks()).toMatchObject([{ workflow: "Nightly soak", headCommit: "m3" }]);
    expect(held()).toEqual([{ on: "m3", next: null, last: "m1", prs: [2, 3], past: false }]);
  });

  for (const [name, passesOn] of [["a later commit", "m3"], ["the same commit", "m2"]] as const) {
    test(`on a schedule ends with its pass on ${name}, though the combined result was green all along, and its next failure is a new one`, async () => {
      merge(1, [pass(-60), pass(-50, NIGHTLY)]);
      merge(2, [pass(-40)]);
      await poll();
      on("m2").runs!.push(fail(6, NIGHTLY));
      await poll();
      merge(3, [pass(11)]);
      await poll();
      expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
      on(passesOn).runs!.push(pass(16, NIGHTLY));
      await poll();
      expect(held()).toMatchObject([{ on: "m2", next: passesOn }]);
      merge(4, [pass(21)]);
      await poll();
      on("m4").runs!.push(fail(26, NIGHTLY));
      await poll();
      expect(held()[1]).toEqual({ on: "m4", next: null, last: passesOn, prs: passesOn === "m3" ? [4] : [3, 4], past: false });
    });
  }

  test("on a commit that was red already is recorded, also after a newer commit landed", async () => {
    merge(1, [pass(-60), pass(-60, { name: "lint" }), pass(-50, NIGHTLY)]);
    await poll();
    merge(2, [pass(6), fail(6, { name: "lint" })]);
    await poll();
    on("m2").runs!.push(fail(8, NIGHTLY), fail(9, { name: "late", workflow: "Slow" }));
    merge(3, [pass(11), pass(11, { name: "lint" })]);
    await poll();
    expect(allFailedChecks().map(({ name, headCommit }) => [name, headCommit]).sort()).toEqual([["late", "m2"], ["lint", "m2"], ["nightly", "m2"]]);
  });

  test("as a commit status is recorded, and ends when the status passes", async () => {
    await greenBase();
    merge(2, [pass(6)]);
    on("m2").statuses = [{ context: "deploy", state: "FAILURE", at: 7 }];
    await poll();
    expect(allFailedChecks()).toMatchObject([{ name: "deploy", headCommit: "m2", nextPass: null }]);
    on("m2").statuses = [{ context: "deploy", state: "SUCCESS", at: 9 }];
    await poll();
    expect(allFailedChecks()).toMatchObject([{ name: "deploy", nextPass: { commit: "m2" } }]);
  });

  test("is the branch's only when an event of the branch started it, or another CI", async () => {
    await greenBase();
    const others = ["issue_comment", "issues", "release", "pull_request"];
    on("m1").runs!.push(...others.map((event) => fail(6, { name: event, workflow: event, event })));
    expect((await poll()).own).toEqual(["history"]);
    expect(allFailedChecks()).toEqual([]);
    const own = ["merge_group", "workflow_dispatch", "repository_dispatch", "workflow_run", "dynamic", null];
    on("m1").runs!.push(...own.map((event) => fail(11, { name: `own ${event}`, workflow: `own ${event}`, event })));
    await poll();
    expect(allFailedChecks().map(({ name }) => name).sort()).toEqual(own.map((event) => `own ${event}`).sort());
  });

  test("on a commit it had passed on is tied to no pull request", async () => {
    await greenBase();
    on("m1").runs!.push(fail(7));
    await poll();
    expect(held()).toEqual([{ on: "m1", next: null, last: "m1", prs: [], past: false }]);
  });

  test("after a direct push is recorded with no pull request", async () => {
    await greenBase();
    base.push({ oid: "pushed", runs: [fail(6)] });
    await poll();
    expect(held()).toEqual([{ on: "pushed", next: null, last: "m1", prs: [], past: false }]);
  });

  test("and never passed before is tied to the failing commit's own pull request alone", async () => {
    await greenBase();
    merge(2, [pass(5)]);
    merge(3, [fail(6, { name: "new" }), pass(6)]);
    await poll();
    expect(held()).toEqual([{ on: "m3", next: null, last: null, prs: [3], past: false }]);
  });

  test("is told apart from one of the same name in another workflow", async () => {
    merge(1, [pass(-60, { workflow: "A" }), pass(-60, { workflow: "B" })]);
    await poll();
    merge(2, [fail(6, { workflow: "A" }), pass(6, { workflow: "B" })]);
    await poll();
    merge(3, [pass(12, { workflow: "B" })]);
    await poll();
    expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
  });

  test("of a pull request's own branch, brought in by a merge commit, is not one of the base branch", async () => {
    await greenBase();
    base.push({ oid: "work", runs: [fail(5)], parent: "m1" });
    merged.push(2);
    base.push({ oid: "m2", pr: 2, runs: [pass(8)], parent: "m1" });
    const { own } = await poll();
    expect(allFailedChecks()).toEqual([]);
    expect(own).toEqual([]);
  });
});

describe("with a pull request open from the base branch into another", () => {
  test("a failure of a push or a schedule is the base branch's, and one that an event of the pull request started is the pull request's", async () => {
    merge(1, [pass(-60), pass(-50, NIGHTLY)]);
    release = 9;
    await poll();
    merge(2, [fail(6), fail(6, { name: "title", workflow: "Titles", event: "pull_request" })]);
    on("m2").statuses = [{ context: "deploy", state: "FAILURE", at: 6 }];
    await poll();
    on("m2").runs!.push(fail(11, NIGHTLY));
    await poll();
    expect(allFailedChecks().map(({ name, ranOn }) => [name, ranOn]).sort()).toEqual([["deploy", "base_branch"], ["nightly", "base_branch"], ["test", "base_branch"], ["title", "pull_request"]]);
  });

  test("a pass of a push does not end the failure of the same check that its event started", async () => {
    merge(1, [pass(-60)]);
    release = 9;
    await poll();
    merge(2, [fail(6, { event: "pull_request" })]);
    await poll();
    on("m2").runs!.push(pass(8));
    await poll();
    expect(allFailedChecks()).toMatchObject([{ ranOn: "pull_request", nextPass: null }]);
    on("m2").runs!.push(pass(13, { event: "pull_request" }));
    await poll();
    expect(allFailedChecks()).toMatchObject([{ ranOn: "pull_request", nextPass: { commit: "m2", at: minute(13) } }]);
  });
});

describe("a red commit with other checks still running", () => {
  /** Merges pull request 2, whose lint failed while its tests still run, then 3, which passes. */
  const redThenGreen = async (): Promise<void> => {
    merge(1, [pass(-60), pass(-60, { name: "lint" })]);
    await poll();
    merge(2, [fail(6, { name: "lint" })]);
    on("m2").running = true;
    await poll();
    expect(allFailedChecks()).toMatchObject([{ name: "lint", headCommit: "m2" }]);
    merge(3, [pass(11, { name: "lint" })]);
    await poll();
  };

  test("is read again once they ended, also after a newer commit landed, and costs nothing until then", async () => {
    await redThenGreen();
    expect((await poll()).own).toEqual(["history"]);
    Object.assign(on("m2"), { running: false }).runs!.push(fail(21));
    await poll();
    expect(allFailedChecks().map(({ name, headCommit }) => [name, headCommit]).sort()).toEqual([["lint", "m2"], ["test", "m2"]]);
    expect(held()).toEqual([
      { on: "m2", next: "m3", last: "m1", prs: [2], past: false },
      { on: "m2", next: null, last: "m1", prs: [2], past: false },
    ]);
    const events = eventCount();
    expect((await poll()).own).toEqual(["history"]);
    expect(eventCount()).toBe(events);
  });

  test("is asked for again when the read of its later failure fails", async () => {
    await redThenGreen();
    Object.assign(on("m2"), { running: false }).runs!.push(fail(16));
    instead = (request) => (Array.isArray(request.graphql?.variables.commits) ? down : null);
    await poll();
    expect(allFailedChecks()).toHaveLength(1);
    instead = () => null;
    await poll();
    expect(allFailedChecks()).toHaveLength(2);
  });
});

describe("a red stretch", () => {
  test("over several merges ties each failure to the pull requests merged since the last pass, and one pass ends them all", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    merge(3, [fail(11)]);
    await poll();
    merge(4, [fail(15)]);
    merge(5, [fail(16)]);
    await poll();
    const stretch = [{ on: "m2", prs: [2] }, { on: "m3", prs: [2, 3] }, { on: "m4", prs: [2, 3, 4] }, { on: "m5", prs: [2, 3, 4, 5] }];
    expect(held()).toEqual(stretch.map((each) => ({ ...each, next: null, last: "m1", past: false })));
    merge(6, [pass(21)]);
    await poll();
    expect(held().map(({ next }) => next)).toEqual(["m6", "m6", "m6", "m6"]);
    withStore((store) => expect(allFailedChecks().map(({ id }) => store.failedChecks.redStretchOf(id)!.isFirst)).toEqual([false, false, false, true]));
  });

  test("a rerun that passes on the same commit ends it there, also when the commit is no longer the newest", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    merge(3, [pass(7, { name: "other" })]);
    await poll();
    on("m2").runs!.push(pass(12));
    await poll();
    expect(held()).toEqual([{ on: "m2", next: "m2", last: "m1", prs: [2], past: false }]);
  });

  test("a later green commit where the check did not run ends nothing, and the next one where it ran does", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    merge(3, [pass(11, { name: "docs" })]);
    await poll();
    expect(held()).toMatchObject([{ on: "m2", next: null }]);
    merge(4, [pass(16)]);
    await poll();
    expect(held()).toMatchObject([{ on: "m2", next: "m4" }]);
  });

  test("a new failure after a pass starts from that pass", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    merge(3, [pass(7)]);
    merge(4, [fail(8)]);
    await poll();
    expect(held()).toEqual([
      { on: "m2", next: "m3", last: "m1", prs: [2], past: true },
      { on: "m4", next: null, last: "m3", prs: [4], past: false },
    ]);
  });
});

describe("the places of the branch's commits", () => {
  /** Each failure's commit with its place, and the places of its last and next pass, in the branch's order. */
  const places = () =>
    allFailedChecks()
      .map(({ headCommit, commitPlace, lastPassPlace, nextPassPlace }) => ({ commit: headCommit, last: lastPassPlace, place: commitPlace!, next: nextPassPlace }))
      .sort((a, b) => a.place - b.place);
  const kept = (): Record<string, number> => JSON.parse(row()!.resume!).places;
  const loseRow = (): void => withStore((store) => store.mirror.putSyncRow({ ...row()!, resume: null, fullPassAt: null }));

  test("grow by one with each newer commit and stay from poll to poll, and the passes around a failure have theirs", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    const [before] = places();
    expect(before).toMatchObject({ commit: "m2", last: before!.place - 1, next: null });
    merge(3);
    merge(4, [pass(11)]);
    await poll();
    await poll();
    expect(places()).toEqual([{ ...before!, next: before!.place + 2 }]);
  });

  test("keep growing when more commits landed at once than the history gives", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    for (let number = 3; number <= BASE_HISTORY_COMMITS + 10; number += 1) merge(number);
    merge(100, [fail(11)]);
    await poll();
    const [older, newer] = places();
    expect([older!.commit, newer!.commit]).toEqual(["m2", "m100"]);
    expect(newer!.place - older!.place).toBeGreaterThan(BASE_HISTORY_COMMITS);
  });

  test("come after those of the commits a rewritten branch dropped, and one that comes back has its own again", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    merge(3, [fail(6)]);
    await poll();
    const [second, third] = places();
    const dropped = base.splice(1);
    base.push({ oid: "new", runs: [fail(11)] });
    await poll();
    expect(places()).toEqual([second!, third!, { commit: "new", last: second!.last, place: third!.place + 1, next: null }]);
    base.splice(1, 1, ...dropped);
    on("m3").runs!.push(fail(16));
    await poll();
    expect(places().map(({ commit, place }) => [commit, place])).toEqual([["m2", second!.place], ["m3", third!.place], ["m3", third!.place], ["new", third!.place + 1]]);
  });

  test("are the same after the row is lost, also of commits between those the record names", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    merge(3);
    merge(4, [fail(7)]);
    await poll();
    const [before, held] = [kept(), places()];
    loseRow();
    merge(5, [fail(11)]);
    await poll();
    expect(kept()).toEqual({ ...before, m5: before.m4! + 1 });
    expect(places()).toEqual([...held, { commit: "m5", last: before.m1!, place: before.m4! + 1, next: null }]);
  });

  test("a lost row with a rewritten branch gives no commit a place the record holds for another", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    base.splice(1, 1, { oid: "mid", runs: [] }, { oid: "end", runs: [fail(11)] });
    await poll();
    loseRow();
    merge(7);
    await poll();
    const all: Record<string, number> = { ...kept(), m2: places().find(({ commit }) => commit === "m2")!.place };
    expect(new Set(Object.values(all)).size).toBe(5);
    expect(all.m1!).toBeLessThan(all.mid!);
    expect(all.mid!).toBeLessThan(all.end!);
  });

  test("a pass read late on an older commit moves the last pass of a later failure, and its pull requests with it", async () => {
    await greenBase();
    merge(2);
    merge(3);
    merge(4, [fail(6)]);
    await poll();
    expect(held()).toEqual([{ on: "m4", next: null, last: "m1", prs: [2, 3, 4], past: false }]);
    on("m2").runs!.push(pass(11));
    await poll();
    expect(held()).toEqual([{ on: "m4", next: null, last: "m2", prs: [3, 4], past: false }]);
  });
});

describe("the first read", () => {
  test("records what failed before it as past, and one still red on the newest commit as new", async () => {
    merge(1, [pass(-60)]);
    merge(2, [fail(-50)]);
    merge(3, [pass(-40)]);
    merge(4, [fail(-30)]);
    merge(5, [fail(-20)]);
    await poll();
    expect(held()).toEqual([
      { on: "m2", next: "m3", last: "m1", prs: [2], past: true },
      { on: "m4", next: null, last: "m3", prs: [4], past: true },
      { on: "m5", next: null, last: "m3", prs: [4, 5], past: false },
    ]);
    const events = eventCount();
    await poll();
    expect(eventCount()).toBe(events);
  });

  test("takes the newest red commits, and the next poll those left", async () => {
    const pairs = COMMIT_CHECKS_BATCH + 3;
    for (let at = 0; at < pairs; at += 1) base.push({ oid: `green${at}`, runs: [pass(at * 2 - 200)] }, { oid: `red${at}`, runs: [fail(at * 2 - 199)] });
    merged.push(1);
    const { own } = await poll();
    const newest = Array.from({ length: COMMIT_CHECKS_BATCH }, (_, at) => `red${at + 3}`);
    expect(held().map((each) => each.on)).toEqual(newest);
    expect(own[0]).toEqual([...newest].reverse());
    expect(own.flat()).toHaveLength(new Set(own.flat()).size);
    expect(own.length).toBeLessThanOrEqual(4);
    await poll();
    expect(held().map((each) => [each.on, each.last, each.past])).toEqual(Array.from({ length: pairs }, (_, at) => [`red${at}`, `green${at}`, at < pairs - 1]));
  });

  test("of another base branch starts anew", async () => {
    await greenBase();
    set("base_branch", "main");
    await poll();
    merge(2, [fail(6)]);
    await poll();
    expect(allFailedChecks()).toMatchObject([{ branch: "main", headCommit: "m2" }]);
    expect(held()).toMatchObject([{ past: false }]);
  });

  test("of the branch git names, when no setting does, sees that one change between two polls", async () => {
    const config = join(dir, ".tmb", "config.toml");
    writeFileSync(config, readFileSync(config, "utf8").replace(/^base_branch = .*$/m, ""));
    expect(settings().base_branch).toBeNull();
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev");
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/next");
    await poll();
    merge(3, [fail(16)]);
    await poll();
    expect(allFailedChecks().map(({ branch, headCommit }) => [branch, headCommit]).sort()).toEqual([["dev", "m2"], ["next", "m3"]]);
  });
});

describe("the requests a poll makes for the base branch alone", () => {
  test("are none while no commit has a check, with or without a batched ask", async () => {
    merge(1);
    const first = await poll();
    expect(first.batched).toHaveLength(1);
    expect(first.batched[0]!.graphql!.variables).toMatchObject({ owner: "trustmybot", repo: "tmb", ref: "refs/heads/dev" });
    expect(first.own).toEqual([]);
    const second = await poll();
    expect([second.batched, second.own]).toEqual([[], []]);
  });

  test("are none for a green base when the batched ask brings its history, and one when no batched ask is made", async () => {
    merge(1, [pass(-60)]);
    expect((await poll()).own).toEqual([]);
    const events = eventCount();
    expect(await poll()).toMatchObject({ batched: [], own: ["history"] });
    expect(eventCount()).toBe(events);
  });

  test("are two for a base that stays red, and one more only for what is new", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    // The batched ask brings the history; the red commit is read, then the one before it for the last pass.
    expect((await poll()).own).toEqual([["m2"], ["m1"]]);
    expect((await poll()).own).toEqual(["history", ["m2"]]);
    expect((await poll()).own).toEqual(["history", ["m2"]]);
    base.push({ oid: "running", running: true });
    expect((await poll()).own).toEqual(["history", ["running"]]);
    Object.assign(on("running"), { running: false, runs: [pass(24)] });
    expect((await poll()).own).toEqual(["history", ["running"]]);
    expect(held()).toMatchObject([{ on: "m2", next: "running" }]);
    expect((await poll()).own).toEqual(["history"]);
  });

  test("are the same after a lost row, for a base that stays green and one that stays red", async () => {
    const lose = (): void => withStore((store) => store.mirror.putSyncRow({ ...row()!, resume: null, fullPassAt: null }));
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    for (let index = 0; index < BASE_HISTORY_COMMITS; index += 1) base.push({ oid: `other${index}`, runs: [pass(11, { name: "other" })] });
    base.push({ oid: "red", runs: [fail(11)] });
    lose();
    for (let turn = 0; turn < 8; turn += 1) await poll();
    expect((await poll()).own).toEqual(["history", ["red"]]);
    base.push({ oid: "green", runs: [pass(clock + 1)] });
    await poll();
    expect(held().map(({ next }) => next)).toEqual(["green", "green"]);
    expect((await poll()).own).toEqual(["history"]);
  });

  test("are one a poll for a newest commit with more suites than the history gives, which may hide one", async () => {
    merge(1, Array.from({ length: 31 }, (_, at) => pass(-60, { workflow: `W${at}` })));
    await poll();
    expect((await poll()).own).toEqual(["history", ["m1"]]);
    on("m1").runs!.push(fail(11, { workflow: "W31" }));
    await poll();
    expect(allFailedChecks()).toMatchObject([{ workflow: "W31", headCommit: "m1" }]);
  });

  test("are fewer and fewer for an older commit with more suites than the history gives while one of them never ends, whose late failure is still read", async () => {
    merge(1, Array.from({ length: 31 }, (_, at) => pass(-60, { workflow: `W${at}` })));
    on("m1").running = true;
    await poll();
    merge(2, [pass(6)]);
    const readAt: number[] = [];
    for (let at = 0; at < 60; at += 1) if ((await poll()).own.flat().includes("m1")) readAt.push(at);
    expect(readAt.length).toBeGreaterThan(2);
    expect(readAt.length).toBeLessThanOrEqual(7);
    Object.assign(on("m1"), { running: false }).runs!.push(fail(clock + 1, { workflow: "W31" }));
    for (let at = 0; at < 70; at += 1) await poll();
    expect(allFailedChecks()).toMatchObject([{ workflow: "W31", headCommit: "m1" }]);
  });

  test("follow the switch of the pull requests", async () => {
    await greenBase();
    set("sync", { pull_requests: { enabled: false } });
    expect(await poll()).toEqual({ own: [], batched: [] });
  });
});

describe("a check that no longer runs", () => {
  const GONE: Run = { name: "gone" };
  const isGone = () => allFailedChecks().map(({ noPass }) => noPass);
  const land = (count: number, runs: () => Run[] = () => [pass(clock + 1)]): void => {
    for (let index = 0; index < count; index += 1) base.push({ oid: `g${base.length}`, runs: runs() });
  };
  /** Polls until nothing new is left to read, and gives how many commits each poll read. */
  const settle = async (polls = 6): Promise<number[]> => {
    const read: number[] = [];
    for (let turn = 0; turn < polls; turn += 1) read.push((await poll()).own.filter((each) => each !== "history").flat().length);
    return read;
  };
  beforeEach(async () => {
    merge(1, [pass(-60), pass(-60, GONE)]);
    await poll();
    merge(2, [pass(6), fail(6, GONE)]);
    await poll();
    expect(isGone()).toEqual([false]);
  });

  test("costs a read for each new commit until its failure left the commits read, and none after", async () => {
    land(BASE_HISTORY_COMMITS - 1);
    await settle();
    expect(isGone()).toEqual([false]);
    land(1);
    expect(await settle(1)).toEqual([1]);
    expect(isGone()).toEqual([true]);
    const events = eventCount();
    land(3);
    expect(await settle(2)).toEqual([0, 0]);
    expect(eventCount()).toBe(events);
  });

  test("stays open while a commit could not be read, and ends once it is", async () => {
    land(BASE_HISTORY_COMMITS);
    instead = (request) => (reads(request, "g30") ? down : null);
    await settle(8);
    expect(isGone()).toEqual([false]);
    instead = () => null;
    await settle(12);
    expect(isGone()).toEqual([true]);
  });

  test("stays open while checks of one of those commits still run, also once that commit is no longer the newest", async () => {
    land(BASE_HISTORY_COMMITS - 1);
    land(1);
    const slow = base.at(-1)!;
    slow.running = true;
    land(1);
    await settle(7);
    expect(isGone()).toEqual([false]);
    slow.running = false;
    await settle(1);
    expect(isGone()).toEqual([true]);
  });

  test("stays open while the branch holds commits from before the failure, as when its commit was dropped", async () => {
    base.pop();
    land(5);
    await settle(2);
    expect(isGone()).toEqual([false]);
    land(BASE_HISTORY_COMMITS - 5);
    await settle();
    expect(isGone()).toEqual([true]);
  });

  /** Merges a pull request of this many commits by a merge commit, which brings them into the history. */
  const mergeWith = (count: number): void => {
    const parent = base.at(-1)!.oid;
    for (let index = 0; index < count; index += 1) base.push({ oid: `work${base.length}`, runs: [fail(clock + 1, GONE)], ...(index === 0 ? { parent } : {}) });
    base.push({ oid: `g${base.length}`, runs: [pass(clock + 1)], parent });
  };

  test("stays open while merge commits leave fewer than 10 of the branch's own commits in the history, and ends with the tenth", async () => {
    mergeWith(BASE_HISTORY_COMMITS - 1);
    await settle(3);
    expect(isGone()).toEqual([false]);
    land(8);
    await settle(3);
    expect(isGone()).toEqual([false]);
    land(1);
    await settle(1);
    expect(isGone()).toEqual([true]);
  });

  test("ends after 10 merges of 4 commits each, not after 9", async () => {
    for (let count = 0; count < 9; count += 1) mergeWith(4);
    await settle();
    expect(isGone()).toEqual([false]);
    mergeWith(4);
    await settle(1);
    expect(isGone()).toEqual([true]);
  });

  test("is held open for a day at most by a check that never ends", async () => {
    land(BASE_HISTORY_COMMITS - 1);
    base.at(-1)!.running = true;
    await poll();
    land(1);
    await settle(7);
    clock += 23 * 60 - 5 * 8;
    await poll();
    expect(isGone()).toEqual([false]);
    clock += 60;
    await poll();
    expect(isGone()).toEqual([true]);
    const events = eventCount();
    land(2);
    expect(await settle(2)).toEqual([0, 0]);
    expect(eventCount()).toBe(events);
  });

  test("stays open while the history holds commits that an older build dealt with, whose row does not say what ran there", async () => {
    land(BASE_HISTORY_COMMITS - 1);
    await settle();
    withStore((store) => {
      const { branch, checked, places, results, running, unread, searches } = JSON.parse(row()!.resume!);
      store.mirror.putSyncRow({ ...row()!, resume: JSON.stringify({ branch, checked, places, results, running, unread, searches }) });
    });
    land(BASE_HISTORY_COMMITS - 1);
    await settle();
    expect(isGone()).toEqual([false]);
    land(1);
    await settle(1);
    expect(isGone()).toEqual([true]);
  });

  test("is not one that passed on a commit from before the row was lost, which ends nothing", async () => {
    land(BASE_HISTORY_COMMITS, () => [pass(clock + 1)]);
    base.at(-20)!.runs!.push(pass(clock + 1, GONE));
    withStore((store) => store.mirror.putSyncRow({ ...row()!, resume: null, fullPassAt: null }));
    await settle(8);
    expect(allFailedChecks()).toMatchObject([{ noPass: false, nextPass: null }]);
    land(1, () => [pass(clock + 1), pass(clock + 1, GONE)]);
    await poll();
    expect(allFailedChecks()).toMatchObject([{ noPass: false, nextPass: { commit: base.at(-1)!.oid } }]);
  });
});

describe("more passing commits in one poll than a request holds", () => {
  test.each([11, 25, 40])("%i end the failure at the first of them, with one request more, and those between cost no more", async (count) => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    for (let index = 0; index < count; index += 1) base.push({ oid: `g${index}`, runs: [pass(11)] });
    const { own } = await poll();
    expect(own.filter((each) => each !== "history")).toHaveLength(2);
    expect(held()).toMatchObject([{ on: "m2", next: "g0" }]);
    expect((await poll()).own).toEqual(["history"]);
  });

  test("end it only once the first of them that has the check is known, within the limit of requests", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    await poll();
    for (let index = 0; index < 40; index += 1) base.push({ oid: `g${index}`, runs: [pass(11, index < 15 ? { name: "other" } : {})] });
    instead = (request) => (((request.graphql?.variables.commits as string[] | undefined)?.length ?? 0) > 2 ? down : null);
    for (let turn = 0; turn < 6; turn += 1) {
      const { own } = await poll();
      expect(own.filter((each) => each !== "history").length).toBeLessThanOrEqual(BASE_REQUESTS_MAX);
      expect([null, "g15"]).toContain(held()[0]!.next);
    }
    expect(held()).toMatchObject([{ on: "m2", next: "g15" }]);
  });
});

describe("an answer that does not come", () => {
  test("for a commit costs nothing else, is kept on the row, and is asked again", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    instead = (request) => (reads(request) ? down : null);
    await poll();
    expect(allFailedChecks()).toEqual([]);
    expect(row()!.lastError).toStartWith("failed: the base branch's failed checks: the remote answered 502");
    withStore((store) => {
      expect(store.mirror.pullRequestAt(PR(2))).toMatchObject({ state: "merged", checks: "success" });
      for (const each of store.mirror.syncRows(REMOTE)) if (each.list !== BASE_FAILURES_ROW) expect(each.lastError).toBeNull();
    });
    instead = () => null;
    await poll();
    expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
    expect(row()).toMatchObject({ lastError: null, since: null, waitUntil: null });
  });

  test("for one commit, however often, holds back none of the others", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    const refusesTwo = (request: Request) => (reads(request, "m2") ? json({ data: { nodes: [] }, errors: [{ message: "Something went wrong" }] }) : null);
    instead = refusesTwo;
    await poll();
    base.push({ oid: "next", runs: [fail(12, { name: "lint" }), pass(12)] });
    const { own } = await poll();
    expect(own).toEqual(["history", ["next"], ["m2"]]);
    expect(held()).toEqual([{ on: "next", next: null, last: null, prs: [], past: false }]);
    instead = () => null;
    await poll();
    expect(held().map(({ on: commit }) => commit)).toEqual(["m2", "next"]);
  });

  test("for an old commit costs a new failure only its last pass, filled in with its pull requests once the commit is read", async () => {
    merge(1, [pass(-60)]);
    merge(2, [pass(-50, { name: "other" })]);
    merge(3, [pass(-40, { name: "other" })]);
    await poll();
    instead = (request) => (reads(request, "m1") ? down : null);
    merge(4, [fail(6)]);
    expect((await poll()).own).toEqual([["m4"], ["m3", "m2", "m1"], ["m3"], ["m2"], ["m1"]]);
    expect(held()).toEqual([{ on: "m4", next: null, last: null, prs: [4], past: false }]);
    merge(5, [fail(9)]);
    await poll();
    const unknown = [{ on: "m4", next: null, last: null, prs: [4], past: false }, { on: "m5", next: null, last: null, prs: [5], past: false }];
    expect(held()).toEqual(unknown);
    const asked: number[] = [];
    for (let at = 0; at < 100; at += 1) if ((await poll()).own.flat().includes("m1")) asked.push(at);
    // Each wait is as long as the commit has failed for.
    expect(asked.length).toBeLessThanOrEqual(7);
    expect(held()).toEqual(unknown);
    instead = () => null;
    for (let at = 0; at < 100; at += 1) await poll();
    expect(held()).toEqual([{ on: "m4", next: null, last: "m1", prs: [2, 3, 4], past: false }, { on: "m5", next: null, last: "m1", prs: [2, 3, 4, 5], past: false }]);
    withStore((store) => expect(allFailedChecks().map(({ id }) => store.failedChecks.redStretchOf(id)!.isFirst)).toEqual([false, true]));
  });

  test("for a newer commit leaves the failure open until that commit is read", async () => {
    merge(1, [pass(-60)]);
    await poll();
    merge(2, [fail(6)]);
    merge(3, [pass(7)]);
    instead = (request) => (reads(request, "m3") ? down : null);
    await poll();
    expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
    instead = () => null;
    await poll();
    expect(held()).toMatchObject([{ on: "m2", next: "m3" }]);
  });

  test("for a request of many commits is asked for in smaller parts, and the next polls start with those", async () => {
    for (let number = 1; number <= 12; number += 1) merge(number, [pass(number - 100, number === 1 ? {} : { name: "other" })]);
    await poll();
    const refused: number[] = [];
    instead = (request) => {
      const count = (request.graphql?.variables.commits as string[] | undefined)?.length ?? 0;
      if (count <= 3) return null;
      refused.push(count);
      return down;
    };
    merge(13, [fail(6)]);
    const { own } = await poll();
    expect(own.length).toBeLessThanOrEqual(BASE_REQUESTS_MAX);
    expect(refused).toEqual([COMMIT_CHECKS_BATCH, COMMIT_CHECKS_BATCH / 2]);
    expect(held()).toEqual([{ on: "m13", next: null, last: "m1", prs: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], past: false }]);
    merge(14, [fail(11, { name: "new" }), pass(11)]);
    await poll();
    expect(held().map((each) => each.on)).toEqual(["m13", "m14"]);
    expect(refused).toHaveLength(2);
  });

  test("while the remote asks for a wait, nothing is asked, and what was new is read after it", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    const wait = minute(18);
    instead = (request) => (reads(request) ? { sent: true, status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse(wait) / 1000) }, body: "{}" } : null);
    await poll();
    expect(Date.parse(row()!.waitUntil!)).toBeGreaterThanOrEqual(Date.parse(wait));
    instead = () => null;
    expect((await poll()).own).toEqual([]);
    await poll();
    expect(allFailedChecks()).toMatchObject([{ headCommit: "m2" }]);
  });

  test("when the remote rejects the batched ask with the history, the pull requests are read without it, and the next poll asks for it apart", async () => {
    await greenBase();
    merge(2, [fail(6)]);
    instead = (request) => (request.graphql?.variables.ids !== undefined && request.graphql.variables.ref !== undefined ? down : null);
    const { batched, own } = await poll();
    expect(batched).toHaveLength(2);
    expect(own).toEqual([]);
    withStore((store) => expect(store.mirror.pullRequestAt(PR(2))).toMatchObject({ state: "merged", checks: "success" }));
    merge(3, [pass(8, { name: "other" })]);
    const next = await poll();
    expect(next.batched).toHaveLength(1);
    expect(next.own[0]).toBe("history");
    expect(held()).toMatchObject([{ on: "m2", last: "m1" }]);
  });

  test("a server that cannot name a commit's pull request leaves that out alone, for good, and the merge commit still names it", async () => {
    const lacks = { errors: [{ message: "Field 'associatedPullRequests' doesn't exist on type 'Commit'", extensions: { code: "undefinedField", typeName: "Commit", fieldName: "associatedPullRequests" } }] };
    instead = (request) => (request.graphql?.query.includes("associatedPullRequests") === true ? json(lacks) : null);
    namesMergeCommit = true;
    merge(1, [pass(-60)]);
    expect((await poll()).batched).toHaveLength(2);
    withStore((store) => expect(store.mirror.syncRows(REMOTE).find((each) => each.list === CHECK_FIELDS_ROW)?.resume).toBe('["commitPullRequests"]'));
    merge(2, [fail(6)]);
    expect((await poll()).batched).toHaveLength(1);
    expect(held()).toEqual([{ on: "m2", next: null, last: "m1", prs: [2], past: false }]);
  });

  test("a server that cannot name what started a workflow run leaves that out alone, and every suite counts", async () => {
    const lacks = { errors: [{ message: "Field 'event' doesn't exist on type 'WorkflowRun'", extensions: { code: "undefinedField", typeName: "WorkflowRun", fieldName: "event" } }] };
    instead = (request) => (/\bevent\b/.test(request.graphql?.query ?? "") ? json(lacks) : null);
    merge(1, [pass(-60), pass(-50, NIGHTLY)]);
    expect((await poll()).batched).toHaveLength(2);
    on("m1").runs!.push(fail(6, NIGHTLY));
    expect((await poll()).own).toEqual(["history", ["m1"]]);
    expect(allFailedChecks()).toMatchObject([{ name: "nightly", headCommit: "m1" }]);
  });

  test("a server that cannot give the history leaves the base branch out, and the rest is read", async () => {
    const lacks = { errors: [{ message: "Field 'history' doesn't exist on type 'Commit'", extensions: { code: "undefinedField", typeName: "Commit", fieldName: "history" } }] };
    instead = (request) => (request.graphql?.query.includes("history(") === true ? json(lacks) : null);
    merge(1, [fail(-60)]);
    expect(await poll()).toMatchObject({ own: [] });
    withStore((store) => expect(store.mirror.pullRequestAt(PR(1))).toMatchObject({ checks: "success" }));
    merge(2, [fail(6)]);
    const { batched, own } = await poll();
    expect([batched.length, own]).toEqual([1, []]);
    expect(allFailedChecks()).toEqual([]);
    // Nothing else reads a push's runs there, so a release's pull request takes them.
    release = 9;
    await poll();
    merge(3, [fail(16)]);
    await poll();
    expect(allFailedChecks().filter(({ headCommit }) => headCommit === "m3")).toMatchObject([{ name: "test", ranOn: "pull_request", commitPlace: null }]);
  });
});
