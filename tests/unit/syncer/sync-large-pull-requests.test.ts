// The checks of a pull request too large for one request: read in parts over several polls, with the endings that one read of
// everything gives. The stand-in answers in GitHub's GraphQL shape and refuses what it is told to. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Request, syncProject } from "../../../src/syncer/index.ts";
import { FAILED_CHECKS_ROW, passesAround, PULL_REQUEST_REQUESTS_MAX } from "../../../src/syncer/failed-checks.ts";
import type { NamedPass } from "../../../src/syncer/github.ts";
import { partsOf, PlaceInRead, PULL_REQUEST_PARTS_ROW } from "../../../src/syncer/pull-request-parts.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";
import { annotationsAnswer, asksAnnotations, dir, graphqlStandIn, pollGivenUp, pullRequestNode, recordedAsk, REMOTE, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const START = Date.parse("2026-12-22T00:00:00Z");
const minutes = (count: number): Date => new Date(START + count * 60_000);
const PR = (number: number) => `https://github.com/trustmybot/tmb/pull/${number}`;

/** One finished run of a check. */
type Run = { id: string; name: string; isPass: boolean; at: string };
/** `isRunning`: a check of it has not ended. */
type Commit = { oid: string; runs: Run[]; isRunning?: boolean };
/** Whole ids as git has them, which differ from the start on. */
const oidOf = (index: number, branch = "a"): string => Bun.hash(`${branch}${index}`).toString(16).padStart(16, "0").repeat(3).slice(0, 40);
const timeOf = (index: number, second = 0): string => new Date(START + 86_400_000 + index * 60_000 + second * 1000).toISOString();
/** Commits of which some fail or pass `test`: "x" fails, "o" passes, "." has no run. */
const commitsOf = (results: string, from = 0, branch = "a"): Commit[] =>
  [...results].map((result, index) => ({
    oid: oidOf(from + index, branch),
    runs: result === "." ? [] : [{ id: `${branch}${from + index}`, name: "test", isPass: result === "o", at: timeOf(from + index) }],
  }));

type PullRequest = { number: number; commits: Commit[]; state?: "open" | "merged"; checks?: string; changedAt?: string };
/** `partly`: more commits than `above` at once are answered in part, with the newest `given` of them and nulls for the others. */
type Refusing = { most?: number; partly?: { above: number; given: number }; commits?: ReadonlySet<string>; pullRequests?: ReadonlySet<string>; answer?: (count: number) => Answer | null };

const tooLarge = json({ data: { node: null }, errors: [{ message: "Resource limits for this query exceeded" }] });
const limited = json({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] });

/** The remote with these pull requests. `asked` lists what it was asked of their checks: how many commits, 0 for a list of them. */
function remote(pulls: PullRequest[], refusing: Refusing = {}) {
  const asked: { pull: string; commits: number; names: boolean }[] = [];
  const raw = ({ number, commits, state = "open", changedAt = state === "open" ? "2026-12-21T00:00:00Z" : "2026-12-21T05:00:00Z" }: PullRequest) => ({
    html_url: PR(number), node_id: `P${number}`, number, title: "Work", body: "", draft: false, labels: [], assignees: [],
    state: state === "open" ? "open" : "closed",
    merged_at: state === "open" ? null : "2026-12-21T05:00:00Z",
    user: { login: "octocat" },
    head: { sha: commits.at(-1)!.oid, ref: `feat/${number}`, repo: { full_name: "trustmybot/tmb" } },
    base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
    created_at: "2026-12-20T00:00:00Z",
    updated_at: changedAt,
  });
  const details = graphqlStandIn(Object.fromEntries(pulls.map(({ number, commits, checks = "FAILURE" }) => [`P${number}`, { ...pullRequestNode({ checks }), commits: { totalCount: commits.length, nodes: [{ commit: { statusCheckRollup: { state: checks } } }] } }])));
  const nodeOf = ({ oid, runs, isRunning = false }: Commit, name: string | null) => {
    const given = runs.filter((run) => name === null || (run.isPass && run.name === name)).map((run) => ({ id: run.id, name: run.name, conclusion: run.isPass ? "SUCCESS" : "FAILURE", completedAt: run.at, detailsUrl: null }));
    return { id: `C_${oid}`, oid, status: null, checkSuites: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: `S_${oid}`, status: isRunning ? "IN_PROGRESS" : "COMPLETED", [name === null ? "checkRuns" : "passed0"]: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: given } }] } };
  };
  const refuses = (pull: PullRequest, commits: Commit[]): boolean =>
    commits.length > (refusing.most ?? Infinity) || refusing.pullRequests?.has(`P${pull.number}`) === true || commits.some(({ oid }) => refusing.commits?.has(oid) === true);
  const graphql = (request: Request): Answer => {
    if (asksAnnotations(request)) return annotationsAnswer();
    const { query, variables } = request.graphql!;
    const { id, last, before, commits: ids, name0 = null } = variables as { id?: string; last?: number; before?: string | null; commits?: string[]; name0?: string | null };
    if (ids !== undefined) {
      const pull = pulls.find(({ commits }) => commits.some(({ oid }) => ids.includes(`C_${oid}`)))!;
      asked.push({ pull: `P${pull.number}`, commits: ids.length, names: false });
      const wanted = ids.map((one) => pull.commits.find(({ oid }) => `C_${oid}` === one)!);
      return refusing.answer?.(asked.length) ?? (refuses(pull, wanted) ? tooLarge : json({ data: { nodes: wanted.map((commit) => ({ ...nodeOf(commit, null), statusCheckRollup: null })) } }));
    }
    if (typeof id !== "string") return details(request);
    const pull = pulls.find(({ number }) => id === `P${number}`)!;
    const end = before === null || before === undefined ? pull.commits.length : Number(before);
    const start = Math.max(0, end - last!);
    const page = pull.commits.slice(start, end);
    const isList = query.includes("edges");
    asked.push({ pull: id, commits: isList ? 0 : last!, names: name0 !== null });
    const pageInfo = { hasPreviousPage: start > 0, startCursor: String(start) };
    const own = refusing.answer?.(asked.length) ?? null;
    if (own !== null) return own;
    if (isList) return refusing.pullRequests?.has(id) === true ? tooLarge : json({ data: { node: { commits: { pageInfo, edges: page.map(({ oid }, index) => ({ cursor: String(start + index), node: { commit: { id: `C_${oid}`, oid } } })) } } } });
    if (refusing.partly !== undefined && page.length > refusing.partly.above) {
      const { given } = refusing.partly;
      return json({ data: { node: { commits: { pageInfo, nodes: page.map((commit, index) => (index < page.length - given ? null : { commit: { id: `C_${commit.oid}`, oid: commit.oid, checkSuites: null } })) } } }, errors: [{ message: "Resource limits for this query exceeded" }] });
    }
    return refuses(pull, page) ? tooLarge : json({ data: { node: { commits: { pageInfo, nodes: page.map((commit) => ({ commit: nodeOf(commit, name0) })) } } } });
  };
  const { ask } = recordedAsk([["graphql", graphql], ...pulls.map((each): [string, Answer] => [`/pulls/${each.number}`, json(raw(each))]), ["/pulls?", json(pulls.map(raw))], ["repos/", json([])]]);
  return { ask, asked, sizes: () => asked.filter(({ commits }) => commits > 0).map(({ commits }) => commits), of: (pull: string) => asked.filter((each) => each.pull === pull) };
}

