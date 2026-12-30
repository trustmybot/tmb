// What a planner is told of a base branch's checks when their results come in any order, through the real sync and the text a session
// gets. Random histories are held against a model that knows the whole branch: it sorts each check's results by their commit's place and
// then by their end, and works out from that list alone what is one red stretch and what is told. No network.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { BASE_FAILURES_ROW } from "../../../src/syncer/base-failures.ts";
import { BASE_HISTORY_COMMITS } from "../../../src/syncer/github.ts";
import { type Answer, type Ask, type Request, syncProject } from "../../../src/syncer/index.ts";
import { plannerSession, takeOutsideChanges } from "../../lib/outside-changes.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";
import { allFailedChecks, annotationsAnswer, asksAnnotations, dir, graphqlStandIn, pullRequestNode, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A finished run of a check, `at` minutes after the first poll; `tests` are the failed tests it names. */
type Result = { check: string; isPass: boolean; at: number; tests: string[] };
type Commit = { oid: string; results: Result[] };

const WORKFLOWS: Record<string, { workflow: string; event: string }> = { test: { workflow: "CI", event: "push" }, nightly: { workflow: "Nightly", event: "schedule" } };
const minute = (at: number): string => new Date(Date.parse("2026-12-22T00:00:00Z") + at * 60_000).toISOString().replace(".000Z", "Z");
const runId = (oid: string, { check, at }: Result): string => `${oid} ${check} ${at}`;
const down: Answer = { sent: true, status: 502, headers: {}, body: "{}" };

/** The branch, the oldest commit first. */
let branch: Commit[];
let clock: number;
/** When the merged pull request last changed: a change makes the next poll ask for the history of a branch it did not read before. */
let pullChangedAt: number;
/** Whether the remote refuses this read of some commits' checks. */
let isRefused: (commits: string[]) => boolean;
/** What the model knows beside the branch, by the failure's id. */
let known: {
  /** The failures that ended as their check no longer ran, each with the last one that ended with it. */
  gone: Map<string, Placed>;
  /** Up to which commit, by its place on the branch, a lost row left the order to a failure not known. */
  unorderedTo: Map<string, number>;
  /** The pass that had ended a failure when the row was lost. */
  endedBy: Map<string, Placed>;
  /** The failures from before a first read. */
  past: Set<string>;
};

beforeEach(() => {
  set("base_branch", "dev");
  [branch, clock, pullChangedAt, isRefused] = [[], 0, 0, () => false];
  known = { gone: new Map(), unorderedTo: new Map(), endedBy: new Map(), past: new Set() };
});

const land = (oid: string, ...results: Result[]): void => void branch.push({ oid, results });
const ends = (oid: string, ...results: Result[]): void => void branch.find((commit) => commit.oid === oid)!.results.push(...results);
const passes = (at: number, check = "test"): Result => ({ check, isPass: true, at, tests: [] });
const fails = (at: number, tests = ["a"], check = "test"): Result => ({ check, isPass: false, at, tests });

/** The remote: a commit's node with a suite for each check that ran on it. */
const nodeOf = ({ oid, results }: Commit): Record<string, unknown> => ({
  id: `C_${oid}`,
  oid,
  parents: { nodes: branch.slice(0, branch.findIndex((each) => each.oid === oid)).slice(-1).map((parent) => ({ oid: parent.oid })) },
  statusCheckRollup: null,
  status: null,
  associatedPullRequests: { nodes: [] },
  checkSuites: {
    totalCount: new Set(results.map(({ check }) => check)).size,
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [...Map.groupBy(results, ({ check }) => check)].map(([check, runs]) => {
      const { workflow, event } = WORKFLOWS[check]!;
      const newest = runs.toSorted((a, b) => a.at - b.at).at(-1)!;
      return {
        id: `S_${oid}_${check}`,
        status: "COMPLETED",
        conclusion: newest.isPass ? "SUCCESS" : "FAILURE",
        updatedAt: minute(newest.at),
        app: { name: "GitHub Actions" },
        workflowRun: { event, runAttempt: 1, workflow: { name: workflow } },
        checkRuns: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: runs.map((run) => ({ id: runId(oid, run), name: check, conclusion: run.isPass ? "SUCCESS" : "FAILURE", completedAt: minute(run.at), detailsUrl: `https://ci.example/${oid}/${check}/${run.at}` })),
        },
      };
    }),
  },
});

