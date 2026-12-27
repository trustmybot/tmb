// The failed checks of pull requests (trustmybot/tmb#864), through a poll and a listener's
// fold: every failed attempt on every commit is a row, and an ask that fails loses nothing and is made
// again. The answers are small ones in GitHub's GraphQL shape. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor, FailedCheck } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type FetchGit, foldPullRequest, keepRemoteLists, keptRemoteLists, REMOTE_LISTS_ROW, type Request, syncBriefly, syncProject } from "../../../src/syncer/index.ts";
import { CHECK_FIELDS_ROW, FAILED_CHECKS_ASKS_MAX, FAILED_CHECKS_ROW, FAILED_CHECKS_AGAIN_COMMITS_MAX, OPEN_FAILED_CHECKS_ROW, passesAround, PAST_FAILED_CHECKS_ROW, readFailedChecks, readPasses } from "../../../src/syncer/failed-checks.ts";
import { annotationsAnswer, asksAnnotations, dir, eventCount, failedChecksAnswer, graphqlStandIn, nothingChanged, openedStore, pullRequestNode, recorded, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";
import { passedChecksOf } from "../../lib/record-rows.ts";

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
const pull = (number: number, head = "aaa1111", updatedAt = "2026-12-21T00:00:00Z", state: "open" | "closed" | "merged" = "open") => ({
  html_url: PR(number),
  node_id: `P${number}`,
  number,
  title: "Work",
  body: "",
  state: state === "open" ? "open" : "closed",
  merged_at: state === "merged" ? updatedAt : null,
  draft: false,
  user: { login: "octocat" },
  head: { sha: head, ref: `feat/${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
  labels: [],
  assignees: [],
  created_at: "2026-12-20T00:00:00Z",
  updated_at: updatedAt,
});
const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };

const namesOf = (request: Request): string[] => Object.entries(request.graphql?.variables ?? {}).flatMap(([key, value]) => (key.startsWith("name") ? [String(value)] : []));
/** The answer to an ask for passes: each commit, oldest first, with when each check passed on it. */
const passesAnswer = (request: Request, commits: [string, Record<string, string[]>?][]): Answer =>
  failedChecksAnswer(
    commits.map(([oid, passed = {}]) => ({
      ...commit(oid),
      checkSuites: page([{ id: `S_${oid}`, ...Object.fromEntries(namesOf(request).map((name, index) => [`passed${index}`, page((passed[name] ?? []).map((completedAt) => run({ id: `${oid}-${completedAt}`, name, conclusion: "SUCCESS", completedAt })))])) }]),
    })),
  );

/**
 * The remote with these pull requests; `failedChecks` answers the ask for one's failed checks, `passes` the one for the
 * passes of a failed check's name, none unless given, and the batched ask is answered beside them. No failed check
 * names what failed inside it, and an ask for that counts in neither list (sync-failures.test.ts).
 */
function remote(pulls: ReturnType<typeof pull>[], failedChecks: (request: Request) => Answer, checks: string | null = null, passes: (request: Request) => Answer = () => failedChecksAnswer([])) {
  const details = graphqlStandIn(Object.fromEntries(pulls.map((each) => [each.node_id, pullRequestNode({ checks })])));
  const answers = recordedAsk([
    ["graphql", (request) => asksAnnotations(request) ? annotationsAnswer() : (typeof request.graphql?.variables.id === "string" ? (namesOf(request).length > 0 ? passes(request) : failedChecks(request)) : details(request))],
    ...pulls.map((each): [string, Answer] => [`/pulls/${each.number}`, json(each)]),
    ["/pulls?", json(pulls)],
    ["repos/", json([])],
  ]);
  const about = (passed: boolean) => answers.asked.filter((request) => !asksAnnotations(request)).flatMap((request) => (typeof request.graphql?.variables.id === "string" && namesOf(request).length > 0 === passed ? [String(request.graphql.variables.id)] : []));
  return { ask: answers.ask, asked: answers.asked, askedFor: () => about(false), askedForPasses: () => about(true) };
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
const allChecks = () => withStore((store) => store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks);
/** Whether each was recorded as a past failure, one the planner is not told of. */
const past = (checks: FailedCheck[]) => withStore((store) => checks.map((check) => store.history(check.id)[0]!.data.past === true));
/** Whether a pull request's row is tied to local work. */
const linked = (number: number) =>
  withStore((store) => {
    const row = store.mirror.pullRequestAt(PR(number))!;
    return row.feature_id !== null || row.task_id !== null;
  });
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

  test("a failure on a pull request tmb did not open is kept as not tied to local work, and one that passed and did not change is not asked about again", async () => {
    opened(2);
    const first = remote([pull(2), pull(3)], (request) => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: `CR-${request.graphql!.variables.id}` }])])]), "SUCCESS");
    await poll(first.ask);
    expect(first.askedFor().sort()).toEqual(["P2", "P3"]);
    expect(rows(3)).toHaveLength(1);
    expect([linked(2), linked(3)]).toEqual([true, false]);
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

describe("a poll records the passed checks of linked pull requests", () => {
  const CI = { app: { name: "GitHub Actions" }, workflowRun: { runAttempt: 2, workflow: { name: "CI" } } };
  /** One commit whose test failed and then passed, beside a neutral and a skipped run, an outside app's pass, a canceled run and two statuses. */
  const answer = () =>
    failedChecksAnswer([
      commit(
        "aaa1111",
        [
          { ...suite("S1", [{ id: "CR1" }, { ...run({ id: "CR2", conclusion: "SUCCESS", completedAt: "2026-12-21T11:00:00Z" }), startedAt: "2026-12-21T10:50:00Z" } as Run, { id: "CR3", name: "docs", conclusion: "SKIPPED" }, { id: "CR4", name: "size", conclusion: "NEUTRAL" }, { id: "CR5", name: "old", conclusion: "CANCELLED" }]), ...CI },
          { ...suite("S2", [{ id: "CR6", name: "scan", conclusion: "SUCCESS" }]), app: { name: "Scanner" }, workflowRun: null },
        ],
        [
          { id: "SC1", context: "deploy", state: "SUCCESS", createdAt: "2026-12-21T12:00:00Z", targetUrl: null },
          { id: "SC2", context: "tmb/review", state: "SUCCESS", createdAt: "2026-12-21T12:00:00Z", targetUrl: null },
        ],
      ),
    ]);
  const passes = () => withStore((store) => passedChecksOf(store, "aaa1111"));

  test("a failure and the pass after it on one commit are a row each, read in one request, and the same answer again writes nothing", async () => {
    opened(2);
    const first = remote([pull(2)], answer, "SUCCESS");
    expect(await poll(first.ask)).toMatchObject({ ok: true });
    expect(first.askedFor()).toEqual(["P2"]);
    expect(rows()).toMatchObject([{ remoteId: "CR1", name: "test", workflow: "CI", conclusion: "failure" }]);
    expect(rows()).toHaveLength(1);
    expect(passes().filter((check) => check.name === "test")).toMatchObject([
      { remoteId: "CR2", workflow: "CI", conclusion: "success", suiteAttempt: 2, startedAt: "2026-12-21T10:50:00Z", endedAt: "2026-12-21T11:00:00Z", url: "https://ci.example/CR2" },
    ]);
    expect(passes().filter((check) => check.name !== "test").map((check) => [check.remoteId, check.workflow, check.conclusion, check.suiteAttempt])).toEqual([
      ["CR3", "CI", "skipped", 2],
      ["CR4", "CI", "neutral", 2],
      ["CR6", "Scanner", "success", null],
      ["SC1", null, "success", null],
    ]);
    const before = eventCount();
    await foldNow(remote([pull(2)], answer, "SUCCESS").ask);
    expect(eventCount()).toBe(before);
    const held = [rows(), passes()];
    withStore((store) => store.rebuildProjections());
    expect([rows(), passes()]).toEqual(held);
  });

  test("a pull request with no link to local work keeps its failure and no pass", async () => {
    await poll(remote([pull(2)], answer, "SUCCESS").ask);
    expect(linked(2)).toBe(false);
    expect(rows().map((check) => check.remoteId)).toEqual(["CR1"]);
    expect(passes()).toEqual([]);
  });

  test("the read asks for finished runs of every name with their start and workflow, and a further page keeps its suite's workflow", async () => {
    opened(2);
    const { ask, asked } = remote([pull(2)], (request) =>
      request.graphql!.variables.id === "S1"
        ? json({ data: { node: { checkRuns: page([run({ id: "CR2", conclusion: "SUCCESS" })]) } } })
        : failedChecksAnswer([commit("aaa1111", [{ ...suite("S1", [{ id: "CR1", conclusion: "SUCCESS", name: "lint" }], "runs"), ...CI }])]),
    );
    await poll(ask);
    expect(passes().map((check) => [check.remoteId, check.workflow, check.suiteAttempt])).toEqual([["CR1", "CI", 2], ["CR2", "CI", 2]]);
    const queries = asked.flatMap((request) => (typeof request.graphql?.variables.id === "string" ? [request.graphql.query] : []));
    expect(queries).toHaveLength(2);
    for (const query of queries) expect(query).toContain("conclusions: [FAILURE, TIMED_OUT, STARTUP_FAILURE, ACTION_REQUIRED, SUCCESS, NEUTRAL, SKIPPED]");
    for (const query of queries) expect(query).toContain("startedAt");
    expect(queries[0]).toContain("app { name } workflowRun { runAttempt workflow { name } }");
  });
});

describe("a server that lacks a field of a check", () => {
  /** Hand-made, not saved from a server: the refusal in the form GitHub's GraphQL gives for an unknown field. */
  const handMadeRefusal = (lacked: readonly string[], extensions = true): Answer =>
    json({
      errors: lacked.map((one) => {
        const [typeName, fieldName] = one.split(".");
        return { path: ["query", "node", fieldName], locations: [{ line: 7, column: 7 }], message: `Field '${fieldName}' doesn't exist on type '${typeName}'`, ...(extensions ? { extensions: { code: "undefinedField", typeName, fieldName } } : {}) };
      }),
    });
  /** How a query asks for each field. */
  const ASKS: Record<string, RegExp> = { "CheckRun.startedAt": /startedAt/, "WorkflowRun.runAttempt": /runAttempt/, "WorkflowRun.workflow": /workflow \{/, "Workflow.name": /workflow \{ name/, "CheckSuite.workflowRun": /workflowRun/ };
  /** The remote without `lacking`: it refuses a query that asks for one, and gives of a check only what a query asks for. */
  function server(lacking: readonly string[], extensions = true) {
    const queries: string[] = [];
    const stand = remote([pull(2)], (request) => {
      const { query } = request.graphql!;
      queries.push(query);
      const refused = lacking.filter((one) => ASKS[one]!.test(query));
      if (refused.length > 0) return handMadeRefusal(refused, extensions);
      const has = (one: string): boolean => ASKS[one]!.test(query);
      const start = has("CheckRun.startedAt") ? { startedAt: "2026-12-21T10:50:00Z" } : {};
      const workflowRun = has("CheckSuite.workflowRun") ? { workflowRun: { ...(has("WorkflowRun.runAttempt") ? { runAttempt: 2 } : {}), ...(has("WorkflowRun.workflow") ? { workflow: { name: "CI" } } : {}) } } : {};
      return failedChecksAnswer([
        commit("aaa1111", [
          { id: "S1", app: { name: "GitHub Actions" }, ...workflowRun, checkRuns: page([run({ id: "CR1" }), { ...run({ id: "CR2", conclusion: "SUCCESS", completedAt: "2026-12-21T11:00:00Z" }), ...start }]) },
          { id: "S2", app: { name: "Scanner" }, workflowRun: null, checkRuns: page([run({ id: "CR3", name: "scan" })]) },
        ]),
      ]);
    }, "FAILURE");
    return { ...stand, queries };
  }
  const whole = { workflow: "CI", suiteAttempt: 2, startedAt: "2026-12-21T10:50:00Z" };

  for (const [name, lacking, empty, extensions] of [
    ["the start of a check run", ["CheckRun.startedAt"], { startedAt: null }, true],
    ["the attempt number, by the error's message alone", ["WorkflowRun.runAttempt"], { suiteAttempt: null }, false],
    ["the workflow", ["WorkflowRun.workflow"], { workflow: null }, true],
    ["the workflow's name", ["Workflow.name"], { workflow: null }, true],
    ["the workflow and the attempt number", ["WorkflowRun.workflow", "WorkflowRun.runAttempt"], { workflow: null, suiteAttempt: null }, true],
    ["the workflow run, so the app stands for the workflow", ["CheckSuite.workflowRun"], { workflow: "GitHub Actions", suiteAttempt: null }, true],
  ] as const) {
    test(`${name}: the failed checks are read, only what depends on it is empty, and the next poll does not ask for it`, async () => {
      opened(2);
      const first = server(lacking, extensions);
      expect(await poll(first.ask)).toMatchObject({ ok: true });
      expect(first.queries).toHaveLength(2);
      const expected = { ...whole, ...empty };
      expect(rows()).toMatchObject([{ remoteId: "CR1", conclusion: "failure", workflow: expected.workflow, endedAt: "2026-12-21T10:00:00Z" }, { remoteId: "CR3", workflow: "Scanner" }]);
      expect(withStore((store) => passedChecksOf(store, "aaa1111"))).toMatchObject([{ remoteId: "CR2", conclusion: "success", ...expected }]);
      expect(syncRow()).toMatchObject({ resume: null, lastError: null });

      const next = server(lacking, extensions);
      await poll(next.ask, new Date("2026-12-22T00:05:00Z"));
      expect(next.queries).toEqual([first.queries.at(-1)!]);
    });
  }

  test("fields refused one after another are each left out, and all are remembered for this remote alone", async () => {
    opened(2);
    // Like a server that names only the first field it lacks.
    const lacking = ["CheckRun.startedAt", "WorkflowRun.runAttempt"];
    const queries: string[] = [];
    const { ask } = remote([pull(2)], (request) => {
      queries.push(request.graphql!.query);
      const refused = lacking.find((one) => ASKS[one]!.test(request.graphql!.query));
      return refused === undefined ? failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])])]) : handMadeRefusal([refused]);
    });
    await poll(ask);
    expect(queries).toHaveLength(3);
    expect(rows()).toHaveLength(1);
    const kept = withStore((store) => store.mirror.syncRows().filter((row) => row.list === CHECK_FIELDS_ROW));
    expect(kept).toMatchObject([{ remote: REMOTE, resume: '["startedAt","runAttempt"]', lastError: null, waitUntil: null }]);
  });

  test("a server that refuses the query without the field too is not asked a third time, and the pull request waits", async () => {
    opened(2);
    const { ask, askedFor } = remote([pull(2)], () => handMadeRefusal(["CheckRun.startedAt"]));
    expect(await poll(ask)).toMatchObject({ ok: true });
    expect(askedFor()).toHaveLength(2);
    expect(stillToAsk()).toEqual(["P2"]);
  });

  test("a server that has every field is asked once, with all of them, and nothing is kept", async () => {
    opened(2);
    const { ask, queries } = server([]);
    await poll(ask);
    expect(queries).toHaveLength(1);
    expect(withStore((store) => passedChecksOf(store, "aaa1111"))).toMatchObject([whole]);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).some((row) => row.list === CHECK_FIELDS_ROW))).toBe(false);
  });
});