const poll = async (ask: Ask, at = 0) => expect((await syncProject(dir, { askFor: () => ask, force: true, now: () => minutes(at) }))[0]).toMatchObject({ ok: true });
const opened = (...numbers: number[]) =>
  withStore((store) => {
    for (const number of numbers) store.updateFeature(PLANNER, store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "abc1234" }), { prUrl: PR(number), state: "pr_open" });
  });
const rowOf = (list: string) => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === list));
const stillToAsk = (): string[] => JSON.parse(rowOf(FAILED_CHECKS_ROW)?.resume ?? "[]");
const kept = () => withStore((store) => partsOf(store, REMOTE));
/** The failures the record holds of a pull request, by the remote's id, each with how it ended. */
const endings = (number = 2) =>
  withStore((store) => Object.fromEntries(store.listFailedChecks(store.mirror.pullRequestAt(PR(number))!.id).map(({ remoteId, nextPass, lastPass, noPass }) => [remoteId, { nextPass, lastPass, noPass }])));
const failures = (number = 2): string[] => Object.keys(endings(number));
/** The endings that one read of all these commits gives. */
function endingsOf(commits: Commit[], isOpen = false) {
  const passes = commits.flatMap(({ oid, runs }) => runs.filter(({ isPass }) => isPass).map(({ name, at }): NamedPass => ({ name, commit: oid, at })));
  const order = commits.map(({ oid }) => oid);
  return Object.fromEntries(
    commits.flatMap(({ oid, runs }) =>
      runs.filter(({ isPass }) => !isPass).map(({ id, name, at }) => {
        const around = passesAround({ name, headCommit: oid, endedAt: at, createdAt: at }, passes, order);
        return [id, { ...around, noPass: !isOpen && around.nextPass === null }];
      }),
    ),
  );
}
/** Polls every five minutes until nothing is left to ask; returns how many polls it took, each within the limit. */
async function pollToEnd(pull: PullRequest, refusing: Refusing, from = 0, most = 30): Promise<number> {
  for (let count = 1; count <= most; count++) {
    const one = remote([pull], refusing);
    await poll(one.ask, from + count * 5);
    expect(one.asked.length).toBeLessThanOrEqual(PULL_REQUEST_REQUESTS_MAX);
    if (stillToAsk().length === 0) return count;
  }
  throw new Error(`not read to its end after ${most} polls`);
}