/** One merged pull request, so that the first poll makes the ask the branch's history comes along with. */
const PULL = {
  html_url: `https://${REMOTE}/pull/1`, node_id: "P1", number: 1, title: "Work", body: "", state: "closed", merged_at: minute(0), merge_commit_sha: "m1", draft: false, user: { login: "octocat" },
  head: { sha: "head1", ref: "feat/1", repo: { full_name: "trustmybot/tmb" } }, base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } }, labels: [], assignees: [], created_at: minute(0), updated_at: minute(0),
};

async function poll(minutes = 5): Promise<void> {
  clock += minutes;
  const now = new Date(minute(clock));
  const lists = recordedAsk([["/pulls?", json([{ ...PULL, updated_at: minute(pullChangedAt) }])], ["repos/", json([])]]);
  const history = () => ({ ref: { target: { history: { nodes: branch.slice(-BASE_HISTORY_COMMITS).map(nodeOf).reverse() } } } });
  const ask: Ask = async (request: Request) => {
    if (request.graphql === undefined) return lists.ask(request);
    const { variables } = request.graphql;
    if (asksAnnotations(request)) {
      const run = branch.flatMap(({ oid, results }) => results.filter((result) => runId(oid, result) === variables.id))[0]!;
      return annotationsAnswer(...run.tests.map((name): [string, string] => [name, "FAILURE"]));
    }
    if (Array.isArray(variables.commits)) {
      const commits = (variables.commits as string[]).map((id) => id.slice(2));
      return isRefused(commits) ? down : json({ data: { nodes: commits.map((oid) => nodeOf(branch.find((commit) => commit.oid === oid)!)) } });
    }
    if (variables.ids === undefined) return json({ data: { repository: history() } });
    const answer = graphqlStandIn({ P1: pullRequestNode({ state: "MERGED", mergedBy: "ann", checks: "SUCCESS" }) })(request) as Extract<Answer, { sent: true }>;
    const body = JSON.parse(answer.body);
    return json({ ...body, data: { ...body.data, repository: history() } });
  };
  const [outcome] = await syncProject(dir, { askFor: () => ask, force: true, now: () => now, fetchGit: async () => ({ ok: true, stdout: "", stderr: "", status: 0 }) });
  expect(outcome).toMatchObject({ ok: true });
}

/** What the planner's session is told of the branch now, each line in short: the failed run, the check and the commit it passes on, or the check that no longer runs. */
function told(): string[] {
  return withStore((store) => {
    plannerSession(store);
    return takeOutsideChanges(store, 50, 100_000)
      .split("\n")
      .filter((line) => line.includes(`base branch "dev"`))
      .map((line) => {
        const pass = /the check "(\w+)" passes again on commit "(\w+)"/.exec(line);
        if (pass !== null) return `${pass[1]} passes on ${pass[2]}`;
        const gone = /the check "(\w+)" has not run on the commits read after its last failure, at least 10, and no pass was seen/.exec(line);
        if (gone !== null) return `${gone[1]} has not run`;
        return `fails: ${store.failedChecks.getFailedCheck(/failed check (\w+) /.exec(line)![1]!)!.remoteId}`;
      });
  });
}
const pollAndTell = async (): Promise<string[]> => {
  await poll();
  return told();
};

/** Loses the row that keeps the places of the branch's commits, or leaves it with a text nobody can read. */
const loseRow = (resume: string | null = null): void =>
  withStore((store) => {
    const row = store.mirror.syncRows(REMOTE).find(({ list }) => list === BASE_FAILURES_ROW)!;
    store.mirror.putSyncRow({ ...row, resume, fullPassAt: null });
  });
const landPasses = (count: number, at: number, check = "test"): void => {
  for (let index = 0; index < count; index += 1) land(`m${branch.length + 1}`, passes(at, check));
};