/** The fold a listener runs on an event of pull request 2. */
async function foldNow(ask: ReturnType<typeof remote>["ask"]) {
  expect(await foldPullRequest(openedStore(), ".", REPO, ask, 2, { now: () => NOW })).toMatchObject({ ok: true });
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

  test("a wait the remote asks for holds back this ask and no poll, until it ends", async () => {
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
  /** Pull requests the record held before the first ask for failed checks, each opened on a day, by tmb unless `byTmb` is false. */
  const held = (days: Record<number, string>, byTmb = true) => {
    withStore((store) => {
      const repo_id = store.mirror.repoId(PLANNER, ".");
      for (const [number, day] of Object.entries(days)) {
        const at = `${day}T00:00:00Z`;
        store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "pull_request", { url: PR(Number(number)), repo_id, state: "merged", remote: REMOTE, remote_id: `P${number}`, remote_created_at: at, remote_updated_at: at });
      }
    });
    if (!byTmb) return;
    const numbers = Object.keys(days).map(Number);
    opened(...numbers);
    withStore((store) => {
      for (const number of numbers) store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", store.mirror.pullRequestAt(PR(number))!.id, { state: "merged" });
    });
  };
  const pastRow = () => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === PAST_FAILED_CHECKS_ROW));
  const empty = () => failedChecksAnswer([]);

  test("the pull requests tmb opened, of any age, are read once, newest first, after what the poll needs and within its limit, each recorded as past", async () => {
    // 12 opened 10 to 21 December, one over a year before them, and one tmb did not open.
    held({ ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [index + 10, `2026-12-${index + 10}`])), 5: "2025-09-24" });
    held({ 4: "2026-12-15" }, false);
    const failing = (request: Request) => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: `CR-${request.graphql!.variables.id}` }])])]);
    const first = remote([pull(2)], failing);
    await poll(first.ask);
    expect(first.askedFor()).toEqual(["P2", "P21", "P20", "P19", "P18", "P17", "P16", "P15", "P14", "P13"]);
    const second = remote([pull(2)], failing);
    await poll(second.ask);
    expect(second.askedFor()).toEqual(["P12", "P11", "P10", "P5"]);
    expect(rows(5)).toHaveLength(1);
    expect(rows(4)).toEqual([]);
    // Pull request 2 is not tmb's, so its failure is told of no more than those are.
    expect(new Set(past(allChecks().filter((check) => check.remoteId !== "CR-P2")))).toEqual(new Set([true]));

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

  test("a listener's fold asks about none of the past", async () => {
    held({ 10: "2026-12-10" });
    const fold = remote([pull(2)], empty);
    await foldNow(fold.ask);
    expect(fold.askedFor()).toEqual(["P2"]);
    expect(pastRow()).toBeUndefined();
  });
});