describe("a pull request the remote refuses in one request", () => {
  test("is asked for in smaller requests in the same poll, and the next poll begins with the size that worked", async () => {
    const pull = { number: 2, commits: commitsOf(".".repeat(50) + "x" + ".".repeat(29)) };
    opened(2);
    const first = remote([pull], { most: 20 });
    await poll(first.ask);
    expect(first.asked.map(({ commits }) => commits)).toEqual([80, 0, 40, 20, 20, 20, 20]);
    expect(endings()).toEqual(endingsOf(pull.commits, true));
    expect(rowOf(FAILED_CHECKS_ROW)).toMatchObject({ resume: null, lastError: null });
    expect(kept()).toEqual({ P2: { head: pull.commits.at(-1)!.oid, isOpen: true, changedAt: "2026-12-21T00:00:00Z", checks: "failure", size: { commits: 20, since: minutes(0).toISOString() } } });
    const second = remote([pull], { most: 20 });
    await poll(second.ask, 5);
    expect(second.asked.map(({ commits }) => commits)).toEqual([0, 20, 20, 20, 20]);
  });

  test("an answer in part is one too: what it held is recorded, and fewer are asked for", async () => {
    const pull = { number: 2, commits: commitsOf("..x.") };
    opened(2);
    const part = json({ data: { node: { commits: { pageInfo: { hasPreviousPage: false }, nodes: [{ commit: { id: "C", oid: pull.commits[2]!.oid, checkSuites: { nodes: [{ id: "S", checkRuns: { nodes: [{ id: "early", name: "lint", conclusion: "FAILURE", completedAt: timeOf(2) }] } }] } } }, { commit: { id: "D", oid: pull.commits[3]!.oid, checkSuites: null } }] } } }, errors: [{ message: "Resource limits for this query exceeded" }] });
    const first = remote([pull], { answer: (count) => (count === 1 ? part : null) });
    await poll(first.ask);
    expect(first.asked.map(({ commits }) => commits)).toEqual([4, 0, 2, 2]);
    expect(failures().sort()).toEqual(["a2", "early"]);
    expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toBeNull();
  });

  test("with the read of its passes refused, the passes come from the read in parts", async () => {
    const pull = { number: 2, commits: commitsOf("ox.o"), state: "merged" as const };
    opened(2);
    const first = remote([pull], { answer: (count) => (count === 2 ? tooLarge : null) });
    await poll(first.ask);
    expect(first.asked.map(({ commits, names }) => [commits, names])).toEqual([[4, false], [4, true], [0, false], [2, false], [2, false]]);
    expect(endings()).toEqual(endingsOf(pull.commits));
  });
});

describe("a pull request of 848 commits, on a remote that refuses more than 20 at once", () => {
  test("has every failure recorded after a few polls, each within the limit, with the ending one read of all gives, and keeps little between them", async () => {
    // A check that often fails and passes, one that is red throughout, and one that passed once, on the first commit.
    const commits = Array.from({ length: 848 }, (_, index): Commit => {
      const runs: Run[] = [{ id: `r${index}`, name: "red", isPass: false, at: timeOf(index) }];
      if (index % 3 === 0) runs.push({ id: `t${index}`, name: "test", isPass: Bun.hash(`t${index}`) % 2n === 0n, at: timeOf(index, 1) });
      if (index % 50 === 0) runs.push({ id: `l${index}`, name: "lint", isPass: index === 0, at: timeOf(index, 2) }, { id: `m${index}`, name: "lint", isPass: index === 400, at: timeOf(index, 3) });
      return { oid: oidOf(index), runs };
    });
    opened(2);
    let largest = 0;
    const refusing: Refusing = { most: 20, answer: () => ((largest = Math.max(largest, rowOf(PULL_REQUEST_PARTS_ROW)?.resume?.length ?? 0)), null) };
    const polls = await pollToEnd({ number: 2, commits, state: "merged" }, refusing);
    expect(polls).toBeLessThanOrEqual(10);
    expect(endings()).toEqual(endingsOf(commits));
    expect(largest).toBeLessThan(20_000);
    expect(kept()).toEqual({});
  }, 120_000);

  test("whose checks nearly always pass keeps less than 2 KB", async () => {
    const commits = Array.from({ length: 848 }, (_, index): Commit => ({ oid: oidOf(index), runs: ["test", "lint", "build"].map((name) => ({ id: `${name}${index}`, name, isPass: index % 97 !== 0, at: timeOf(index) })) }));
    opened(2);
    let largest = 0;
    await pollToEnd({ number: 2, commits, state: "merged" }, { answer: () => ((largest = Math.max(largest, rowOf(PULL_REQUEST_PARTS_ROW)?.resume?.length ?? 0)), null) });
    expect(endings()).toEqual(endingsOf(commits));
    expect(largest).toBeLessThan(2000);
  }, 120_000);
});