describe.each([["lost", null], ["unreadable", "{"]])("with the row of the places %s", (_, resume) => {
  beforeEach(async () => {
    land("m1", passes(-60));
    expect(await pollAndTell()).toEqual([]);
    land("m2", fails(6));
    expect(await pollAndTell()).toEqual(["fails: m2 test 6"]);
  });

  test("a pass is not told while a newer failure stands that is not on the newest commit", async () => {
    land("m3", passes(11));
    land("m4", fails(12));
    land("m5", passes(13, "nightly"));
    loseRow(resume);
    expect(await pollAndTell()).toEqual(["fails: m4 test 12"]);
    land("m6", passes(16));
    expect(await pollAndTell()).toEqual(["test passes on m6"]);
  });

  test("a pass on a commit that may be older than a failure whose commit left the branch is not told, and one on a new commit is", async () => {
    branch.pop();
    land("n2", passes(7));
    loseRow(resume);
    expect(await pollAndTell()).toEqual([]);
    ends("m1", passes(14));
    expect(await pollAndTell()).toEqual([]);
    land("n3", passes(19));
    expect(await pollAndTell()).toEqual(["test passes on n3"]);
  });
});

describe("a later failure that passed since, whose order to an older one the row alone knew", () => {
  /** `test` failed on m2 and was told; then 58 commits land unread, among them f2, where it fails, and p2, where it passes. */
  const landUnread = (): void => {
    landPasses(20, 7, "nightly");
    land("f2", fails(8, ["b"]));
    landPasses(10, 8, "nightly");
    land("p2", passes(9));
    landPasses(26, 9, "nightly");
  };
  const ends = (): [string, string | null][] => allFailedChecks().map(({ headCommit, nextPass }): [string, string | null] => [headCommit, nextPass?.commit ?? null]).sort();
  beforeEach(async () => {
    land("m1", passes(-60));
    expect(await pollAndTell()).toEqual([]);
    land("m2", fails(6));
    expect(await pollAndTell()).toEqual(["fails: m2 test 6"]);
  });

  const lost: [string, () => Promise<void>][] = [
    ["the row is lost", async () => loseRow()],
    ["the row is unreadable", async () => loseRow("{")],
    [
      "base_branch changed away and back",
      async () => {
        const dev = branch;
        set("base_branch", "main");
        branch = [{ oid: "other", results: [passes(7)] }];
        pullChangedAt = clock + 1;
        await poll();
        expect(withStore((store) => store.mirror.syncRows(REMOTE).find(({ list }) => list === BASE_FAILURES_ROW)!.resume)).toStartWith('{"branch":"main"');
        set("base_branch", "dev");
        branch = dev;
      },
    ],
  ];
  test.each(lost)("is not told once %s, ends by its pass, and the older one ends by a pass on a later commit alone", async (_, lose) => {
    await lose();
    landUnread();
    for (let turn = 0; turn < 8; turn += 1) expect(await pollAndTell()).toEqual([]);
    expect(ends()).toEqual([["f2", "p2"], ["m2", null]]);
    land("n1", passes(clock + 1, "nightly"));
    expect(await pollAndTell()).toEqual([]);
    // Lost once more, the record still knows that the order of p2 is not known.
    await lose();
    expect(await pollAndTell()).toEqual([]);
    expect(ends()).toEqual([["f2", "p2"], ["m2", null]]);
    land("n2", passes(clock + 1));
    expect(await pollAndTell()).toEqual(["test passes on n2"]);
    expect(ends()).toEqual([["f2", "p2"], ["m2", "n2"]]);
    land("n3", fails(clock + 1));
    expect(await pollAndTell()).toEqual([`fails: n3 test ${clock - 4}`]);
  });
});