const at = (time: string) => `2026-12-22T${time}Z`;
const failing = (...runs: Run[]) => () => failedChecksAnswer([commit("aaa1111", [suite("S1", runs)])]);
/** What the record holds of how each failed check ended: its pull request's state, the commit of a later pass, and whether the last read found none. */
const endings = () => withStore((store) => allChecks().map((check) => ({ state: store.mirror.rowOf("pull_request", check.pullRequestId!)!.state, passedOn: check.nextPass?.commit ?? null, noPass: check.noPass })));
const STILL_OPEN = { state: "open", passedOn: null, noPass: false };
const LAST_READ_TO_COME = { state: "merged", passedOn: null, noPass: false };
const MERGED_RED = { state: "merged", passedOn: null, noPass: true };
const CLOSED_RED = { state: "closed", passedOn: null, noPass: true };
const passedOn = (commit: string) => ({ state: "open", passedOn: commit, noPass: false });
/** Puts the first poll behind, so failures that end after NOW are new ones. */
const firstPoll = () => poll(remote([], () => failedChecksAnswer([])).ask);

describe("the passes around a failure", () => {
  const failure = (fields: Partial<FailedCheck> = {}) => ({ name: "test", headCommit: "bbb", endedAt: at("10:00:00"), createdAt: at("12:00:00"), ...fields });
  const pass = (commit: string, time: string, name = "test") => ({ name, commit, at: at(time) });
  const COMMITS = ["aaa", "aab", "bbb", "ccc"];

  test("the first later one is on a later commit, whenever it ended, or on the same commit after it; one of an earlier commit that ended late is not later", () => {
    expect(passesAround(failure(), [pass("aaa", "11:00:00"), pass("ccc", "09:00:00"), pass("ccc", "13:00:00")], COMMITS)).toEqual({ nextPass: { commit: "ccc", at: at("09:00:00") }, lastPass: { commit: "aaa", at: at("11:00:00") } });
    expect(passesAround(failure(), [pass("bbb", "10:30:00"), pass("bbb", "09:30:00")], COMMITS)).toEqual({ nextPass: { commit: "bbb", at: at("10:30:00") }, lastPass: { commit: "bbb", at: at("09:30:00") } });
  });

  test("the last one before is the furthest commit's, not the latest in time; another check's pass is none", () => {
    expect(passesAround(failure(), [pass("aaa", "09:00:00"), pass("aab", "08:00:00"), pass("ccc", "11:00:00", "lint")], COMMITS)).toEqual({ nextPass: null, lastPass: { commit: "aab", at: at("08:00:00") } });
  });

  test("a failing commit pushed away is placed by time, by when it was recorded when the remote names no end", () => {
    const passes = [pass("aaa", "09:00:00"), pass("ccc", "11:00:00")];
    expect(passesAround(failure({ headCommit: "gone" }), passes, COMMITS)).toEqual({ nextPass: { commit: "ccc", at: at("11:00:00") }, lastPass: { commit: "aaa", at: at("09:00:00") } });
    expect(passesAround(failure({ headCommit: "gone", endedAt: null }), passes, COMMITS).nextPass).toBeNull();
  });
});