describe("what the remote always refuses", () => {
  test("one commit: the others are read in the same poll, it is asked for after growing waits, and only what it can decide waits for it", async () => {
    const commits = commitsOf("ox..x..ox..");
    const bad = commits[5]!.oid;
    const pull = { number: 2, commits, state: "merged" as const };
    const other = { number: 3, commits: commitsOf(".", 0, "b") };
    opened(2);
    const first = remote([pull, other], { commits: new Set([bad]) });
    await poll(first.ask);
    expect(first.of("P3").length).toBeGreaterThan(0);
    expect(first.of("P2").length).toBeLessThanOrEqual(PULL_REQUEST_REQUESTS_MAX);
    const whole = endingsOf(commits);
    const open = { nextPass: null, lastPass: null, noPass: false };
    // The failures older than it may have passed there, the newer one may not.
    expect(endings()).toEqual({ a1: open, a4: open, a8: whole.a8! });
    expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toContain(`commit ${bad.slice(0, 12)}`);
    expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toContain(PR(2));

    const askedAt: number[] = [];
    for (const at of [5, 7, 10, 15, 20, 39, 40, 79, 80, 159, 160, 319, 320]) {
      const next = remote([pull, other], { commits: new Set([bad]) });
      await poll(next.ask, at);
      expect(next.of("P3").length).toBeGreaterThan(0);
      if (next.of("P2").length === 0) expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toBeNull();
      else {
        expect(next.of("P2").map(({ commits: count }) => count)).toEqual([1]);
        askedAt.push(at);
      }
    }
    expect(askedAt).toEqual([5, 10, 20, 40, 80, 160, 320]);
    await poll(remote([pull, other]).ask, 640);
    expect(endings()).toEqual(whole);
    expect([stillToAsk(), kept()]).toEqual([[], {}]);
  });

  test("one commit of an open pull request: the others are read again at each poll, with no request for it until it is due", async () => {
    const commits = commitsOf("x...");
    opened(2);
    const refusing = { commits: new Set([commits[1]!.oid]) };
    for (const at of [0, 5, 10]) await poll(remote([{ number: 2, commits }], refusing).ask, at);
    const later = remote([{ number: 2, commits }], refusing);
    await poll(later.ask, 15);
    expect(later.asked.map(({ commits: count }) => count)).toEqual([0, 3]);
    expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toBeNull();
  });

  test("a whole pull request: the others are read in the same polls, and it is asked for after growing waits", async () => {
    opened(2, 3);
    const askedAt: number[] = [];
    for (const at of [0, 5, 7, 10, 15, 20, 39, 40, 79, 80, 159, 160]) {
      const both = remote([{ number: 2, commits: commitsOf("x...") }, { number: 3, commits: commitsOf("x", 0, "b") }], { pullRequests: new Set(["P2"]) });
      await poll(both.ask, at);
      expect(both.of("P3").length).toBeGreaterThan(0);
      if (both.of("P2").length > 0) askedAt.push(at);
      if (at === 0) expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toContain(PR(2));
      if (at === 15) expect(rowOf(FAILED_CHECKS_ROW)!.lastError).toBeNull();
    }
    expect(askedAt).toEqual([0, 5, 10, 20, 40, 80, 160]);
    expect(failures(3)).toHaveLength(1);
    expect(stillToAsk()).toEqual(["P2"]);
  });
});

test("a pull request the remote answers in one request costs that one and the one for its passes, with an id an earlier build kept, and nothing is kept of it", async () => {
  const commits = commitsOf(`${".".repeat(98)}xo`);
  opened(2);
  await poll(remote([{ number: 2, commits }], { answer: () => limited }).ask);
  expect(rowOf(FAILED_CHECKS_ROW)!.resume).toBe('["P2"]');
  const next = remote([{ number: 2, commits }]);
  await poll(next.ask, 5);
  expect(next.asked).toEqual([{ pull: "P2", commits: 100, names: false }, { pull: "P2", commits: 100, names: true }]);
  expect(endings()).toEqual(endingsOf(commits, true));
  expect(rowOf(PULL_REQUEST_PARTS_ROW)).toBeUndefined();
});