describe("many commits in one poll", () => {
  test.each([11, 25, 40])("%i that pass name the first that passed", async (count) => {
    land("m1", passes(-60));
    expect(await pollAndTell()).toEqual([]);
    land("m2", fails(6));
    await pollAndTell();
    landPasses(count, 11);
    expect(await pollAndTell()).toEqual(["test passes on m3"]);
    for (let turn = 0; turn < 4; turn += 1) expect(await pollAndTell()).toEqual([]);
  });

  test("that pass name the first once a commit between that could not be read is", async () => {
    land("m1", passes(-60));
    expect(await pollAndTell()).toEqual([]);
    land("m2", fails(6));
    await pollAndTell();
    landPasses(12, 11);
    isRefused = (commits) => commits.includes("m3");
    expect(await pollAndTell()).toEqual([]);
    expect(await pollAndTell()).toEqual([]);
    isRefused = () => false;
    const heard: string[] = [];
    for (let turn = 0; turn < 4; turn += 1) heard.push(...(await pollAndTell()));
    expect(heard).toEqual(["test passes on m3"]);
  });
});

describe("a check that no longer runs", () => {
  beforeEach(async () => {
    land("m1", passes(-60), passes(-60, "nightly"));
    expect(await pollAndTell()).toEqual([]);
    land("m2", fails(6, ["a"], "nightly"));
    expect(await pollAndTell()).toEqual(["fails: m2 nightly 6"]);
  });
  const settle = async (polls = 6): Promise<string[]> => {
    const heard: string[] = [];
    for (let turn = 0; turn < polls; turn += 1) heard.push(...(await pollAndTell()));
    return heard;
  };

  test("ends once its failure left the commits read, not before, and is told so once", async () => {
    landPasses(BASE_HISTORY_COMMITS - 1, 11);
    expect(await settle()).toEqual([]);
    landPasses(1, clock + 1);
    expect(await settle(3)).toEqual(["nightly has not run"]);
  });

  test("and runs again: a failure is a new one, and a pass before it is no news", async () => {
    landPasses(BASE_HISTORY_COMMITS, 11);
    expect(await settle()).toEqual(["nightly has not run"]);
    land("again", passes(clock + 1, "nightly"), fails(clock + 1));
    expect(await pollAndTell()).toEqual([`fails: again test ${clock - 4}`]);
    land("red", fails(clock + 1, ["a"], "nightly"));
    expect(await pollAndTell()).toEqual([`fails: red nightly ${clock - 4}`]);
    land("green", passes(clock + 1, "nightly"));
    expect(await pollAndTell()).toEqual(["nightly passes on green"]);
  });

  test("and fails again with no pass seen between is a new failure all the same", async () => {
    landPasses(BASE_HISTORY_COMMITS, 11);
    expect(await settle()).toEqual(["nightly has not run"]);
    land("red", fails(clock + 1, ["a"], "nightly"));
    expect(await pollAndTell()).toEqual([`fails: red nightly ${clock - 4}`]);
  });
});

describe("the results of a check on an older commit that come after a newer commit's", () => {
  beforeEach(async () => {
    land("m1", passes(-60));
    expect(await pollAndTell()).toEqual([]);
  });

  test("neither end what the newest commit's failure began nor begin anything", async () => {
    land("m2");
    land("m3");
    land("m4", fails(6));
    expect(await pollAndTell()).toEqual(["fails: m4 test 6"]);
    ends("m2", passes(11));
    ends("m3", fails(12));
    expect(await pollAndTell()).toEqual([]);
    ends("m3", passes(16));
    expect(await pollAndTell()).toEqual([]);
    land("m5", passes(21));
    expect(await pollAndTell()).toEqual(["test passes on m5"]);
  });

  test("are told for a new failed test alone", async () => {
    land("m2");
    land("m3");
    land("m4", fails(6));
    await pollAndTell();
    ends("m2", passes(11));
    ends("m3", fails(12, ["a", "b"]));
    expect(await pollAndTell()).toEqual(["fails: m3 test 12"]);
  });

  test("hide no later failure when they come after the pass that was told", async () => {
    // Another check that stays red has the remote asked for whatever comes on m2.
    land("m2", fails(6), fails(6, ["a"], "nightly"));
    expect(await pollAndTell()).toEqual(["fails: m2 test 6", "fails: m2 nightly 6"]);
    land("m3", passes(11));
    expect(await pollAndTell()).toEqual(["test passes on m3"]);
    ends("m2", fails(16), passes(17));
    expect(await pollAndTell()).toEqual([]);
    land("m4", fails(21));
    expect(await pollAndTell()).toEqual(["fails: m4 test 21"]);
    land("m5", passes(26));
    expect(await pollAndTell()).toEqual(["test passes on m5"]);
  });
});

