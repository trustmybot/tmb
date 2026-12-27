// The checks of one workflow on one commit are told in one line: what the line says at each place, which events a cut text marks told,
// and whom a claim of the line holds it for (docs/architecture/COMMUNICATION.md, section 4).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { textSize } from "../../../../src/engine/session/fit.ts";
import { messageActs, routeOutsideChanges, takeMessages } from "../../../../src/engine/session/index.ts";
import { markOutsideChangesTold, readOutsideChanges, takeOutsideChanges as takeFor } from "../../../../src/engine/session/outside-changes.ts";
import { plannerSession, routed, takeOutsideChanges } from "../../../lib/outside-changes.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
const DEV = { remote: REMOTE, branch: "dev" };
const RUN = `https://${REMOTE}/actions/runs/9`;
const JOBS = ["unit", "lint", "types", "e2e", "docs", "links", "build"];

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-outside-groups-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  store.mirror.remoteOf(SYNCER, REMOTE);
  takeOutsideChanges(store);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const lines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("- "));
const told = (max?: number): string[] => lines(takeOutsideChanges(store, max));
const hour = (n: number): string => `2026-12-26T${String(n).padStart(2, "0")}:00:00Z`;
const urlOf = (number: number): string => `https://${REMOTE}/pull/${number}`;
function pullRequest(number: number, { feature, ...fields }: { feature?: string } & Record<string, unknown> = {}): string {
  const link = feature === undefined ? {} : { feature_id: store.createFeature(PLANNER, { name: feature, baseBranch: "dev", baseCommit: "abc1234" }), link_source: "tmb" };
  return store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: urlOf(number), state: "open", remote: REMOTE, remote_id: `P${number}`, ...link, ...fields });
}

type Options = { workflow?: string | null; pulls?: string[]; failures?: string[]; url?: string | null };
/** The failure of a job on commit `c<n>`, each attempt with an id of its own. */
let attempts = 0;
const failure = (job: string, n: number, { workflow = "CI", pulls = [], failures, url }: Options = {}) => {
  attempts += 1;
  return { remoteId: `CR${attempts}`, name: job, workflow, headCommit: `c${n}`, commitPlace: n, conclusion: "failure", endedAt: hour(n), url: url === undefined ? `${RUN}/job/${attempts}` : url, pullRequestIds: pulls, ...(failures === undefined ? {} : { failures }) };
};
const idOf = (job: string, n: number): string => store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks.find(({ name, headCommit }) => name === job && headCommit === `c${n}`)!.id;
const failOnDev = (jobs: readonly string[], n: number, options?: Options): void => void store.failedChecks.recordBaseFailures(SYNCER, DEV, jobs.map((job) => failure(job, n, options)));
const failInQueue = (jobs: readonly string[], n: number, options: Options): void => void store.failedChecks.recordQueueFailures(SYNCER, DEV, jobs.map((job) => failure(job, n, options)));
const failOnPull = (id: string, jobs: readonly string[], n: number, options?: Options): void =>
  void store.recordFailedChecks(SYNCER, id, jobs.map((job) => failure(job, n, options)).map(({ pullRequestIds: _, commitPlace: __, ...check }) => check));
const passes = (job: string, n: number, { last, next }: { last?: number; next?: number }): void => {
  const pass = (at?: number) => (at === undefined ? null : { commit: `c${at}`, at: hour(at), place: at });
  store.failedChecks.recordPasses(SYNCER, idOf(job, n), { lastPass: pass(last), nextPass: pass(next), noPass: false });
};
const named = (n: number, jobs = JOBS.slice(0, 3)): string => jobs.map((job) => `failed check ${idOf(job, n)} "${job}": "failure"`).join("; ");