describe("between two polls of one read", () => {
  /** 300 commits with failures and passes throughout, each poll reading about a third at most. */
  const LONG = Array.from({ length: 300 }, (_, index) => ".x..o.xx..."[index % 11]!).join("");
  const most = 20;

  test("new commits are pushed: they are read too, first, and the read goes on where it stopped", async () => {
    const commits = commitsOf(LONG);
    opened(2);
    await poll(remote([{ number: 2, commits }], { most }).ask);
    expect(stillToAsk()).toEqual(["P2"]);
    const pushed = [...commits, ...commitsOf("xox", 300)];
    const second = remote([{ number: 2, commits: pushed }], { most });
    await poll(second.ask, 5);
    expect(second.sizes().slice(0, 2)).toEqual([12, 3]);
    expect(failures()).toContain("a302");
    await pollToEnd({ number: 2, commits: pushed }, { most }, 5);
    expect(endings()).toEqual(endingsOf(pushed, true));
  });

  test("the branch is rewritten: all it holds now is read", async () => {
    const commits = commitsOf(LONG);
    opened(2);
    await poll(remote([{ number: 2, commits }], { most }).ask);
    const rewritten = [...commits.slice(0, 200), ...commitsOf(LONG.slice(0, 60), 200, "b")];
    await pollToEnd({ number: 2, commits: rewritten }, { most }, 5);
    const whole = endingsOf(rewritten, true);
    expect(endings()).toMatchObject(whole);
  });

  test("it merges: the read begins again, so a failure's last ending is by what ran until then", async () => {
    const commits = commitsOf(`${LONG}x`);
    opened(2);
    await poll(remote([{ number: 2, commits }], { most }).ask);
    expect(endings().a300).toEqual({ nextPass: null, lastPass: null, noPass: false });
    const rerun = commits.with(300, { ...commits[300]!, runs: [...commits[300]!.runs, { id: "again", name: "test", isPass: true, at: timeOf(301) }] });
    await pollToEnd({ number: 2, commits: rerun, state: "merged" }, { most }, 5);
    expect(endings().a300!.nextPass).toEqual({ commit: commits[300]!.oid, at: timeOf(301) });
    expect(Object.values(endings()).filter(({ noPass }) => noPass)).toEqual([]);
  });

  test("a failure with no pass in the commits read so far is neither ended nor red until the rest was read", async () => {
    const commits = commitsOf(`o${".".repeat(250)}x${".".repeat(48)}`);
    opened(2);
    await poll(remote([{ number: 2, commits, state: "merged" }], { most }).ask);
    expect(endings()).toEqual({ a251: { nextPass: null, lastPass: null, noPass: false } });
    await pollToEnd({ number: 2, commits, state: "merged" }, { most });
    expect(endings()).toEqual({ a251: { nextPass: null, lastPass: { commit: commits[0]!.oid, at: timeOf(0) }, noPass: true } });
  });

  test("a wait in the middle ends the asking with no smaller request, and the read goes on after it", async () => {
    const commits = commitsOf(LONG);
    opened(2);
    const first = remote([{ number: 2, commits }], { most, answer: (count) => (count === 7 ? limited : null) });
    await poll(first.ask);
    expect(first.asked).toHaveLength(7);
    expect(rowOf(FAILED_CHECKS_ROW)).toMatchObject({ resume: '["P2"]', waitUntil: minutes(1).toISOString() });
    const early = remote([{ number: 2, commits }], { most });
    await poll(early.ask, 0.5);
    expect(early.asked).toEqual([]);
    const second = remote([{ number: 2, commits }], { most });
    await poll(second.ask, 5);
    expect(new Set(second.sizes())).toEqual(new Set([12, 4]));
    await pollToEnd({ number: 2, commits }, { most }, 5);
    expect(endings()).toEqual(endingsOf(commits, true));
  });

  test("a run given up between two requests loses nothing it read", async () => {
    const commits = commitsOf(LONG);
    opened(2);
    const hanging = remote([{ number: 2, commits }], { most });
    const ask: Ask = (request) => (hanging.asked.length === 6 && request.path === "graphql" ? new Promise(() => {}) : hanging.ask(request));
    await pollGivenUp(1500, { askFor: () => ask, now: () => minutes(0) });
    expect(hanging.sizes()).toEqual([100, 50, 25, 12, 12]);
    const read = failures().length;
    expect(read).toBeGreaterThan(0);
    const second = remote([{ number: 2, commits }], { most });
    await poll(second.ask, 5);
    expect(second.sizes()[0]).toBe(12);
    expect(failures().length).toBeGreaterThan(read);
    await pollToEnd({ number: 2, commits }, { most }, 5);
    expect(endings()).toEqual(endingsOf(commits, true));
  });
});