type Placed = Result & { id: string; commit: string; place: number };
type ModelStretch = { failures: Placed[]; pass: Placed | null; isGone: boolean };

/** Every result of a check so far, in the branch's order. */
const inOrder = (check: string): Placed[] =>
  branch
    .flatMap(({ oid, results }, place) => results.filter((result) => result.check === check).map((result) => ({ ...result, id: runId(oid, result), commit: oid, place })))
    .sort((a, b) => a.place - b.place || a.at - b.at);

const isAfter = (a: Placed, b: Placed): boolean => a.place > b.place || (a.place === b.place && a.at > b.at);

/** The pass that ends a failure: the first after it on a commit whose order to it is known, null for none. */
function passAfter(failure: Placed): Placed | null {
  const from = known.unorderedTo.get(failure.id) ?? -1;
  const next = inOrder(failure.check).find((result) => result.isPass && result.place > from && isAfter(result, failure));
  const held = known.endedBy.get(failure.id);
  return held !== undefined && (next === undefined || isAfter(next, held)) ? held : (next ?? null);
}

/** The runs of failures of a check, each up to the pass that ends it, or to the last one before its check no longer ran: in the order of their ends, the one that stands last. */
function stretchesOf(check: string): ModelStretch[] {
  const stretches = new Map<string, ModelStretch & { end: Placed | null }>();
  for (const failure of inOrder(check).filter(({ isPass }) => !isPass)) {
    const gone = known.gone.get(failure.id);
    const pass = gone === undefined ? passAfter(failure) : null;
    const end = gone ?? pass;
    const stretch = stretches.get(end?.id ?? "");
    if (stretch === undefined) stretches.set(end?.id ?? "", { failures: [failure], pass, isGone: gone !== undefined, end });
    else stretch.failures.push(failure);
  }
  return [...stretches.values()].sort((a, b) => (a.end === null || b.end === null ? Number(a.end === null) - Number(b.end === null) : isAfter(a.end, b.end) ? 1 : -1));
}

/** The place on the branch of the oldest commit that the history gives. */
const oldestShown = (): number => Math.max(branch.length - BASE_HISTORY_COMMITS, 0);

/**
 * What the lost row takes from the model, by what the record holds then. The order of a failure on a commit that the history no longer gives to the
 * commits it gives is not known, up to the first that the record names as a later one; one that had ended keeps its end. With no failure
 * held nothing says that the branch was read before, so what failed before the next poll is past but on the newest commit.
 */
function forget(): void {
  const held = allFailedChecks();
  const named = new Set(held.flatMap(({ headCommit, nextPass, lastPass }) => [headCommit, nextPass?.commit, lastPass?.commit]));
  const results = Object.keys(WORKFLOWS).flatMap(inOrder);
  if (held.length === 0) for (const { id, isPass, commit } of results) if (!isPass && commit !== branch.at(-1)!.oid) known.past.add(id);
  for (const { remoteId, nextPass, noPass } of held) {
    const failure = results.find(({ id }) => id === remoteId)!;
    if (noPass || failure.place >= oldestShown()) continue;
    if (nextPass !== null) known.endedBy.set(remoteId, results.find(({ check, commit, isPass, at }) => isPass && check === failure.check && commit === nextPass.commit && minute(at) === nextPass.at)!);
    const from = Math.max(failure.place, known.unorderedTo.get(remoteId) ?? -1);
    const later = nextPass !== null ? -1 : branch.findIndex(({ oid }, place) => place >= oldestShown() && place > from && named.has(oid));
    known.unorderedTo.set(remoteId, Math.max(from, (later === -1 ? branch.length : later) - 1));
  }
}

/**
 * Whether a run of failures looks so flaky that nobody hears of it: it is on one commit alone, and at least two runs before it, each over at most 14 days
 * before it began and each after a known pass, failed in every test it fails in. A failure that no poll read, as its rerun passed first, counts for nothing.
 */