describe("how a failure ended", () => {
  test("a later pass is kept with its commit and time, asked by the failed name alone for successes, and is not asked for again", async () => {
    opened(2);
    const first = remote([pull(2)], failing({ id: "CR1" }), "FAILURE", (request) => passesAnswer(request, [["0001111", { test: [at("00:00:00")] }], ["aaa1111"], ["bbb2222", { test: [at("02:00:00")] }]]));
    await poll(first.ask);
    expect(rows()[0]).toMatchObject({ nextPass: { commit: "bbb2222", at: at("02:00:00") }, lastPass: { commit: "0001111", at: at("00:00:00") }, noPass: false });
    expect(endings()).toEqual([passedOn("bbb2222")]);
    const asked = first.asked.filter((request) => namesOf(request).length > 0);
    expect(asked.map(namesOf)).toEqual([["test"]]);
    expect(asked[0]!.graphql!.query).toContain("filterBy: {checkName: $name0, checkType: ALL, conclusions: [SUCCESS]}");

    // Still red for another reason, so it is read again, and only its failures are.
    const second = remote([pull(2)], failing({ id: "CR1" }), "FAILURE");
    await poll(second.ask);
    expect([second.askedFor(), second.askedForPasses()]).toEqual([["P2"], []]);
    expect(endings()).toEqual([passedOn("bbb2222")]);
  });

  test("a pass on the same commit is a rerun, also of a commit status", async () => {
    opened(2);
    const status = { id: "SC1", context: "deploy", state: "ERROR", createdAt: at("00:00:00"), targetUrl: null };
    await poll(
      remote([pull(2)], () => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])], [status])]), "FAILURE", (request) =>
        failedChecksAnswer([{ ...commit("aaa1111", [], [{ ...status, state: "SUCCESS", createdAt: at("03:00:00") }]), checkSuites: page([{ id: "S1", passed0: page([run({ id: "OK", conclusion: "SUCCESS", completedAt: at("02:00:00") })]) }]) }]),
      ).ask,
    );
    expect(endings()).toEqual([passedOn("aaa1111"), passedOn("aaa1111")]);
  });

  test("with no later pass it is open, then merged red once the pull request merged and was read a last time", async () => {
    opened(2);
    await poll(remote([pull(2)], failing({ id: "CR1" }), "FAILURE").ask);
    expect(endings()).toEqual([STILL_OPEN]);
    const merged = pull(2, "aaa1111", at("05:00:00"), "merged");
    // The last read fails: how it ended is not known until the next one.
    await poll(remote([merged], failing({ id: "CR1" }), "FAILURE", () => down).ask);
    expect(endings()).toEqual([LAST_READ_TO_COME]);
    expect(stillToAsk()).toEqual(["P2"]);
    const last = remote([merged], failing({ id: "CR1" }), "FAILURE", (request) => passesAnswer(request, [["aaa1111"]]));
    await poll(last.ask);
    expect(last.askedForPasses()).toEqual(["P2"]);
    expect(endings()).toEqual([MERGED_RED]);

    // Changed again, as by a comment: its failures are read, and how the ended one ended is not asked.
    const later = remote([pull(2, "aaa1111", at("06:00:00"), "merged")], failing({ id: "CR1" }), "FAILURE");
    await poll(later.ask);
    expect([later.askedFor(), later.askedForPasses()]).toEqual([["P2"], []]);
  });

  test("a pull request opened again has open failures again, until it ends", async () => {
    opened(2);
    const none = (request: Request) => passesAnswer(request, [["aaa1111"]]);
    await poll(remote([pull(2, "aaa1111", at("01:00:00"), "closed")], failing({ id: "CR1" }), "FAILURE", none).ask);
    expect(endings()).toEqual([CLOSED_RED]);
    await poll(remote([pull(2, "aaa1111", at("02:00:00"))], failing({ id: "CR1" }), "FAILURE", none).ask);
    expect(endings()).toEqual([STILL_OPEN]);
    expect(rows()[0]!.noPass).toBe(false);
  });

  test("more names than one query holds, and a name's runs past a page, are read to their end", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    const asked: string[][] = [];
    const { ask } = remote([], () => down, null, (request) => {
      asked.push(namesOf(request));
      if (request.graphql!.variables.after === "more") return json({ data: { node: { passed0: page([run({ id: "OK2", name: "b", conclusion: "SUCCESS", completedAt: at("02:00:00") })]) } } });
      const answered = namesOf(request).map((name, index) => [`passed${index}`, page([run({ id: name, name, conclusion: "SUCCESS", completedAt: at("01:00:00") })], name === "b" ? "more" : null)]);
      return failedChecksAnswer([{ ...commit("aaa1111"), checkSuites: page([{ id: "S1", ...Object.fromEntries(answered) }]) }]);
    });
    const read = await readPasses({ repo: REPO, ask, id: "P2" }, names);
    expect(read).toMatchObject({ failure: null, commits: ["aaa1111"] });
    expect(asked).toEqual([["a", "b", "c", "d", "e"], ["b"], ["f"]]);
    expect(read.found.map((each) => each.name)).toEqual(["a", "b", "c", "d", "e", "b", "f"]);
  });
});