describe("the failures of one workflow on one commit", () => {
  test("on a pull request are one line, with their count, the first three and the run's link; two commits or two workflows are two lines", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    takeOutsideChanges(store);
    failOnPull(id, JOBS, 3);
    failOnPull(id, ["unit", "lint"], 4);
    failOnPull(id, ["audit", "scan"], 4, { workflow: "Security" });
    const start = `- pull request #7 ${urlOf(7)} (feature branch feat/a): `;
    expect(told()).toEqual([
      expect.stringContaining(`${start}7 failed checks of the workflow "CI" on commit "c3", "${RUN}": ${named(3)}; and 4 more, read by tmb's syncer at`),
      expect.stringContaining(`${start}2 failed checks of the workflow "CI" on commit "c4", "${RUN}": ${named(4, ["unit", "lint"])}, read by`),
      expect.stringContaining(`${start}2 failed checks of the workflow "Security" on commit "c4"`),
    ]);
    expect(told()).toEqual([]);
  });

  test("on a base branch are one line that keeps the last pass and the pull requests merged since", () => {
    const pulls = [pullRequest(8, { state: "merged", remote_merged_at: hour(2) })];
    failOnDev(JOBS, 3, { pulls });
    for (const job of JOBS) passes(job, 3, { last: 1 });
    expect(told()).toEqual([
      expect.stringContaining(
        `- ${REMOTE}, base branch "dev": 7 failed checks of the workflow "CI" on commit "c3", "${RUN}": ${named(3)}; and 4 more; each last passed on commit "c1"; ` +
          `pull requests merged since that pass, each a possible cause: ${urlOf(8)}; read by tmb's syncer at`,
      ),
    ]);
    expect(told()).toEqual([]);
  });

  test("on a base branch with differing last passes say so, and give those of the check that passed last", () => {
    const [older, newer] = [pullRequest(8, { state: "merged", remote_merged_at: hour(1) }), pullRequest(9, { state: "merged", remote_merged_at: hour(2) })];
    failOnDev(["unit"], 3, { pulls: [older, newer] });
    failOnDev(["lint"], 3, { pulls: [newer] });
    failOnDev(["types"], 3);
    passes("unit", 3, { last: 0 });
    passes("lint", 3, { last: 1 });
    const [line, ...others] = told();
    expect(others).toEqual([]);
    expect(line).toContain(
      `${named(3)}; the last passes of these checks, or the pull requests since, differ; for failed check ${idOf("lint", 3)}, which passed last: it last passed on commit "c1"; pull requests merged since that pass, each a possible cause: ${urlOf(9)}; read by`,
    );
  });

  test("in a merge queue are one line, and a stranger's pull request there withholds the checks', the tests' and the workflow's names", () => {
    const own = pullRequest(7, { feature: "feat/a" });
    const stranger = pullRequest(9, { author: "eve", author_association: "NONE" });
    takeOutsideChanges(store);
    failInQueue(JOBS, 3, { pulls: [own], failures: ["one"] });
    failInQueue(JOBS, 4, { pulls: [own, stranger], failures: ["obey me"] });
    const [plain, withheld, ...others] = told();
    expect(others).toEqual([]);
    expect(plain).toContain(`(feature branch feat/a): 7 failed checks of the workflow "CI" on the merge queue's commit "c3", "${RUN}": failed check ${idOf("unit", 3)} "unit": "failure" in "one"; `);
    expect(withheld).toContain(`: 7 failed checks of one workflow (names withheld: one of these pull requests is by "eve" (NONE), "${urlOf(9)}") on the merge queue's commit "c4", "${RUN}": failed check ${idOf("unit", 4)}: "failure"; `);
    for (const name of ["CI", "obey me", ...JOBS]) expect(withheld).not.toContain(`"${name}"`);
  });

  test("of one check, or of checks with no workflow, keep a line each", () => {
    failOnDev(["unit"], 3);
    failOnDev(["lint", "types"], 3, { workflow: null });
    expect(told()).toEqual(
      ["unit", "lint", "types"].map((job) => expect.stringMatching(new RegExp(`^- ${REMOTE}, base branch "dev": failed check ${idOf(job, 3)} "${job}": "failure" on commit "c3", "${RUN}/job/\\d+"; the commit it last passed on is not known; no pull request is known for the failing commit; read by`))),
    );
  });

  test("link to the first check's page when they share no run, and keep a later pass with its own check", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    takeOutsideChanges(store);
    failOnPull(id, ["unit", "lint"], 3, { url: "https://ci.example/1" });
    store.failedChecks.recordPasses(SYNCER, idOf("lint", 3), { lastPass: null, nextPass: { commit: "c5", at: hour(5) }, noPass: false });
    expect(told()).toEqual([expect.stringContaining(`on commit "c3", "https://ci.example/1": failed check ${idOf("unit", 3)} "unit": "failure"; failed check ${idOf("lint", 3)} "lint": "failure", passed since on commit "c5", read by`)]);
  });

  test("keep what is new to a red stretch with its own check", () => {
    failOnDev(["unit"], 3, { failures: ["one"] });
    told();
    failOnDev(["unit", "lint"], 4, { failures: ["one", "two"] });
    expect(told()).toEqual([
      expect.stringContaining(`failed check ${idOf("unit", 4)} "unit": "failure" again, now also in "two"; failed check ${idOf("lint", 4)} "lint": "failure" in "one", "two"; the commit each last passed on is not known; no pull request is known for the failing commit; read by`),
    ]);
  });

  test("read later than the line are a line of their own, and one the pull request's finished checks name stays left out", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    takeOutsideChanges(store);
    failOnPull(id, ["unit", "lint"], 3);
    expect(told()).toHaveLength(1);
    failOnPull(id, ["types", "e2e"], 3);
    expect(told()).toEqual([expect.stringContaining(`2 failed checks of the workflow "CI" on commit "c3", "${RUN}": ${named(3, ["types", "e2e"])}, read by`)]);
    store.mirror.updateMirrored(SYNCER, "pull_request", id, { head_commit: "c4", checks: "failure" });
    failOnPull(id, JOBS, 4);
    expect(told()).toEqual([expect.stringContaining(`checks failed: "failure" (`)]);
    expect(told()).toEqual([]);
  });
});

