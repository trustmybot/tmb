// The failed checks of pull requests (trustmybot/tmb#864), through a poll and a listener's
// fold: every failed attempt on every commit is a row, and an ask that fails loses nothing and is made
// again. The answers are small ones in GitHub's GraphQL shape. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, openProjectStore, takeOutsideChanges } from "../../../src/engine/index.ts";
import { type Answer, foldPullRequest, type Request, syncProject } from "../../../src/syncer/index.ts";
import { FAILED_CHECKS_ASKS_MAX, FAILED_CHECKS_ROW, PAST_FAILED_CHECKS_ROW, readFailedChecks } from "../../../src/syncer/failed-checks.ts";
import { dir, eventCount, failedChecksAnswer, graphqlStandIn, nothingChanged, pullRequestNode, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const PR = (number: number) => `https://github.com/trustmybot/tmb/pull/${number}`;
const NOW = new Date("2026-12-22T00:00:00Z");

type Run = { id: string; name?: string; conclusion?: string; completedAt?: string | null; detailsUrl?: string | null };
const run = (fields: Run) => ({ name: "test", conclusion: "FAILURE", completedAt: "2026-12-21T10:00:00Z", detailsUrl: `https://ci.example/${fields.id}`, ...fields });
const page = (nodes: unknown[], endCursor: string | null = null) => ({ pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes });
const suite = (id: string, runs: Run[], endCursor: string | null = null) => ({ id, checkRuns: page(runs.map(run), endCursor) });
const commit = (oid: string, suites: unknown[] = [], contexts: Record<string, unknown>[] | null = null, endCursor: string | null = null) => ({
  id: `C_${oid}`,
  oid,
  status: contexts === null ? null : { contexts },
  checkSuites: page(suites, endCursor),
});

/** A pull request as GitHub's REST API gives it. */
const pull = (number: number, head = "aaa1111", updatedAt = "2026-12-21T00:00:00Z") => ({
  html_url: PR(number),
  node_id: `P${number}`,
  number,
  title: "Work",
  body: "",
  state: "open",
  merged_at: null,
  draft: false,
  user: { login: "octocat" },
  head: { sha: head, ref: `feat/${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
  labels: [],
  assignees: [],
  created_at: "2026-12-20T00:00:00Z",
  updated_at: updatedAt,
});
const json = (body: unknown): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(body) });
const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };

/** The remote with these pull requests; `failedChecks` answers the ask for one's failed checks, and the batched ask is answered beside it. */
function remote(pulls: ReturnType<typeof pull>[], failedChecks: (request: Request) => Answer, checks: string | null = null) {
  const details = graphqlStandIn(Object.fromEntries(pulls.map((each) => [each.node_id, pullRequestNode({ checks })])));
  const recorded = recordedAsk([
    ["graphql", (request) => (typeof request.graphql?.variables.id === "string" ? failedChecks(request) : details(request))],
    ...pulls.map((each): [string, Answer] => [`/pulls/${each.number}`, json(each)]),
    ["/pulls?", json(pulls)],
    ["repos/", json([])],
  ]);
  return { ask: recorded.ask, askedFor: () => recorded.asked.flatMap((request) => (typeof request.graphql?.variables.id === "string" ? [String(request.graphql.variables.id)] : [])) };
}

/** Feature branches feat/N whose pull requests tmb opened. */
const opened = (...numbers: number[]) =>
  withStore((store) => {
    for (const number of numbers) {
      const id = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "abc1234" });
      store.updateFeature(PLANNER, id, { prUrl: PR(number), state: "pr_open" });
    }
  });
const poll = async (ask: ReturnType<typeof remote>["ask"], now = NOW) => (await syncProject(dir, { askFor: () => ask, force: true, now: () => now }))[0];
const quiet = () => recordedAsk(nothingChanged());
const rows = (number = 2) => withStore((store) => store.listFailedChecks(store.mirror.pullRequestAt(PR(number))!.id));
const syncRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === FAILED_CHECKS_ROW));
const stillToAsk = () => JSON.parse(syncRow()?.resume ?? "[]");

describe("a poll records the failed checks", () => {
  test("every failed attempt on every commit is a row with its name, commit, conclusion, end and link, and the same answer again writes nothing", async () => {
    opened(2);
    // Two attempts on an older commit, a push after them, and what does not count beside them.
    const answer = failedChecksAnswer([
      commit("aaa1111", [suite("S1", [{ id: "CR1" }, { id: "CR2", conclusion: "TIMED_OUT", detailsUrl: null }])]),
      commit("bbb2222", [suite("S2", [{ id: "CR3", name: "CodeQL", conclusion: "CANCELLED" }, { id: "CR4", name: "skip", conclusion: "SKIPPED" }]), suite("S3", [])], [
        { id: "SC1", context: "deploy", state: "ERROR", createdAt: "2026-12-21T11:00:00Z", targetUrl: "javascript:alert(1)" },
        { id: "SC2", context: "tmb/review", state: "FAILURE", createdAt: "2026-12-21T11:00:00Z", targetUrl: null },
        { id: "SC3", context: "docs", state: "SUCCESS", createdAt: "2026-12-21T11:00:00Z", targetUrl: null },
      ]),
    ]);
    const first = remote([pull(2, "bbb2222")], () => answer, "SUCCESS");
    expect(await poll(first.ask)).toMatchObject({ ok: true });
    expect(first.askedFor()).toEqual(["P2"]);
    expect(rows()).toMatchObject([
      { remoteId: "CR1", name: "test", headCommit: "aaa1111", conclusion: "failure", endedAt: "2026-12-21T10:00:00Z", url: "https://ci.example/CR1" },
      { remoteId: "CR2", name: "test", headCommit: "aaa1111", conclusion: "timed_out", url: null },
      // Only a web address is kept as a link.
      { remoteId: "SC1", name: "deploy", headCommit: "bbb2222", conclusion: "error", endedAt: "2026-12-21T11:00:00Z", url: null },
    ]);
    expect(syncRow()).toMatchObject({ resume: null, lastError: null, waitUntil: null });

    const before = eventCount();
    const fold = remote([pull(2, "bbb2222")], () => answer, "SUCCESS");
    await foldNow(fold.ask);
    expect(fold.askedFor()).toEqual(["P2"]);
    expect(eventCount()).toBe(before);
  });

  test("a failure on a pull request tmb did not open is kept as not tied to local work, and one that did not change is not asked about again", async () => {
    opened(2);
    const first = remote([pull(2), pull(3)], (request) => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: `CR-${request.graphql!.variables.id}` }])])]));
    await poll(first.ask);
    expect(first.askedFor().sort()).toEqual(["P2", "P3"]);
    expect(rows(3)).toHaveLength(1);
    const work = withStore((store) => store.pageFailedCheckWork({ limit: 10, offset: 0 }));
    expect(Object.fromEntries(work.checks.map((each) => [each.pullRequestUrl, each.linked]))).toEqual({ [PR(2)]: true, [PR(3)]: false });
    const second = quiet();
    await poll(second.ask);
    expect(second.asked.some((request) => request.path === "graphql")).toBe(false);
  });

  test("a list that goes on is read to its end: commits, a commit's suites and a suite's runs", async () => {
    const asked: Record<string, unknown>[] = [];
    const { ask } = remote([], (request) => {
      const { id, before, after } = request.graphql!.variables;
      asked.push({ id, at: before ?? after ?? null });
      if (id === "C_aaa1111") return json({ data: { node: { checkSuites: page([suite("S2", [{ id: "CR2" }])]) } } });
      if (id === "S1") return json({ data: { node: { checkRuns: page([run({ id: "CR3" })]) } } });
      if (before === "older") return failedChecksAnswer([commit("0001111", [suite("S0", [{ id: "CR0" }])])]);
      return json({ data: { node: { commits: { pageInfo: { hasPreviousPage: true, startCursor: "older" }, nodes: [{ commit: commit("aaa1111", [suite("S1", [{ id: "CR1" }], "runs")], null, "suites") }] } } } });
    });
    const read = await readFailedChecks({ repo: REPO, ask, id: "P2" });
    expect(read.failure).toBeNull();
    expect(read.found.map((each) => [each.remoteId, each.headCommit])).toEqual([["CR1", "aaa1111"], ["CR0", "0001111"], ["CR2", "aaa1111"], ["CR3", "aaa1111"]]);
    expect(asked).toEqual([{ id: "P2", at: null }, { id: "P2", at: "older" }, { id: "C_aaa1111", at: "suites" }, { id: "S1", at: "runs" }]);
  });

  test("a list that never moves on ends as a failure, not an endless read", async () => {
    const { ask, askedFor } = remote([], () => json({ data: { node: { commits: { pageInfo: { hasPreviousPage: true, startCursor: "same" }, nodes: [] } } } }));
    expect((await readFailedChecks({ repo: REPO, ask, id: "P2" })).failure).toMatchObject({ cannot: "failed" });
    expect(askedFor()).toHaveLength(2);
  });
});

/** The fold a listener runs on an event of pull request 2. */
async function foldNow(ask: ReturnType<typeof remote>["ask"]) {
  const store = openProjectStore(dir, { create: false });
  if (!store.ok) throw store.error;
  try {
    expect(await foldPullRequest(store.store, ".", REPO, ask, 2, { now: () => NOW })).toMatchObject({ ok: true });
  } finally {
    store.store.close();
  }
}

describe("an ask for the failed checks that fails", () => {
  test("refused: the poll and the details stand, and the next poll asks again though nothing changed", async () => {
    opened(2);
    expect(await poll(remote([pull(2)], () => down, "FAILURE").ask)).toMatchObject({ ok: true });
    expect(withStore((store) => store.mirror.pullRequestAt(PR(2)))).toMatchObject({ remote_id: "P2", checks: "failure" });
    expect(stillToAsk()).toEqual(["P2"]);
    expect(syncRow()!.lastError).toContain("failed: the failed checks: the remote answered 502");
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE).filter((each) => each.list !== FAILED_CHECKS_ROW)) expect(row.lastError).toBeNull();
    });

    const again = remote([pull(2)], () => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])])]));
    expect(await poll(again.ask)).toMatchObject({ ok: true });
    expect(again.askedFor()).toEqual(["P2"]);
    expect(rows()).toHaveLength(1);
    expect(syncRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("partial, HTTP 200 with errors: what was read is kept, no earlier row is lost, and it is asked again", async () => {
    opened(2);
    await poll(remote([pull(2)], () => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])])])).ask);
    const partial = failedChecksAnswer([{ ...commit("aaa1111"), checkSuites: null }, commit("bbb2222", [suite("S2", [{ id: "CR2" }])])], { errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }] });
    expect(await poll(remote([pull(2, "bbb2222", "2026-12-21T01:00:00Z")], () => partial).ask)).toMatchObject({ ok: true });
    expect(rows().map((each) => each.remoteId)).toEqual(["CR1", "CR2"]);
    expect(stillToAsk()).toEqual(["P2"]);
    expect(syncRow()!.lastError).toContain("Resource not accessible");
  });

  test("a wait the remote asks for holds back only this ask, until it ends", async () => {
    opened(2);
    const limited = json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] });
    expect(await poll(remote([pull(2)], () => limited).ask)).toMatchObject({ ok: true });
    expect(syncRow()!.waitUntil).toBe("2026-12-22T00:01:00.000Z");
    const early = remote([pull(2)], () => failedChecksAnswer([]));
    expect(await poll(early.ask, new Date("2026-12-22T00:00:30Z"))).toMatchObject({ ok: true });
    expect(early.askedFor()).toEqual([]);
    expect(stillToAsk()).toEqual(["P2"]);
    const late = remote([pull(2)], () => failedChecksAnswer([]));
    await poll(late.ask, new Date("2026-12-22T00:05:00Z"));
    expect(late.askedFor()).toEqual(["P2"]);
    expect(stillToAsk()).toEqual([]);
  });

  test("a server that does not know a field costs one request a poll, and every poll still succeeds", async () => {
    opened(2, 3);
    const unknown = json({ errors: [{ message: "Field 'checkSuites' doesn't exist on type 'Commit'", extensions: { code: "undefinedField" } }] });
    for (let time = 0; time < 2; time++) {
      const asks = remote([pull(2), pull(3)], () => unknown);
      expect(await poll(asks.ask)).toMatchObject({ ok: true });
      expect(asks.askedFor()).toHaveLength(1);
    }
    expect(stillToAsk().sort()).toEqual(["P2", "P3"]);
  });

  test("a pull request the remote refuses goes behind the others, so it does not hold them back", async () => {
    opened(2, 3);
    const answer = (request: Request) => (request.graphql!.variables.id === "P2" ? down : failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR3" }])])]));
    await poll(remote([pull(2), pull(3)], answer).ask);
    expect(stillToAsk()).toEqual(["P3", "P2"]);
    await poll(remote([pull(2), pull(3)], answer).ask);
    expect(rows(3)).toHaveLength(1);
    expect(stillToAsk()).toEqual(["P2"]);
  });

  test("one the remote no longer has is not asked again", async () => {
    opened(2);
    await poll(remote([pull(2)], () => json({ data: { node: null }, errors: [{ type: "NOT_FOUND", message: "gone" }] })).ask);
    expect(syncRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("the pull requests are kept as still to ask before the ask, and a poll asks about a few", async () => {
    const numbers = Array.from({ length: FAILED_CHECKS_ASKS_MAX + 1 }, (_, index) => index + 2);
    opened(...numbers);
    let seen: string[] = [];
    const first = remote(numbers.map((number) => pull(number)), () => {
      if (seen.length === 0) seen = stillToAsk();
      return failedChecksAnswer([]);
    });
    await poll(first.ask);
    expect(seen).toHaveLength(numbers.length);
    expect(first.askedFor()).toHaveLength(FAILED_CHECKS_ASKS_MAX);
    expect(stillToAsk()).toHaveLength(1);
  });

  test("a listener's fold asks about its own pull request and leaves what a poll missed", async () => {
    opened(2, 3);
    await poll(remote([pull(3)], () => down).ask);
    const fold = remote([pull(2)], () => failedChecksAnswer([]));
    await foldNow(fold.ask);
    expect(fold.askedFor()).toEqual(["P2"]);
    expect(stillToAsk()).toEqual(["P3"]);
  });
});

describe("the past", () => {
  /** Pull requests the record held before the first ask for failed checks, each opened on a day; none is linked. */
  const held = (days: Record<number, string>) =>
    withStore((store) => {
      const repo_id = store.mirror.repoId(PLANNER, ".");
      for (const [number, day] of Object.entries(days)) {
        const at = `${day}T00:00:00Z`;
        store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "pull_request", { url: PR(Number(number)), repo_id, state: "merged", remote: REMOTE, remote_id: `P${number}`, remote_created_at: at, remote_updated_at: at });
      }
    });
  const pastRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === PAST_FAILED_CHECKS_ROW));
  const empty = () => failedChecksAnswer([]);

  test("pull requests of the last 90 days are read once, newest first, after what the poll needs and within its limit, and none is told as new", async () => {
    // 12 opened 10 to 21 December, and one on each side of the 90 days that end on 22 December.
    held({ ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [index + 10, `2026-12-${index + 10}`])), 5: "2026-09-24", 4: "2026-09-22" });
    withStore((store) => takeOutsideChanges(store));
    const failing = (request: Request) => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: `CR-${request.graphql!.variables.id}` }])])]);
    const first = remote([pull(2)], failing);
    await poll(first.ask);
    expect(first.askedFor()).toEqual(["P2", "P21", "P20", "P19", "P18", "P17", "P16", "P15", "P14", "P13"]);
    const second = remote([pull(2)], failing);
    await poll(second.ask);
    expect(second.askedFor()).toEqual(["P12", "P11", "P10", "P5"]);
    expect(rows(5)).toHaveLength(1);
    expect(rows(4)).toEqual([]);
    expect(withStore((store) => takeOutsideChanges(store))).toBe("");

    const before = eventCount();
    const third = remote([pull(2)], failing);
    await poll(third.ask);
    expect(third.askedFor()).toEqual([]);
    expect(eventCount()).toBe(before);
    expect(pastRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("a wait on the past holds back the whole ask until it ends, and loses nothing", async () => {
    held({ 10: "2026-12-10", 11: "2026-12-11" });
    await poll(remote([], () => json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] })).ask);
    expect(pastRow()!.waitUntil).toBe("2026-12-22T00:01:00.000Z");
    const early = remote([pull(2)], empty);
    await poll(early.ask, new Date("2026-12-22T00:00:30Z"));
    expect(early.askedFor()).toEqual([]);
    const late = remote([pull(2)], empty);
    await poll(late.ask, new Date("2026-12-22T00:05:00Z"));
    expect(late.askedFor()).toEqual(["P2", "P10", "P11"]);
    expect(pastRow()).toMatchObject({ resume: null, waitUntil: null });
  });

  test("a pull request that ended over 90 days ago and is new to the record is not asked about; an old one still open is", async () => {
    const old = { created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" };
    const first = remote([{ ...pull(2), ...old, state: "closed" }, { ...pull(3), ...old }], empty);
    await poll(first.ask);
    expect(first.askedFor()).toEqual(["P3"]);
  });

  test("a listener's fold asks about none of the past", async () => {
    held({ 10: "2026-12-10" });
    const fold = remote([pull(2)], empty);
    await foldNow(fold.ask);
    expect(fold.askedFor()).toEqual(["P2"]);
    expect(pastRow()).toBeUndefined();
  });
});

test("the planner's line names the failed check the same fold recorded, by its record id", async () => {
  opened(2);
  withStore((store) => takeOutsideChanges(store));
  await foldNow(remote([pull(2)], () => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])])]), "FAILURE").ask);
  const [failed] = rows();
  expect(withStore((store) => takeOutsideChanges(store))).toContain(`checks failed: "failure" (failed check ${failed!.id} "test": "failure", "https://ci.example/CR1"), read by tmb's syncer at`);
});