test("in any order of parts, pushes, second reads of the newest commits and late commits, each failure ends as by one read of everything", () => {
  for (let seed = 1; seed <= 300; seed++) {
    let state = seed;
    const random = (below: number): number => ((state = (state * 48271) % 2147483647), state % below);
    const total = 5 + random(30);
    /** How many commits it holds after each push. */
    const pushes = [1 + random(total)];
    while (pushes.at(-1)! < total) pushes.push(pushes.at(-1)! + 1 + random(total - pushes.at(-1)!));
    const pushOf = (index: number): number => pushes.findIndex((count) => index < count);
    const all = Array.from({ length: total }, (_, index): Commit => ({
      oid: oidOf(index, `s${seed}`),
      runs: ["test", "lint"].flatMap((name) => Array.from({ length: random(3) }, (_, turn): Run => ({ id: `${name}${index}.${turn}`, name, isPass: random(2) === 0, at: timeOf(pushOf(index) * 1000 + index + random(6), turn * 10 + random(9) + index / 1000) }))),
    }));
    let pushedTo = pushes.shift()!;
    const bad = new Set(all.filter(() => random(8) === 0).map(({ oid }) => oid));
    const passesIn = (commits: Commit[]) => commits.flatMap(({ oid, runs }) => runs.filter(({ isPass }) => isPass).map(({ name, at }): NamedPass => ({ name, commit: oid, at })));
    const failuresIn = (commits: Commit[]) => commits.flatMap(({ oid, runs }) => runs.filter(({ isPass }) => !isPass).map(({ id, name, at }) => ({ id, name, headCommit: oid, endedAt: at, createdAt: at })));
    let unended: ReturnType<typeof failuresIn> = [];
    const unread = new Set<string>();
    const ended: Record<string, unknown> = {};
    /** The failures that ended while a commit before them, which may hold their last pass, could not be read. */
    const lastUnsure = new Set<string>();
    let place = new PlaceInRead(undefined, [], []);
    /** Settles what is decided and keeps the place as a poll does, as text. */
    const keep = (): void => {
      for (const check of unended) {
        const around = place.passesOf(check, unread);
        // A pull request not ended yet may still bring a pass.
        if (around !== null && (around.nextPass !== null || (place.gap === null && pushedTo === total))) {
          ended[check.id] = around;
          if (around.lastPass === null && unread.size > 0) lastUnsure.add(check.id);
        }
      }
      unended = unended.filter(({ id }) => ended[id] === undefined);
      place = new PlaceInRead(JSON.parse(JSON.stringify(place.kept(unended, [...unread]))), unended, [...unread]);
    };
    const pushed = (): Commit[] => all.slice(0, pushedTo);
    while (place.gap !== null || pushedTo < total) {
      if (place.gap === null || (pushedTo < total && place.hasBegun && random(4) === 0)) {
        pushedTo = pushes.shift()!;
        place.lookAgain();
      }
      // It also changes with no push.
      if (random(6) === 0) place.lookAgain();
      const { before, until } = place.gap!;
      const older = before === null ? pushed() : pushed().slice(0, Number(before));
      const from = Math.max(older.findIndex(({ oid }) => oid === until) + 1, older.length - 1 - random(6));
      const batch = older.slice(from);
      const good = batch.filter(({ oid }) => !bad.has(oid));
      for (const { oid } of batch) if (bad.has(oid)) unread.add(oid);
      unended.push(...failuresIn(good).filter(({ id }) => ended[id] === undefined && !unended.some((check) => check.id === id)));
      if (batch.length > 0) place.take(batch.map(({ oid }) => oid), String(from), passesIn(good));
      keep();
      if (from === 0 || pushed()[from - 1]!.oid === until) place.close(from !== 0);
      keep();
    }
    for (const commit of all.filter(({ oid }) => unread.has(oid))) {
      unread.delete(commit.oid);
      unended.push(...failuresIn([commit]));
      place.takeLate([commit.oid], passesIn([commit]));
      keep();
    }
    const order = all.map(({ oid }) => oid);
    const expected = Object.fromEntries(failuresIn(all).map((check) => [check.id, passesAround(check, passesIn(all), order)]));
    for (const [id, around] of Object.entries(ended)) expect({ seed, id, around }).toEqual({ seed, id, around: { ...expected[id]!, ...(lastUnsure.has(id) ? { lastPass: null } : {}) } });
    expect(Object.keys(ended).sort()).toEqual(Object.keys(expected).sort());
  }
});

test("a pull request whose further pages of runs use up a poll with no commit read is asked for fewer at the next", async () => {
  const commits = commitsOf("x".repeat(80));
  opened(2);
  /** The first answer names a list of runs that goes on for ever longer than one poll may ask, and then breaks off. */
  const endless = (count: number): Answer | null => {
    if (count > 12) return null;
    const pageInfo = { hasNextPage: true, endCursor: `c${count}` };
    if (count === 12) return tooLarge;
    return json({ data: { node: count === 1 ? { commits: { pageInfo: { hasPreviousPage: false }, nodes: commits.map(({ oid }) => ({ commit: { id: `C_${oid}`, oid, checkSuites: { nodes: [{ id: "P2", checkRuns: { pageInfo, nodes: [] } }] } } })).slice(0, 80).map((node, index) => (index === 0 ? node : { commit: { ...node.commit, checkSuites: null } })) } } : { checkRuns: { pageInfo, nodes: [] } } } });
  };
  await poll(remote([{ number: 2, commits }], { answer: endless }).ask);
  expect(stillToAsk()).toEqual(["P2"]);
  const second = remote([{ number: 2, commits }]);
  await poll(second.ask, 5);
  expect(second.sizes()).toEqual([40, 40]);
  expect(endings()).toEqual(endingsOf(commits, true));
});

describe("a first answer in part", () => {
  test.each([0, 1, 3])("that holds %i of 4 commits is followed by requests for 2", async (given) => {
    const pull = { number: 2, commits: commitsOf("..x.") };
    opened(2);
    const first = remote([pull], { partly: { above: 2, given } });
    await poll(first.ask);
    expect(first.asked.map(({ commits }) => commits)).toEqual([4, 0, 2, 2]);
    expect(endings()).toEqual(endingsOf(pull.commits, true));
  });
});