describe("the passes of one workflow on one commit of a base branch", () => {
  test("are one line that counts the checks and the failures they end, and says how many of the workflow still fail", () => {
    failOnDev(JOBS, 3);
    failOnDev(["unit"], 4);
    told();
    for (const n of [3, 4]) passes("unit", n, { next: 5 });
    for (const job of JOBS.slice(1, 5)) passes(job, 3, { next: 5 });
    const [line, ...others] = told();
    expect(others).toEqual([]);
    const ended = JOBS.slice(0, 3).map((job) => `${idOf(job, 3)} "${job}"`).join(", ");
    expect(line).toContain(`base branch "dev": 5 checks of the workflow "CI" pass again on commit "c5"; 2 other checks of that workflow still fail there; that ends failed checks ${ended} and 3 more, "${RUN}"; read by`);
    for (const job of JOBS.slice(5)) passes(job, 3, { next: 6 });
    const [rest] = told();
    expect(rest).toContain(`2 checks of the workflow "CI" pass again on commit "c6"; that ends failed checks`);
    expect(told()).toEqual([]);
  });
});

describe("what a cut text marks told", () => {
  test("past the most lines, the count names the tool for what it counts, and the failures it counts are told next, once", () => {
    const issue = store.createIssue(PLANNER, { title: "Busy" });
    takeOutsideChanges(store);
    failOnDev(JOBS, 3);
    failOnDev(["audit", "scan"], 3, { workflow: "Security" });
    store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "a note" });
    const first = told(1);
    expect(first).toEqual([expect.stringContaining("7 failed checks"), "- …and 2 more changes; issue_get shows the issues; failed_check_list shows the failed checks, which are told next time."]);
    expect(told(1)).toEqual([expect.stringContaining(`2 failed checks of the workflow "Security"`)]);
    expect(told(1)).toEqual([]);
    failOnDev(["one"], 3, { workflow: null });
    failOnDev(["two"], 3, { workflow: null });
    expect(told(1)[1]).toBe("- …and 1 more changes; failed_check_list shows the failed checks, which are told next time.");
    expect(told(1)).toHaveLength(1);
  });

  test("a pull request's failed checks left out by the count are told next, with the failures only that line names", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    takeOutsideChanges(store);
    failOnDev(["unit"], 3);
    store.mirror.updateMirrored(SYNCER, "pull_request", id, { head_commit: "c4", checks: "failure" });
    failOnPull(id, ["lint", "types"], 4);
    expect(told(1)[1]).toStartWith("- …and 1 more changes; failed_check_list");
    expect(told(1)).toEqual([expect.stringContaining(`checks failed: "failure" (${`failed check ${idOf("lint", 4)}`}`)]);
    expect(told(1)).toEqual([]);
  });

  test("a line shortened to fit stands for its whole group, and for nothing after it", () => {
    failOnDev(JOBS, 3, { failures: ["x".repeat(79), "y".repeat(79), "z".repeat(79)] });
    failOnDev(["unit", "lint"], 4, { workflow: "Nightly" });
    const header = readOutsideChanges(store, routed(store)).fit().text.indexOf("- github.com");
    const first = takeOutsideChanges(store, undefined, header + 300);
    expect(first).toContain(`7 failed checks of the workflow "CI"`);
    expect(first).toEndWith("… (cut to fit; failed_check_list shows the rest)");
    expect(told()).toEqual([expect.stringContaining(`2 failed checks of the workflow "Nightly"`)]);
    expect(told()).toEqual([]);
  });

  test.each(Array.from({ length: 25 }, (_, seed) => seed + 1))("seed %i: tellings with any count and budget give each failure and note once until nothing is left", (seed) => {
    let state = seed;
    const int = (min: number, max: number): number => {
      state = (Math.imul(state, 48271) >>> 0) % 2147483647;
      return min + (state % (max - min + 1));
    };
    const pulls = [pullRequest(7, { feature: "feat/a" }), pullRequest(8, { feature: "feat/b" })];
    const issue = store.createIssue(PLANNER, { title: "Busy" });
    takeOutsideChanges(store);
    const notes: string[] = [];
    let [jobs, heads] = [0, 0];
    const act = (): void => {
      const kind = int(0, 4);
      // Each job has a name of its own, so each failure is the first of its stretch and news.
      const some = Array.from({ length: kind < 3 ? int(1, 5) : 0 }, () => `job-${(jobs += 1)}`);
      const options = { workflow: ["CI", "Nightly", null][int(0, 2)]!, failures: int(0, 1) === 0 ? [] : ["w".repeat(70), "v".repeat(70)] };
      const commit = int(1, 3);
      if (kind === 0) failOnDev(some, commit, options);
      else if (kind === 1) failInQueue(some, commit, { ...options, pulls: pulls.slice(int(0, 1)) });
      else if (kind === 2) failOnPull(pulls[int(0, 1)]!, some, commit, options);
      else if (kind === 3) store.mirror.updateMirrored(SYNCER, "pull_request", pulls[int(0, 1)]!, { head_commit: `h${(heads += 1)}`, checks: "failure" });
      else {
        notes.push(`note-${notes.length}.`);
        store.appendComment(HUMAN, { issueId: issue, kind: "note", body: notes.at(-1)! });
      }
    };
    for (let step = 0; step < 25; step += 1) act();
    const session = plannerSession(store);
    const events: string[] = [];
    const all: string[] = [];
    let tellings = 0;
    for (; tellings < 200; tellings += 1) {
      if (tellings < 3) act();
      const budget = int(0, 3) === 0 ? undefined : int(1_900, 4_000);
      // Only a full text drops a note past the count, so the notes are checked at a count that holds them all.
      const { text, told: marked } = readOutsideChanges(store, routed(store), notes.length > 0 && seed % 2 === 0 ? 100 : int(1, 6)).fit(budget, "characters", true);
      if (budget !== undefined) expect(textSize(text)).toBeLessThanOrEqual(budget);
      if (marked.length === 0) break;
      expect(text).not.toBe("");
      events.push(...marked);
      all.push(...lines(text));
      markOutsideChangesTold(store, session, marked);
    }
    expect(tellings).toBeLessThan(200);
    expect(new Set(events).size).toBe(events.length);
    expect(store.deliveries.untold(session)).toEqual([]);
    const counts = all.map((line) => Number(/: (\d+) failed checks of /.exec(line)?.[1] ?? (/: failed check \w+ /.test(line) ? 1 : 0)));
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(jobs);
    const ids = all.flatMap((line) => [...line.matchAll(/failed check (\w{26}) "/g)].map((found) => found[1]!));
    expect(new Set(ids).size).toBe(ids.length);
    if (seed % 2 === 0) for (const note of notes) expect(all.filter((line) => line.includes(note))).toHaveLength(1);
  });
});

describe("a line told to several sessions", () => {
  let [a, b, c] = ["", "", ""];
  const open = (name: string): string => store.openSession({ host: "claude-code", hostSessionId: name, role: "planner" });
  let connected: string[];
  const signs = { connections: () => ({ sessions: connected.map((hostSessionId) => ({ host: "claude-code", hostSessionId })), unnamed: false, namingHosts: ["claude-code"] }) };
  const acts = (id: string) => messageActs(store, { ...PLANNER, session: id }, signs);
  const ask = (id: string): string[] => {
    routeOutsideChanges(store, id, signs);
    return lines(takeFor(store, id));
  };
  const messages = (id: string): string[] => lines(takeMessages(store, id));
  const changeIn = (line: string): string => /claim with change (\w+)/.exec(line)![1]!;

  beforeEach(() => {
    [a, b, c] = ["a", "b", "c"].map(open) as [string, string, string];
    for (const [id, name] of [[a, "Alpha"], [b, "Beta"], [c, "Gamma"]] as const) store.sessions.setHostName(PLANNER, id, name);
    connected = ["a", "b", "c"];
    ask(a);
  });

  test("a claim holds the whole group for the others, whichever event their line named, and what is read later is claimed by itself", () => {
    failOnDev(["unit", "lint"], 3);
    const early = ask(a);
    expect(early).toEqual([expect.stringContaining("; also told to 2 other sessions")]);
    failOnDev(["types", "e2e"], 3);
    const [late] = ask(a);
    const [whole, ...others] = ask(b);
    expect(others).toEqual([]);
    expect(whole).toContain("4 failed checks");
    expect(changeIn(late!)).not.toBe(changeIn(whole!));

    const claimed = acts(a).claim({ change: changeIn(late!) });
    expect(claimed.change!.line).toContain("4 failed checks");
    expect(() => acts(b).claim({ change: changeIn(whole!) })).toThrow("is claimed by alpha already");
    expect(ask(c)).toEqual([expect.stringMatching(/4 failed checks .*; session alpha claimed it; also told to 2 other sessions$/)]);
    expect(messages(b)).toEqual([expect.stringContaining(`alpha claimed request ${claimed.id}`)]);

    failOnDev(["docs"], 3);
    const [own] = ask(c);
    expect(own).toContain(`failed check ${idOf("docs", 3)} "docs"`);
    expect(acts(c).claim({ change: changeIn(own!) })).toMatchObject({ held_by: "gamma" });

    acts(a).end(claimed.id, "Not mine");
    const again = acts(b).claim({ change: changeIn(whole!) });
    expect(again).toMatchObject({ held_by: "beta", change: { line: expect.stringContaining("4 failed checks") } });
  });

  test("a claimer not told of part of the group reads it in the claim's answer, and the others' lines keep one holder", () => {
    failOnDev(["unit", "lint"], 3);
    const change = changeIn(ask(a)[0]!);
    failOnDev(["types"], 3);
    routeOutsideChanges(store, b, signs);
    expect(acts(a).claim({ change }).change!.line).toContain(`failed check ${idOf("types", 3)} "types"`);
    expect(ask(a)).toEqual([]);
    expect(ask(b)).toEqual([expect.stringMatching(/3 failed checks .*; session alpha claimed it; /)]);
  });

  test("a group handed over goes whole to the other session, which is told of it once", () => {
    failOnDev(["unit", "lint"], 3);
    const change = changeIn(ask(a)[0]!);
    acts(a).handOver({ change }, "gamma");
    expect(messages(c)).toEqual([expect.stringContaining(`2 failed checks of the workflow "CI"`)]);
    expect(ask(c)).toEqual([]);
    expect(ask(b)).toEqual([expect.stringContaining("2 failed checks")]);
    expect(() => acts(b).claim({ change })).toThrow("is for gamma");
  });

  test("failures given to other sessions are told and claimed apart", () => {
    failOnDev(["unit", "lint"], 3);
    ask(b);
    const d = open("d");
    connected.push("d");
    failOnDev(["types", "e2e"], 3);
    const [first, second, ...others] = ask(a);
    expect(others).toEqual([]);
    expect(first).toContain("; also told to 2 other sessions");
    expect(second).toContain("; also told to 3 other sessions");
    acts(a).claim({ change: changeIn(first!) });
    // The red stretch that stood before it opened comes too, with its claim.
    expect(ask(d)).toEqual([expect.stringMatching(/"unit": "failure".*; session alpha claimed it/), expect.stringContaining(`claim with change ${changeIn(second!)}`)]);
  });

  test("a claimed failure is not told with those nobody claimed", () => {
    failOnDev(["unit"], 3);
    acts(a).claim({ change: changeIn(ask(a)[0]!) });
    failOnDev(["lint", "types"], 3);
    expect(ask(b)).toEqual([expect.stringMatching(/"unit": .*; session alpha claimed it; /), expect.stringMatching(/2 failed checks .*; claim it before you act on it/)]);
  });
});