describe("an open pull request that nothing changed", () => {
  /** The lists answer "not modified"; the asks after them are answered as by `answering`. */
  const unchanged = (answering: ReturnType<typeof remote>) => {
    const lists = quiet();
    return poll((request) => (request.path === "graphql" ? answering.ask(request) : lists.ask(request)));
  };

  test("another account's, whose check fails with no word of it: the failure and the result come in, it ends as closed at one last read, and is never asked about again", async () => {
    await firstPoll();
    const open = { ...pull(888, "5cdbc67e3816936d2c05ca96b6f06f7892b64740"), user: { login: "ZaxShen" } };
    const pending = remote([open], () => failedChecksAnswer([]), "PENDING");
    await poll(pending.ask);
    const excerpt = (): Answer => ({ sent: true, status: 200, headers: {}, body: recorded("pull-888-failed-checks") });
    const none = (request: Request) => passesAnswer(request, [["6b6134784c942cfc377e291fee47e8b31a6a4721"], ["5cdbc67e3816936d2c05ca96b6f06f7892b64740"]]);

    const finished = remote([open], excerpt, "FAILURE", none);
    await unchanged(finished);
    expect(withStore((store) => store.mirror.pullRequestAt(PR(888)))).toMatchObject({ checks: "failure", state: "open" });
    expect(rows(888)).toMatchObject([{ name: "test", headCommit: open.head.sha, conclusion: "failure", endedAt: "2026-12-22T19:53:09Z" }]);
    expect([linked(888), endings()]).toEqual([false, [STILL_OPEN]]);

    const closing = remote([{ ...open, state: "closed", updated_at: "2026-12-22T21:00:00Z" }], excerpt, "FAILURE", none);
    await poll(closing.ask);
    expect([closing.askedFor(), closing.askedForPasses()]).toEqual([["P888"], ["P888"]]);
    expect([linked(888), endings()]).toEqual([false, [CLOSED_RED]]);

    const before = eventCount();
    const after = remote([open], excerpt, "FAILURE", none);
    await unchanged(after);
    expect(after.asked).toEqual([]);
    expect(eventCount()).toBe(before);
  });

  test("one tmb opened and then abandoned stays tied to it, ends as closed and is asked no more", async () => {
    opened(2);
    const none = (request: Request) => passesAnswer(request, [["aaa1111"]]);
    await poll(remote([pull(2)], failing({ id: "CR1", completedAt: "2099-01-01T00:00:00Z" }), "FAILURE", none).ask);
    withStore((store) => store.updateFeature(PLANNER, store.listFeatures().find((each) => each.name === "feat/2")!.id, { state: "abandoned" }));
    await poll(remote([pull(2, "aaa1111", at("05:00:00"), "closed")], failing({ id: "CR1" }), "FAILURE", none).ask);
    expect([linked(2), endings()]).toEqual([true, [CLOSED_RED]]);
    const after = remote([], () => down);
    await unchanged(after);
    expect(after.asked).toEqual([]);
  });

  test("a second failing check is recorded once, as a new one, though the overall result stays failure", async () => {
    opened(2);
    await firstPoll();
    const one = { id: "CR1", name: "lint", completedAt: at("01:00:00") };
    await poll(remote([pull(2)], failing(one), "FAILURE").ask);
    await unchanged(remote([pull(2)], failing(one, { id: "CR2", name: "CodeQL", completedAt: at("02:00:00") }), "FAILURE"));
    const second = rows().find((each) => each.name === "CodeQL")!;
    expect(second).toMatchObject({ headCommit: "aaa1111", conclusion: "failure", url: "https://ci.example/CR2" });
    expect(past([second])).toEqual([false]);
    await unchanged(remote([pull(2)], failing(one, { id: "CR2", name: "CodeQL" }), "FAILURE"));
    expect(rows()).toHaveLength(2);
  });

  test("a failure that ended before the first poll is recorded as a past one", async () => {
    opened(2);
    await poll(remote([pull(2)], failing({ id: "CR1" }), "PENDING").ask);
    expect(past(rows())).toEqual([true]);
  });

  test("one whose checks passed is not asked, nor are the failures of one with no check on its head", async () => {
    await poll(remote([pull(2)], () => failedChecksAnswer([]), "SUCCESS").ask);
    const passed = remote([pull(2)], () => failedChecksAnswer([]));
    await unchanged(passed);
    expect(passed.asked).toEqual([]);
    await poll(remote([pull(3)], () => failedChecksAnswer([])).ask);
    const none = remote([pull(3)], () => failedChecksAnswer([]));
    await unchanged(none);
    expect(none.asked.map((request) => request.graphql!.variables.ids)).toEqual([["P3"]]);
  });

  test("many take turns within the limit of a poll, and one that passed while it waited is still read", async () => {
    const numbers = Array.from({ length: 23 }, (_, index) => index + 2);
    const pulls = numbers.map((number) => pull(number));
    const nothing = () => failedChecksAnswer([]);
    for (let time = 0; time < 3; time++) await poll(remote(pulls, nothing, "PENDING").ask);
    const asked: string[][] = [];
    for (const checks of ["PENDING", "SUCCESS", "SUCCESS"]) {
      const turn = remote(pulls, nothing, checks);
      await unchanged(turn);
      asked.push(turn.askedFor());
    }
    for (const turn of asked) expect(turn.length).toBeLessThanOrEqual(FAILED_CHECKS_ASKS_MAX);
    expect(new Set(asked.flat()).size).toBe(23);
  });

  test("large ones end the turn early: what they cost a poll is bounded by their commits, and each asks for no more than it holds", async () => {
    const large = () => failedChecksAnswer(Array.from({ length: FAILED_CHECKS_AGAIN_COMMITS_MAX / 2 }, (_, index) => commit(`c${index}`)));
    await poll(remote([2, 3, 4].map((number) => pull(number)), large, "PENDING").ask);
    const [first, second] = [remote([2, 3, 4].map((number) => pull(number)), large, "PENDING"), remote([2, 3, 4].map((number) => pull(number)), large, "PENDING")];
    await unchanged(first);
    expect(first.askedFor()).toEqual(["P2", "P3"]);
    await unchanged(second);
    expect(second.askedFor()[0]).toBe("P4");
  });

  test("the changed ones leave places for it and for the past, and a changed one the remote always refuses holds neither back", async () => {
    await poll(remote([pull(3)], () => failedChecksAnswer([]), "PENDING").ask);
    const changed = Array.from({ length: 12 }, (_, index) => pull(index + 10));
    const busy = remote([...changed, pull(3)], () => failedChecksAnswer([]), "PENDING");
    await poll(busy.ask);
    expect(busy.askedFor()).toHaveLength(FAILED_CHECKS_ASKS_MAX);
    expect(busy.askedFor()).toContain("P3");

    const refusing = () => remote([pull(2, "aaa1111", at("01:00:00"), "merged"), pull(3)], (request) => (request.graphql!.variables.id === "P2" ? down : failedChecksAnswer([])), "PENDING");
    withStore((store) => store.mirror.putSyncRow({ ...store.mirror.syncRows(REMOTE).find((row) => row.list === FAILED_CHECKS_ROW)!, resume: null }));
    await poll(refusing().ask);
    const next = refusing();
    await unchanged(next);
    expect(next.askedFor().at(-1)).toBe("P2");
    expect(next.askedFor()).toContain("P3");
  });

  test("a wait the remote asked for on its row holds back every ask for failed checks until it ends", async () => {
    await poll(remote([pull(2)], () => failedChecksAnswer([]), "PENDING").ask);
    await unchanged(remote([pull(2)], () => json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] }), "PENDING"));
    expect(withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === OPEN_FAILED_CHECKS_ROW))).toMatchObject({ waitUntil: "2026-12-22T00:01:00.000Z", resume: '["P2"]' });
    const early = remote([pull(2)], () => failedChecksAnswer([]), "PENDING");
    await unchanged(early);
    expect(early.askedFor()).toEqual([]);
  });
});