/** Polls every five minutes, each time with what `at` gives, until a poll leaves nothing of a read; returns the requests of each poll. */
async function pollRead(at: (count: number) => PullRequest, refusing: Refusing = {}, most = 30): Promise<number[]> {
  const requests: number[] = [];
  for (let count = 1; count <= most; count++) {
    const one = remote([at(count)], refusing);
    await poll(one.ask, count * 5);
    expect(one.asked.length).toBeLessThanOrEqual(PULL_REQUEST_REQUESTS_MAX);
    requests.push(one.asked.length);
    if (count > 1 && kept().P2?.place === undefined) return requests;
  }
  throw new Error(`not read to its end after ${most} polls`);
}
const withRun = (commits: Commit[], index: number, isPass: boolean, at = timeOf(commits.length, 30)): Commit[] =>
  commits.with(index, { oid: commits[index]!.oid, runs: [...commits[index]!.runs, { id: `late${index}`, name: "test", isPass, at }] });
const runningAt = (commits: Commit[], index: number): Commit[] => commits.with(index, { ...commits[index]!, isRunning: true });

describe("a check that ends on the newest commits while a read goes on", () => {
  test.each([[150, undefined], [700, undefined], [700, 12], [848, 20]])("passes on an open pull request of %i commits, with at most %p a request: the failure ends there", async (size, most) => {
    const before = commitsOf(`${".".repeat(size - 1)}x`);
    const after = withRun(before, size - 1, true);
    opened(2);
    await pollRead((count) => (count === 1 ? { number: 2, commits: before } : { number: 2, commits: after, checks: "SUCCESS" }), { most });
    expect(endings()).toEqual(endingsOf(after, true));
    expect(endings()[`a${size - 1}`]!.nextPass).not.toBeNull();
  }, 120_000);

  test("is seen at the poll after it, though older commits are still to read", async () => {
    const before = commitsOf(`${".".repeat(698)}ox`);
    opened(2);
    await poll(remote([{ number: 2, commits: before }], { most: 12 }).ask);
    const second = remote([{ number: 2, commits: withRun(before, 699, true), checks: "SUCCESS" }], { most: 12 });
    await poll(second.ask, 5);
    expect(second.sizes()).toEqual(expect.arrayContaining([12]));
    expect(endings().a699!.nextPass).toEqual({ commit: before[699]!.oid, at: timeOf(700, 30) });
    expect(kept().P2!.place!.gaps).toHaveLength(1);
  });

  test.each([[4, true], [700, true], [4, false], [700, false]])("fails on a merged one of %i commits, which changes after it: %p", async (size, isChanged) => {
    const before = runningAt(commitsOf(`o${".".repeat(size - 1)}`), size - 1);
    const after = withRun(before, size - 1, false);
    // The one of 4 has a commit that cannot be read, so its read goes on for longer than one poll too.
    const refusing = { commits: new Set(size === 4 ? [before[1]!.oid] : []) };
    opened(2);
    for (let count = 0; count < 12; count++) {
      const pull = { number: 2, state: "merged" as const, ...(count === 0 ? { commits: before } : { commits: after, ...(isChanged ? { changedAt: "2026-12-22T00:04:00Z" } : {}) }) };
      await poll(remote([pull], refusing).ask, count * 5);
    }
    expect(failures()).toEqual([`late${size - 1}`]);
    if (size > 4) expect(endings()).toEqual(endingsOf(after));
  }, 120_000);

  test("on a merged one with an unreadable commit, none of whose checks ran when it was read, it is read when the pull request changes, and only then", async () => {
    const commits = commitsOf("....");
    const refusing = { commits: new Set([commits[1]!.oid]) };
    opened(2);
    for (const at of [0, 5, 10]) await poll(remote([{ number: 2, commits, state: "merged" }], refusing).ask, at);
    const late = withRun(commits, 3, false);
    const same = remote([{ number: 2, commits: late, state: "merged" }], refusing);
    await poll(same.ask, 12);
    expect(same.asked).toEqual([]);
    const changed = { number: 2, commits: late, state: "merged" as const, changedAt: "2026-12-22T00:12:00Z" };
    await poll(remote([changed], refusing).ask, 15);
    expect(failures()).toEqual(["late3"]);
    const next = remote([changed], refusing);
    await poll(next.ask, 16);
    expect(next.asked).toEqual([]);
  });

  test("on the head of before a push, it is found though that commit is no longer the newest", async () => {
    const before = runningAt(commitsOf(`${".".repeat(299)}.`), 299);
    const pushed = commitsOf("....", 300);
    opened(2);
    await pollRead((count) => (count === 1 ? { number: 2, commits: before } : { number: 2, commits: count === 2 ? [...before, ...pushed] : [...withRun(before, 299, false), ...pushed] }), { most: 6 });
    expect(failures()).toEqual(["late299"]);
  });

  test("a pull request that changes at every poll is still read to its end", async () => {
    const commits = commitsOf(`x${".".repeat(698)}x`);
    opened(2);
    const requests = await pollRead((count) => ({ number: 2, commits: runningAt(commits, 699), checks: count % 2 === 0 ? "FAILURE" : "PENDING", changedAt: minutes(count * 5).toISOString() }), { most: 12 });
    expect(endings()).toEqual(endingsOf(commits, true));
    expect(requests.length).toBeLessThanOrEqual(12);
  }, 120_000);

  test("a check that never ends does not keep a read from its end", async () => {
    const commits = Array.from({ length: 300 }, (_, index) => ({ ...commitsOf("x", index)[0]!, isRunning: true }));
    opened(2);
    await pollToEnd({ number: 2, commits, state: "merged" }, { most: 3 });
    expect(endings()).toEqual(endingsOf(commits));
    expect(kept()).toEqual({});
  }, 120_000);
});