function isQuiet(check: string, { failures }: ModelStretch): boolean {
  const [first] = failures as [Placed];
  const recorded = allFailedChecks();
  const held = new Set(recorded.map(({ remoteId }) => remoteId));
  const stretches = stretchesOf(check);
  // A pass too far back to be looked for, or whose order a lost row took, is not known.
  const passesKnown = new Set(recorded.flatMap(({ name, lastPass, nextPass }) => (name === check ? [lastPass, nextPass] : [])).flatMap((pass) => (pass === null ? [] : [`${pass.commit} ${pass.at}`])));
  const hadPassed = inOrder(check).some((result) => result.isPass && passesKnown.has(`${result.commit} ${minute(result.at)}`) && isAfter(stretches[0]!.failures[0]!, result));
  const own = stretches.findIndex((each) => each.failures[0]!.id === first.id);
  const alike = stretches.slice(0, own).filter(({ failures: earlier, pass }, index) => {
    if (pass === null || (index === 0 && !hadPassed)) return false;
    const wait = first.at - pass.at;
    return wait >= 0 && wait <= 14 * 24 * 60 && failures.every(({ tests }) => tests.every((name) => earlier.some((each) => held.has(each.id) && each.tests.includes(name))));
  });
  return alike.length >= 2 && failures.every(({ commit }) => commit === first.commit);
}

/** What a planner that hears after each poll is told of one check. */
class Model {
  private readonly seen = new Set<string>();
  /** The failures told since the last pass that was told. A test counts as told for the run of failures it was told in alone, as a session that opened since heard of no earlier one. */
  private standing: Placed[] = [];

  constructor(private readonly check: string) {}

  hears(): string[] {
    const standing = stretchesOf(this.check).find(({ pass, isGone }) => pass === null && !isGone)?.failures ?? [];
    const isShown = inOrder(this.check).some(({ place }) => place >= oldestShown());
    if (!isShown && standing.every(({ id }) => (known.unorderedTo.get(id) ?? -1) < oldestShown())) for (const { id } of standing) known.gone.set(id, standing.at(-1)!);
    const stretches = stretchesOf(this.check);
    const lines: string[] = [];
    const now: Placed[] = [];
    const isNew = (failure: Placed): boolean => !this.seen.has(failure.id);
    for (const { failures, pass } of stretches) for (const failure of failures) if (isNew(failure) && pass !== null) known.past.add(failure.id);
    const isTold = (failure: Placed): boolean => this.standing.some(({ id }) => id === failure.id);
    // One that was told before it looked flaky stays told.
    const heard = stretches.filter((stretch) => stretch.failures.some(isTold) || !isQuiet(this.check, stretch));
    const red = heard.find(({ pass, isGone }) => pass === null && !isGone)?.failures.filter(({ id }) => !known.past.has(id)) ?? [];
    const tell = (failure: Placed): void => {
      this.standing.push(failure);
      now.push(failure);
    };
    if (red.length > 0 && !red.some(isTold)) tell(red[0]!);
    for (const failure of red.filter(isNew)) {
      const named = new Set(red.filter(isTold).flatMap(({ tests }) => tests));
      if (!isTold(failure) && failure.tests.some((name) => !named.has(name))) tell(failure);
    }
    // The attempts on one commit are one line, which names the newest.
    lines.push(...now.filter(({ commit, at }) => !now.some((other) => other.commit === commit && other.at > at)).map(({ id }) => `fails: ${id}`));
    if (red.length === 0 && this.standing.length > 0) {
      const { pass } = heard.findLast(({ failures }) => failures.some(({ id }) => !known.past.has(id)))!;
      lines.push(pass === null ? `${this.check} has not run` : `${this.check} passes on ${pass.commit}`);
      this.standing = [];
    }
    for (const { failures } of stretches) for (const { id } of failures) this.seen.add(id);
    return lines;
  }
}