describe("a wait the remote asks for holds back both the failed checks and the read of the remote's lists", () => {
  const limited = json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] });
  const none = json({ data: { repository: { labels: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, issueTypes: { nodes: [] }, issueFields: { nodes: [] }, milestones: { totalCount: 0 } } } });
  const DURING = new Date("2026-12-22T00:00:30Z");
  const AFTER = new Date("2026-12-22T00:05:00Z");
  const waitOf = (list: string) => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === list)?.waitUntil);

  /** Polls a remote whose lists are due, with one open pull request; returns how often each of the two was asked. */
  async function asks(now: Date, answers: { failedChecks?: Answer; lists?: Answer } = {}): Promise<{ failedChecks: number; lists: number }> {
    const other = remote([pull(2)], () => answers.failedChecks ?? failedChecksAnswer([]), "PENDING");
    let lists = 0;
    const outcome = await poll(async (request) => {
      if (request.graphql?.query.includes("labels(") !== true) return other.ask(request);
      lists += 1;
      return answers.lists ?? none;
    }, now);
    expect(outcome).toMatchObject({ ok: true });
    return { failedChecks: other.askedFor().length, lists };
  }
  const listsReadAt = (at: string) => withStore((store) => keepRemoteLists(store, REMOTE, { labels: [], types: [], fields: [], openMilestone: false }, new Date(at)));

  test("asked for by the failed checks, it stops the lists in the same poll and the next, until it ends", async () => {
    listsReadAt("2026-12-21T00:00:00Z");
    expect(await asks(NOW, { failedChecks: limited })).toEqual({ failedChecks: 1, lists: 0 });
    expect(await asks(DURING)).toEqual({ failedChecks: 0, lists: 0 });
    expect(await asks(AFTER)).toEqual({ failedChecks: 1, lists: 1 });
  });

  test("asked for by the lists, it stops the failed checks of the next poll until it ends, and the kept lists stay", async () => {
    listsReadAt("2026-12-21T00:00:00Z");
    expect(await asks(NOW, { lists: limited })).toEqual({ failedChecks: 1, lists: 1 });
    expect(waitOf(REMOTE_LISTS_ROW)).toBe("2026-12-22T00:01:00.000Z");
    expect(withStore((store) => keptRemoteLists(store, REMOTE))).toMatchObject({ readAt: NOW.toISOString(), lists: { labels: [] } });
    expect(await asks(DURING)).toEqual({ failedChecks: 0, lists: 0 });
    // The lists were asked for less than an hour ago, so only the failed checks are due.
    expect(await asks(AFTER)).toEqual({ failedChecks: 1, lists: 0 });
    expect(await asks(new Date("2026-12-22T01:05:00Z"))).toEqual({ failedChecks: 1, lists: 1 });
    expect(waitOf(REMOTE_LISTS_ROW)).toBeNull();
  });
});