describe("one passing error on the last commits of a page", () => {
  test.each(["merged", "open"] as const)("costs that request and the smaller ones for the same commits, and the size that worked stays: %s", async (state) => {
    const commits = commitsOf(`x${".".repeat(847)}`);
    opened(2);
    let failed = 0;
    let polls = 0;
    do {
      const one = remote([{ number: 2, commits, state }], { most: 12 });
      const ask: Ask = async (request) => {
        const ids = request.graphql?.variables.commits as string[] | undefined;
        if (failed > 0 || ids?.length !== 4) return one.ask(request);
        failed = one.asked.length;
        return { ...json({ message: "Bad gateway" }), status: 502 } as Answer;
      };
      await poll(ask, polls * 5);
      polls += 1;
      if (failed > 0 && polls === 2) expect(kept().P2!.size?.commits ?? kept().P2!.place!.trial!.commits).toBe(12);
    } while (kept().P2?.place !== undefined && polls < 60);
    expect(failed).toBeGreaterThan(0);
    expect(polls).toBeLessThanOrEqual(12);
    expect(endings()).toEqual(endingsOf(commits, state === "open"));
  }, 120_000);
});

test("a pull request of 100 commits is asked for with the same two requests at each poll, whatever still runs and changes", async () => {
  const commits = runningAt(commitsOf(`${".".repeat(99)}x`), 99);
  opened(2);
  for (const count of [0, 1, 2]) {
    const one = remote([{ number: 2, commits, checks: count === 1 ? "PENDING" : "FAILURE", changedAt: minutes(count * 5).toISOString() }]);
    await poll(one.ask, count * 5);
    expect(one.asked.map(({ commits: asked, names }) => [asked, names])).toEqual([[100, false], [100, true]]);
    expect(rowOf(PULL_REQUEST_PARTS_ROW)).toBeUndefined();
  }
});

describe("checks end, run again and commits are pushed between the polls of one read", () => {
  test.each(Array.from({ length: 40 }, (_, index) => index + 1))("the record ends as one read at the last poll gives: history %i", async (seed) => {
    let state = seed;
    const random = (below: number): number => ((state = (state * 48271) % 2147483647), state % below);
    for (let turn = 0; turn < 5; turn++) random(2);
    const isMerged = random(2) === 0;
    const most = 6 + random(8);
    let runs = 0;
    let commits: Commit[] = Array.from({ length: 100 + random(100) }, (_, index) => ({
      oid: oidOf(index, `h${seed}`),
      runs: ["test", "lint"].flatMap((name) => (random(3) === 0 ? [{ id: `r${runs++}`, name, isPass: random(2) === 0, at: timeOf(index, random(50)) }] : [])),
    }));
    const start = commits.length;
    commits = commits.map((commit, index) => (index >= start - 3 && random(2) === 0 ? { ...commit, isRunning: true } : commit));
    const resultOf = ({ isRunning, runs: ended }: Commit): string => (isRunning === true ? "PENDING" : ended.length > 0 && !ended.at(-1)!.isPass ? "FAILURE" : "SUCCESS");
    let changedAt = "2026-12-21T06:00:00Z";
    opened(2);
    let polls = 0;
    do {
      if (polls > 0) {
        // Each running check may have ended, and then the head's may run again or commits be pushed. One that runs again after it ended shows only when the pull request changes.
        commits = commits.map((commit, index) => (commit.isRunning === true && random(2) === 0 ? { oid: commit.oid, runs: [...commit.runs, { id: `r${runs++}`, name: ["test", "lint"][random(2)]!, isPass: random(2) === 0, at: timeOf(10_000 + polls * 100 + index) }] } : commit));
        if (random(4) === 0) {
          commits = commits.with(-1, { ...commits.at(-1)!, isRunning: true });
          changedAt = minutes(polls * 5).toISOString();
        }
        if (!isMerged && random(3) === 0) commits = [...commits, ...Array.from({ length: 1 + random(4) }, (_, index) => ({ oid: oidOf(commits.length + index, `h${seed}`), runs: [], isRunning: index < 2 }))];
        if (random(3) === 0) changedAt = minutes(polls * 5).toISOString();
      }
      const one = remote([{ number: 2, commits, state: isMerged ? "merged" : "open", checks: resultOf(commits.at(-1)!), changedAt }], { most });
      await poll(one.ask, polls * 5);
      expect(one.asked.length).toBeLessThanOrEqual(PULL_REQUEST_REQUESTS_MAX);
      polls += 1;
    } while (kept().P2?.place !== undefined && polls < 60);
    expect(polls).toBeLessThan(60);
    expect(polls).toBeGreaterThan(1);
    expect(endings()).toEqual(endingsOf(commits, !isMerged));
  });
});