/** The lines that are wrong by the whole branch, whatever the row had known: of a failure that a later pass had ended, of a pass that a failure which is not kept quiet came after, or that a check has not run which did. */
const wrongLines = (lines: readonly string[]): string[] =>
  lines.filter((line) =>
    Object.keys(WORKFLOWS).some((check) => {
      const results = inOrder(check);
      const failure = results.find(({ id }) => line === `fails: ${id}`);
      if (failure !== undefined) return results.some((result) => result.isPass && isAfter(result, failure));
      const red = stretchesOf(check).at(-1)!;
      if (line.startsWith(`${check} passes on `)) return !results.at(-1)!.isPass && !isQuiet(check, red);
      return line === `${check} has not run` && results.some(({ place }) => place >= oldestShown());
    }),
  );

/** The red stretches as the record gives them, by the remote's ids. */
const recordedStretches = (): string[] =>
  withStore((store) => [...new Set(allFailedChecks().map(({ id }) => store.failedChecks.failuresOfStretch(id).map(({ remoteId }) => remoteId).join(", ")))].sort());
/**
 * The model's, without the failures that may never be read: those the record does not hold though the same check passed after them on their
 * own commit before a poll came. That commit is then green, and a green commit may cost no read.
 */
function modelStretches(): string[] {
  const held = new Set(allFailedChecks().map(({ remoteId }) => remoteId));
  const isUnseen = (failure: Placed, pass: Placed | null): boolean => !held.has(failure.id) && pass?.commit === failure.commit;
  return Object.keys(WORKFLOWS)
    .flatMap(stretchesOf)
    .map(({ failures, pass }) => failures.filter((failure) => !isUnseen(failure, pass)).map(({ id }) => id).join(", "))
    .filter((ids) => ids !== "")
    .sort();
}

/** Numbers from 0 up to 1 that a seed fixes (mulberry32). */
const randomOf = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
};

const ACTS_MAX = 3;
/** Some of what happens on a branch between two polls: a commit lands, with or without results, or an older or the newest commit gets one, but for those that may leave the history before the poll. */
function goOn(random: () => number, log: string[]): void {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  for (let act = 0, acts = 1 + Math.floor(random() * ACTS_MAX); act < acts; act += 1) {
    const at = clock + 1 + act;
    const check = random() < 0.75 ? "test" : "nightly";
    const result = random() < 0.5 ? passes(at, check) : fails(at, pick([["a"], ["a"], ["b"], ["a", "c"]]), check);
    const isLanding = random() < 0.45;
    if (isLanding) land(`m${branch.length + 1}`);
    const commit = isLanding ? branch.at(-1)! : pick(branch.slice(ACTS_MAX - BASE_HISTORY_COMMITS));
    if (isLanding && random() < 0.3) log.push(`${at}: ${commit.oid} lands`);
    else {
      commit.results.push(result);
      log.push(`${at}: ${runId(commit.oid, result)} ${result.isPass ? "passes" : `fails in ${result.tests.join(", ")}`}`);
    }
  }
}

const POLLS = 10;