test("a first sync asks about the open pull requests and those tmb opened, not about others' that had ended, also those a later page brings; one that changes later is asked about", async () => {
  opened(4);
  const first = remote([pull(2), pull(3, "aaa1111", undefined, "merged"), pull(4, "aaa1111", undefined, "merged")], () => failedChecksAnswer([]), "SUCCESS");
  await poll(first.ask);
  expect(first.askedFor().sort()).toEqual(["P2", "P4"]);
  expect(stillToAsk()).toEqual([]);
  const page2 = remote([pull(5, "aaa1111", undefined, "closed"), pull(3, "aaa1111", at("01:00:00"), "merged")], () => failedChecksAnswer([]), "SUCCESS");
  await poll(page2.ask);
  expect(page2.askedFor()).toEqual(["P3"]);
});

describe("a run given up after its fold leaves the changed pull requests to a later poll", () => {
  const never = <T>() => new Promise<T>(() => {});
  const failing = () => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: "CR1" }])])]);
  const noPass = (request: Request) => passesAnswer(request, [["aaa1111"]]);
  const merged = (number = 2) => pull(number, "aaa1111", at("05:00:00"), "merged");
  const fetched = async () => ({ ok: true, stdout: "", stderr: "", status: 0 });
  /** The same remote, whose batched ask for this pull request never answers. */
  const hangingFor = (id: string, ask: Ask): Ask => (request) => (request.path === "graphql" && typeof request.graphql?.variables.id !== "string" && JSON.stringify(request.graphql?.variables).includes(id) ? never<Answer>() : ask(request));
  const giveUp = async (ask: Ask, fetchGit: FetchGit) => {
    const brief = await syncBriefly(dir, 300, { askFor: () => ask, force: true, now: () => NOW, by: "hook", fetchGit });
    expect(brief.ended()).toBe(false);
    expect(brief.giveUp()).toBe(true);
  };
  /** The next poll finds the pull requests unchanged, and still asks for the ended one. */
  const nextPollEndsIt = async (...pulls: ReturnType<typeof pull>[]) => {
    const next = remote(pulls, (request) => (request.graphql!.variables.id === "P2" ? failing() : failedChecksAnswer([])), "FAILURE", noPass);
    await poll(next.ask);
    expect(next.askedFor()).toContain("P2");
    expect(rows()).toMatchObject([{ remoteId: "CR1" }]);
    expect(endings()).toEqual([MERGED_RED]);
    expect(stillToAsk()).toEqual([]);
  };

  test("given up during the fetch after a merge", async () => {
    opened(2);
    set("base_branch", "dev");
    await poll(remote([pull(2)], () => failedChecksAnswer([]), "PENDING").ask);
    let fetching = false;
    await giveUp(remote([merged()], failing, "FAILURE").ask, () => ((fetching = true), never()));
    expect(fetching).toBe(true);
    expect(stillToAsk()).toEqual(["P2"]);
    await nextPollEndsIt(merged());
  });

  test("a failure recorded before the merge gets its ending, though the poll that saw the merge was given up", async () => {
    opened(2);
    set("base_branch", "dev");
    await poll(remote([pull(2)], failing, "FAILURE").ask);
    expect(endings()).toEqual([STILL_OPEN]);
    await giveUp(remote([merged()], failing, "FAILURE").ask, () => never());
    expect(endings()).toEqual([LAST_READ_TO_COME]);
    await nextPollEndsIt(merged());
  });

  test("given up during the second batched ask", async () => {
    opened(2);
    await poll(remote([pull(2)], () => failedChecksAnswer([]), "PENDING").ask);
    // The merged one is asked for before the fold; the new one after it.
    await giveUp(hangingFor("P3", remote([merged(), pull(3)], failing, "FAILURE").ask), fetched);
    expect(stillToAsk().sort()).toEqual(["P2", "P3"]);
    await nextPollEndsIt(merged(), pull(3));
  });

  test("a listener's fold given up during its batched ask", async () => {
    opened(9);
    await poll(quiet().ask);
    void foldNow(hangingFor("P2", remote([merged()], failing, "FAILURE").ask));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(withStore((store) => store.mirror.pullRequestAt(PR(2))?.state)).toBe("merged");
    expect(stillToAsk()).toEqual(["P2"]);
    await nextPollEndsIt(merged());
  });

  test("a first sync given up queues no other account's ended pull request", async () => {
    opened(4);
    const pulls = [pull(2), pull(3, "aaa1111", undefined, "merged"), pull(4, "aaa1111", undefined, "merged")];
    await giveUp(hangingFor("P2", remote(pulls, failing, "FAILURE").ask), fetched);
    expect(stillToAsk().sort()).toEqual(["P2", "P4"]);
  });
});

test("an ask for the passes that gets no answer ends the asking of that poll, and the next asks again", async () => {
  opened(2, 3);
  const failing = (request: Request) => failedChecksAnswer([commit("aaa1111", [suite("S1", [{ id: `CR-${request.graphql!.variables.id}` }])])]);
  const first = remote([pull(2), pull(3)], failing, "FAILURE", () => down);
  await poll(first.ask);
  expect([first.askedFor(), first.askedForPasses()]).toEqual([["P2"], ["P2"]]);
  expect(stillToAsk()).toEqual(["P3", "P2"]);
  const next = remote([pull(2), pull(3)], failing, "FAILURE", (request) => passesAnswer(request, [["aaa1111"]]));
  await poll(next.ask);
  expect(next.askedForPasses().sort()).toEqual(["P2", "P3"]);
  expect(stillToAsk()).toEqual([]);
});