describe("random histories", () => {
  const start = async (): Promise<void> => {
    land("m1", passes(-60), passes(-50, "nightly"));
    expect(await pollAndTell()).toEqual([]);
  };

  test.each(Array.from({ length: 30 }, (_, index) => index + 1))("seed %i: after each poll the stretches and the lines are the model's", async (seed) => {
    const random = randomOf(seed);
    const log: string[] = [];
    const models = Object.keys(WORKFLOWS).map((check) => new Model(check));
    await start();
    for (let turn = 0; turn < POLLS; turn += 1) {
      goOn(random, log);
      const lines = (await pollAndTell()).sort();
      const expected = models.flatMap((model) => model.hears()).sort();
      log.push(`  told: ${lines.join("; ")}`);
      const state = `seed ${seed}\n${log.join("\n")}`;
      expect({ state, lines, stretches: recordedStretches() }).toEqual({ state, lines: expected, stretches: modelStretches() });
    }
  });

  test.each(Array.from({ length: 24 }, (_, index) => index + 2001))("seed %i: with lost rows, long runs of passing commits and a check that is gone for a while, the lines are the model's", async (seed) => {
    const random = randomOf(seed);
    const log: string[] = [];
    const models = Object.keys(WORKFLOWS).map((check) => new Model(check));
    await start();
    for (let turn = 0; turn < POLLS; turn += 1) {
      const kind = random();
      // Those left over of a long run are read by the polls after it, so nothing else happens until then.
      const count = kind < 0.15 ? 11 + Math.floor(random() * 30) : kind < 0.25 ? BASE_HISTORY_COMMITS : 0;
      const check = random() < 0.5 ? "test" : "nightly";
      if (count === 0) goOn(random, log);
      else {
        landPasses(count, clock + 1, check);
        log.push(`${count} commits up to ${branch.at(-1)!.oid} pass ${check}`);
      }
      if (random() < 0.4) {
        forget();
        // With no failure held the branch is read again only with a poll's batched ask.
        pullChangedAt = clock + 1;
        loseRow(random() < 0.5 ? null : "{");
        log.push("  the row is lost");
      }
      const lines: string[] = [];
      for (let polls = 0; polls < (count === 0 && branch.length <= 10 ? 1 : 7); polls += 1) lines.push(...(await pollAndTell()));
      const expected = models.flatMap((model) => model.hears()).sort();
      log.push(`  told: ${lines.join("; ")}`);
      const state = `seed ${seed}\n${log.join("\n")}`;
      expect({ state, wrong: wrongLines(lines) }).toEqual({ state, wrong: [] });
      expect({ state, lines: lines.sort(), stretches: recordedStretches() }).toEqual({ state, lines: expected, stretches: modelStretches() });
    }
  });

  // The last seeds end on a quiet run of failures: after a pass that was told, with nothing told, and told before it was quiet.
  test.each([...Array.from({ length: 12 }, (_, index) => index + 1001), 1016, 1026, 1034, 1061, 1076])("seed %i: with refused reads and turns left out, all is right once the remote answers", async (seed) => {
    const random = randomOf(seed);
    const log: string[] = [];
    const lines: string[] = [];
    const hear = (): void => {
      const heard = told();
      lines.push(...heard);
      log.push(`  told: ${heard.join("; ")}`);
    };
    const most = random() < 0.5 ? 2 : 10;
    isRefused = (commits) => commits.length > most || random() < 0.3;
    await start();
    for (let turn = 0; turn < POLLS; turn += 1) {
      goOn(random, log);
      await poll();
      if (random() < 0.7) hear();
    }
    isRefused = () => false;
    // A poll reads one commit whose read failed before.
    for (let turn = 0; turn < 10; turn += 1) {
      await poll(24 * 60);
      hear();
    }
    const state = `seed ${seed}\n${log.join("\n")}`;
    expect({ state, stretches: recordedStretches() }).toEqual({ state, stretches: modelStretches() });
    const failures = lines.filter((line) => line.startsWith("fails: "));
    expect({ state, twice: failures.filter((line, index) => failures.indexOf(line) !== index) }).toEqual({ state, twice: [] });
    for (const check of Object.keys(WORKFLOWS)) {
      const last = lines.findLast((line) => line.includes(`${check} `));
      const red = stretchesOf(check).find(({ pass }) => pass === null);
      const isToldRed = last?.startsWith("fails: ") ?? false;
      if (red !== undefined && isQuiet(check, red)) {
        // It may have been told before its failed tests were read, and stays told then; else the last word is a pass between the last failure told and it.
        const results = inOrder(check);
        const toldAt = results.findIndex(({ id }) => `fails: ${id}` === failures.findLast((line) => line.includes(` ${check} `)));
        const between = results.slice(toldAt, results.findIndex(({ id }) => id === red.failures[0]!.id)).filter(({ isPass }) => isPass);
        const mayBeLast: (string | undefined)[] = toldAt === -1 ? [undefined] : red.failures.some(({ id }) => id === results[toldAt]!.id) ? [`fails: ${results[toldAt]!.id}`] : between.map(({ commit }) => `${check} passes on ${commit}`);
        expect({ state, check, last, isRight: mayBeLast.includes(last) }).toEqual({ state, check, last, isRight: true });
        continue;
      }
      expect({ state, check, isToldRed }).toEqual({ state, check, isToldRed: red !== undefined });
    }
  });
});
