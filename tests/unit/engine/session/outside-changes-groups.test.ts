// The checks of one workflow on one commit are told in one line: what the line says at each place, which events a cut text marks told,
// and whom a claim of the line holds it for (docs/architecture/COMMUNICATION.md, section 4).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { textSize } from "../../../../src/engine/session/fit.ts";
import { messageActs, routeOutsideChanges, takeMessages } from "../../../../src/engine/session/index.ts";
import { markOutsideChangesTold, readOutsideChanges, takeOutsideChanges as takeFor } from "../../../../src/engine/session/outside-changes.ts";
import { plannerSession, routed, takeOutsideChanges } from "../../../lib/outside-changes.ts";
import { randomFrom } from "../../../lib/random.ts";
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
function pullRequest(number: number, { feature, startedBy, ...fields }: { feature?: string; startedBy?: string } & Record<string, unknown> = {}): string {
  const link = feature === undefined ? {} : { feature_id: store.createFeature(startedBy === undefined ? PLANNER : { ...PLANNER, session: startedBy }, { name: feature, baseBranch: "dev", baseCommit: "abc1234" }), link_source: "tmb" };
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

  test("on a base branch say once for how many of them no failed test could be read, counting those the line does not name", () => {
    const said = (which: string): string => `; tmb could not read which tests failed, if any, for ${which} checks, so a later failure may go untold while this branch stays red; `;
    failOnDev(["unit"], 3, { failures: ["one"] });
    failOnDev(["lint"], 3);
    failOnDev(["types", "e2e", "docs"], 3, { failures: [] });
    failOnDev(["unit", "lint"], 4, { workflow: "Nightly", failures: [] });
    const [some, all, ...others] = told();
    expect(others).toEqual([]);
    expect(some).toContain(`; and 2 more${said("3 of these 5")}`);
    expect(all).toContain(said("any of these"));
    for (const line of [some, all]) expect(line!.split("could not read")).toHaveLength(2);
  });

  test("on a pull request with no names read say nothing of it", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    takeOutsideChanges(store);
    failOnPull(id, ["unit", "lint"], 3, { failures: [] });
    expect(told()).toEqual([expect.not.stringContaining("could not read")]);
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

describe("the checks of one workflow that no longer run on a base branch", () => {
  test("are one line, apart from the failures on that commit", () => {
    failOnDev(["unit", "lint", "types"], 3);
    told();
    for (const job of ["unit", "lint"]) store.failedChecks.endWithoutPass(SYNCER, [idOf(job, 3)]);
    failOnDev(["docs"], 3);
    expect(told()).toEqual([
      expect.stringContaining(`base branch "dev": 2 checks of the workflow "CI" have not run on the commits read after their last failures, at least 10, and no pass was seen; 2 other checks of that workflow still fail there; that ends failed checks ${idOf("unit", 3)} "unit", ${idOf("lint", 3)} "lint", "${RUN}"; read by`),
      expect.stringContaining(`failed check ${idOf("docs", 3)} "docs"`),
    ]);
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

  test("a grouped failure cannot bypass an intervening check result on the same pull request", () => {
    const pr = pullRequest(7, { feature: "feat/a" });
    const oversized = pullRequest(8, { feature: "feat/large", url: `https://github.com/o/${"long".repeat(300)}/pull/8` });
    takeOutsideChanges(store);
    store.mirror.updateMirrored(SYNCER, "pull_request", oversized, { checks: "failure" });
    failOnPull(pr, ["unit"], 3);
    store.mirror.updateMirrored(SYNCER, "pull_request", pr, { checks: "success" });
    failOnPull(pr, ["lint"], 3);
    const issue = store.createIssue(HUMAN, { title: "Local follow-up" });

    const session = routed(store);
    const full = readOutsideChanges(store, session).fit();
    const [header, oversizedLine, group, passed] = full.text.split("\n- ");
    expect(oversizedLine).toContain("checks failed");
    expect(group).toContain("2 failed checks");
    expect(passed).toContain("checks passed");
    const budget = textSize(`${header}\n- ${group}`, "bytes");
    const first = takeOutsideChanges(store, undefined, budget, "bytes", true);
    expect(lines(first)).toEqual([expect.stringContaining(issue)]);
    expect(takeOutsideChanges(store, undefined, budget, "bytes", true)).toBe("");

    const remaining = readOutsideChanges(store, session).fit();
    expect(remaining.told).toEqual(full.told.slice(0, -1));
    expect(takeOutsideChanges(store)).toBe(remaining.text);
    expect(takeOutsideChanges(store)).toBe("");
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

  test("a shortened shared notice keeps the claim instruction and its event ID", () => {
    failOnDev(JOBS, 3, { failures: ["x".repeat(79), "y".repeat(79), "z".repeat(79)] });
    routeOutsideChanges(store, a, signs);
    const plan = readOutsideChanges(store, a);
    const { text: full, told } = plan.fit();
    const header = textSize(full.slice(0, full.indexOf("\n- ") + 1), "bytes");
    const tooTight = plan.fit(header + 200, "bytes", true);
    expect(tooTight).toEqual({ text: "", told: [] });
    markOutsideChangesTold(store, a, tooTight.told);
    expect(readOutsideChanges(store, a).fit().told).toEqual(told);

    const budget = header + 400;
    const shortened = takeFor(store, a, undefined, budget, "bytes");
    expect(textSize(shortened, "bytes")).toBeLessThanOrEqual(budget);
    expect(shortened).toContain("cut to fit");
    expect(changeIn(shortened)).toBe(changeIn(full));
    expect(shortened).toContain("also told to 2 other sessions");
    expect(acts(a).claim({ change: changeIn(shortened) }).change!.line).toContain(`failed check ${idOf("unit", 3)} "unit"`);
    expect(readOutsideChanges(store, a).fit()).toEqual({ text: "", told: [] });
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

  /** Opens a fourth session, in the middle of what the others are told. */
  const openLate = (name: string, shown: string): string => {
    const id = open(name);
    store.sessions.setHostName(PLANNER, id, shown);
    connected.push(name);
    return id;
  };
  const refusesAll = (sessions: readonly string[], changes: readonly string[], holder: string): void => {
    for (const session of sessions) for (const change of changes) expect(() => acts(session).claim({ change })).toThrow(`is claimed by ${holder} already`);
  };
  const eventOf = (job: string, n: number): string => store.history(idOf(job, n))[0]!.id;

  test("a claim holds the whole group also when a session that opened since was given one check of it", () => {
    failOnDev(["unit", "lint"], 3);
    const [line] = ask(a);
    passes("unit", 3, { next: 4 });
    const d = openLate("d", "Delta");
    const [part, ...others] = ask(d);
    expect(others).toEqual([]);
    expect(part).toContain(`failed check ${idOf("lint", 3)} "lint": "failure"`);
    expect(part).not.toContain(`"unit"`);
    const claimed = acts(a).claim({ change: changeIn(line!) });
    expect(claimed.change!.line).toContain("2 failed checks");
    refusesAll([b, c, d], [eventOf("unit", 3), eventOf("lint", 3), changeIn(part!)], "alpha");
    expect(messages(d)).toEqual([expect.stringContaining(`alpha claimed request ${claimed.id}`)]);
    expect(ask(b)[0]).toMatch(/2 failed checks .*; session alpha claimed it; also told to 3 other sessions$/);
  });

  test("a claim holds the whole group also when a session that opened since was given an older failure of one of its checks", () => {
    failOnDev(["lint"], 2, { failures: ["one"] });
    ask(a);
    failOnDev(["lint", "unit"], 3, { failures: ["one", "two"] });
    const [line] = ask(a);
    expect(line).toContain("2 failed checks");
    const d = openLate("d", "Delta");
    const given = ask(d);
    expect(given).toEqual([expect.stringContaining(`failed check ${idOf("lint", 2)} `), expect.stringContaining(`failed check ${idOf("unit", 3)} `)]);
    acts(a).claim({ change: changeIn(line!) });
    refusesAll([b, c, d], [eventOf("lint", 3), eventOf("unit", 3)], "alpha");
    // The older commit is another group.
    expect(acts(d).claim({ change: changeIn(given[0]!) })).toMatchObject({ held_by: "delta" });
    expect(ask(b)).toEqual([expect.stringMatching(/commit "c2".*; session delta claimed it/), expect.stringMatching(/2 failed checks .*; session alpha claimed it; also told to 3 other sessions$/)]);
  });

  test("a claimer given a part of the group holds all of it, reads it in the answer, and is not told of the rest again", () => {
    failOnDev(["unit", "lint"], 3);
    const change = changeIn(ask(a)[0]!);
    passes("unit", 3, { next: 4 });
    const d = openLate("d", "Delta");
    const claimed = acts(d).claim({ change: changeIn(ask(d)[0]!) });
    for (const text of ["2 failed checks", idOf("unit", 3), idOf("lint", 3)]) expect(claimed.change!.line).toContain(text);
    refusesAll([a, b, c], [change, eventOf("lint", 3)], "delta");
    expect(ask(d)).toEqual([]);
  });

  test("a claimer reads the names of all sessions that were given any check of the group", () => {
    failOnDev(["unit"], 3);
    connected = ["a", "b"];
    ask(a);
    connected = ["a", "b", "c"];
    failOnDev(["lint"], 3);
    ask(b);
    expect(acts(a).claim({ change: eventOf("unit", 3) }).note).toContain("which went to beta, gamma too");
  });

  test("a check that only a session now closed was given is offered to nobody once a claim holds it", () => {
    connected = ["c"];
    failOnDev(["unit"], 3);
    routeOutsideChanges(store, c, signs);
    connected = ["a", "c"];
    failOnDev(["lint"], 3);
    const claimed = acts(a).claim({ change: changeIn(ask(a)[0]!) });
    expect(claimed.change!.line).toContain("2 failed checks");
    connected = ["a", "b"];
    expect(ask(a)).toEqual([]);
    expect(ask(b)).toEqual([expect.stringMatching(/2 failed checks .*; session alpha claimed it/)]);
  });

  test("a group that a session opened in the middle of is one line, which counts each session once", () => {
    failOnDev(["unit", "lint"], 3);
    ask(b);
    const d = openLate("d", "Delta");
    failOnDev(["types", "e2e"], 3);
    const [line, ...others] = ask(a);
    expect(others).toEqual([]);
    expect(line).toMatch(/4 failed checks .*; claim it before you act on it: \S+ claim with change \w+; also told to 3 other sessions$/);
    acts(a).claim({ change: changeIn(line!) });
    expect(ask(d)).toEqual([expect.stringMatching(/4 failed checks .*; session alpha claimed it; also told to 3 other sessions$/)]);
  });

  test.each(Array.from({ length: 80 }, (_, seed) => seed + 1))("seed %i: whoever opens, claims, hands over or ends, and whatever fails late or is tied to more pull requests in a merge queue, no check has two holders", (seed) => {
    const random = randomFrom(seed);
    const isInQueue = seed > 40;
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const nameOf = new Map([[a, "alpha"], [b, "beta"], [c, "gamma"]]);
    const later = ["Delta", "Epsilon", "Zeta"];
    const pulls = isInQueue ? [a, b, c].map((startedBy, at) => pullRequest(7 + at, { feature: `feat/${at}`, startedBy })) : [];
    /** Each failure by its record id: its group by workflow and commit, and the pull requests tied to it now. */
    const failures = new Map<string, { group: string; job: string; pulls: string[] }>();
    /** The failures each session was told of, by the events it was given of them. */
    const known = new Map<string, string[]>();
    let claims: { request: string; holder: string; covers: string[] }[] = [];
    const claimOf = (id: string) => claims.find(({ covers }) => covers.includes(id));
    const failuresIn = (line: string): string[] => [...line.matchAll(/failed check (\w{26}) /g)].map((found) => found[1]!).sort();
    const failureOf = (event: string): string => store.eventsById([event])[0]!.recordId;
    const isGiven = (id: string): boolean => store.deliveries.ofEvents(store.history(id).map((event) => event.id)).some(({ rule }) => rule !== null);
    const groupOf = (id: string): string => JSON.stringify([failures.get(id)!.group, failures.get(id)!.pulls]);
    /** What a claim of this failure is to hold: all of its group that any session was given by now and no other request holds. */
    const heldWith = (id: string): string[] => [...failures.keys()].filter((each) => each === id || (groupOf(each) === groupOf(id) && isGiven(each) && claimOf(each) === undefined)).sort();
    const sleep = (): void => Bun.sleepSync(2);

    for (let step = 0; step < 45; step += 1) {
      const me = pick([...nameOf.keys()]);
      const kind = random();
      const change = pick(known.get(me) ?? []) ?? "";
      if (kind < 0.3) {
        const [job, commit, workflow] = [pick(["unit", "lint", "types"]), pick([3, 4]), pick(["CI", "CI", "Nightly"])];
        const group = `${workflow} c${commit}`;
        if (![...failures.values()].some((each) => each.group === group && each.job === job)) {
          const held = new Set(failures.keys());
          const tied = pulls.slice(0, 1 + Math.floor(random() * 2));
          const options = { workflow, failures: [`${group} ${job}`], pulls: tied, url: `https://${REMOTE}/actions/runs/${workflow === "CI" ? 9 : 10}/job/1` };
          if (isInQueue) failInQueue([job], commit, options);
          else failOnDev([job], commit, options);
          const id = store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks.find((each) => !held.has(each.id))!.id;
          failures.set(id, { group, job, pulls: tied });
        } else if (isInQueue) {
          const [id, held] = pick([...failures]);
          held.pulls = pulls.slice(0, Math.min(3, held.pulls.length + 1));
          store.failedChecks.setPullRequests(SYNCER, id, held.pulls);
        }
      } else if (kind < 0.35 && failures.size > 0) {
        store.failedChecks.recordPasses(SYNCER, pick([...failures.keys()]), { lastPass: null, nextPass: { commit: "c9", at: hour(9), ...(isInQueue ? {} : { place: 9 }) }, noPass: false });
      } else if (kind < 0.42 && later.length > 0) {
        const name = later.shift()!;
        nameOf.set(openLate(name, name), name.toLowerCase());
      } else if (kind < 0.7) {
        const told = ask(me).filter((line) => /failed check \w{26} "\w+": /.test(line));
        const seen = told.map((line) => {
          const claim = claimOf(failuresIn(line)[0]!);
          for (const id of failuresIn(line)) expect(claimOf(id)).toBe(claim);
          if (claim !== undefined) expect(line).toMatch(new RegExp(claim.holder === me ? "(; you claimed it|; handed to you)" : `(; |; handed to )session ${nameOf.get(claim.holder)}\\b`));
          else if (line.includes("claim with change")) expect(failuresIn(line)).toContain(failureOf(changeIn(line)));
          return `${groupOf(failuresIn(line)[0]!)} ${claim?.request}`;
        });
        expect(new Set(seen).size).toBe(seen.length);
        known.set(me, [...(known.get(me) ?? []), ...store.deliveries.ofEvents(told.flatMap(failuresIn).flatMap((id) => store.history(id)).filter(({ data }) => !("next_pass_commit" in data)).map(({ id }) => id)).filter((each) => each.sessionId === me && each.toldAt !== null).map(({ eventId }) => eventId)]);
      } else if (change !== "" && kind < 0.88) {
        const held = claimOf(failureOf(change));
        sleep();
        if (held !== undefined && held.holder !== me) expect(() => acts(me).claim({ change })).toThrow(nameOf.get(held.holder)!);
        else {
          const covers = held?.covers ?? heldWith(failureOf(change));
          const answer = acts(me).claim({ change });
          expect(failuresIn(answer.change!.line)).toEqual(covers);
          if (held === undefined) claims.push({ request: answer.id, holder: me, covers });
        }
        sleep();
      } else if (change !== "" && kind < 0.95) {
        const held = claimOf(failureOf(change));
        const target = pick([...nameOf.keys()].filter((id) => id !== me));
        sleep();
        if (held !== undefined && held.holder !== me) expect(() => acts(me).handOver({ change }, target)).toThrow();
        else {
          const covers = held?.covers ?? heldWith(failureOf(change));
          const answer = acts(me).handOver({ change }, target);
          expect(failuresIn(answer.change!.line)).toEqual(covers);
          if (held === undefined) claims.push({ request: answer.id, holder: target, covers });
          else held.holder = target;
        }
        sleep();
      } else {
        const own = claims.find(({ holder }) => holder === me);
        if (own !== undefined) {
          acts(me).end(own.request, "Not mine");
          claims = claims.filter((each) => each !== own);
        }
      }
      const requests = new Map([...nameOf.keys()].flatMap((id) => acts(id).list().requests).map((request) => [request.id, failuresIn(request.change!.line)]));
      expect({ step, requests: [...requests].sort() }).toEqual({ step, requests: claims.map(({ request, covers }) => [request, covers] as [string, string[]]).sort() });
      const events = [...requests.values()].flat();
      expect(new Set(events).size).toBe(events.length);
    }
  });

  describe("a failure in a merge queue that is tied to one more pull request after it was claimed", () => {
    let pulls: string[];
    const tie = (job: string, tied: readonly string[]): string => {
      store.failedChecks.setPullRequests(SYNCER, idOf(job, 3), tied);
      return store.history(idOf(job, 3)).at(-1)!.id;
    };

    beforeEach(() => {
      pulls = [a, b, c].map((startedBy, at) => pullRequest(7 + at, { feature: `feat/${at}`, startedBy }));
      ask(a);
    });

    test("is still the claimer's: the session of that pull request reads who holds it and its claim is refused, and another failure is claimed by itself", () => {
      failInQueue(["unit", "lint"], 3, { pulls: pulls.slice(0, 1) });
      ask(a);
      const claimed = acts(a).claim({ change: eventOf("lint", 3) });
      const change = tie("unit", pulls.slice(0, 2));
      expect(ask(b)).toEqual([expect.stringMatching(/pull request #8 .*"unit": "failure".*; session alpha claimed it/)]);
      refusesAll([b, c], [change, eventOf("unit", 3), eventOf("lint", 3)], "alpha");
      expect(acts(a).list().requests).toMatchObject([{ id: claimed.id, held_by: "alpha", change: { line: expect.stringMatching(/pull request #8 .*pull request #7 .*2 failed checks/) } }]);

      failInQueue(["types"], 3, { pulls: pulls.slice(0, 2) });
      expect(ask(b)).toEqual([expect.stringMatching(/"types": "failure".*; claim it before you act on it/)]);
      expect(acts(b).claim({ change: eventOf("types", 3) })).toMatchObject({ held_by: "beta", change: { line: expect.not.stringContaining(`"unit"`) } });
    });

    test("stays apart from a failure that had that pull request when the claim was made", () => {
      failInQueue(["unit"], 3, { pulls: pulls.slice(0, 1) });
      failInQueue(["lint"], 3, { pulls: pulls.slice(0, 2) });
      ask(b);
      expect(acts(a).claim({ change: eventOf("unit", 3) }).change!.line).not.toContain(`"lint"`);
      tie("unit", pulls.slice(0, 2));
      expect(acts(b).claim({ change: eventOf("lint", 3) })).toMatchObject({ held_by: "beta", change: { line: expect.not.stringContaining(`"unit"`) } });
    });

    test("is told to a holder that was handed it before it was told of it", () => {
      failInQueue(["unit"], 3, { pulls: pulls.slice(0, 1) });
      ask(a);
      acts(a).handOver({ change: eventOf("unit", 3) }, "beta");
      expect(messages(b)).toHaveLength(1);
      tie("unit", pulls.slice(0, 2));
      expect(ask(b)).toEqual([expect.stringMatching(/pull request #8 .*; handed to you/)]);
    });

    test.each(["created", "tied"])("can be claimed by its %s event once the claim ended undone, and the claim holds both", (by) => {
      failInQueue(["unit"], 3, { pulls: pulls.slice(0, 1) });
      ask(a);
      const claimed = acts(a).claim({ change: eventOf("unit", 3) });
      const change = tie("unit", pulls.slice(0, 2));
      ask(b);
      acts(a).end(claimed.id, "Not mine");
      expect(messages(b)).toEqual([expect.stringContaining(claimed.id)]);
      expect(acts(b).claim({ change: by === "tied" ? change : eventOf("unit", 3) })).toMatchObject({ held_by: "beta" });
      refusesAll([a, c], [change, eventOf("unit", 3)], "beta");
    });

    test("goes along when the claim is handed over", () => {
      failInQueue(["unit"], 3, { pulls: pulls.slice(0, 1) });
      ask(a);
      const { id } = acts(a).claim({ change: eventOf("unit", 3) });
      const change = tie("unit", pulls.slice(0, 2));
      ask(b);
      expect(acts(a).handOver({ change }, "gamma")).toMatchObject({ id, held_by: "gamma" });
      refusesAll([a, b], [change, eventOf("unit", 3)], "gamma");
      expect(messages(b)).toEqual([expect.stringContaining(id)]);
    });

    test("with no workflow is the claimer's too", () => {
      failInQueue(["unit"], 3, { pulls: pulls.slice(0, 1), workflow: null });
      ask(a);
      acts(a).claim({ change: eventOf("unit", 3) });
      const change = tie("unit", pulls.slice(0, 2));
      expect(ask(b)).toEqual([expect.stringContaining("; session alpha claimed it")]);
      refusesAll([b, c], [change], "alpha");
    });

    test("withholds every name in the claim's line when that pull request is a stranger's, whichever check has it", () => {
      failInQueue(["unit", "lint"], 3, { pulls: pulls.slice(0, 1) });
      ask(a);
      acts(a).claim({ change: eventOf("unit", 3) });
      tie("lint", [pulls[0]!, pullRequest(12, { author: "eve", author_association: "NONE" })]);
      const { line } = acts(a).list().requests[0]!.change!;
      expect(line).toContain("names withheld");
      for (const name of ["unit", "lint", "CI"]) expect(line).not.toContain(`"${name}"`);
    });
  });

  test("the names and the last pass of a claimed failure on a base branch, read later, are the claimer's, and the pass that ends it is news of its own", () => {
    failOnDev(["unit"], 3);
    acts(a).claim({ change: changeIn(ask(a)[0]!) });
    ask(b);
    store.failedChecks.recordFailures(SYNCER, idOf("unit", 3), ["one"]);
    const names = store.history(idOf("unit", 3)).at(-1)!.id;
    passes("unit", 3, { last: 1 });
    expect(acts(a).list().requests[0]!.change!.line).toMatch(/"failure" in "one" .*last passed on commit "c1"/);
    refusesAll([b, c], [names, store.history(idOf("unit", 3)).at(-1)!.id, eventOf("unit", 3)], "alpha");
    passes("unit", 3, { last: 1, next: 4 });
    const [pass] = ask(b);
    expect(pass).toContain("passes again");
    expect(acts(b).claim({ change: changeIn(pass!) })).toMatchObject({ held_by: "beta" });
  });

  test.each(["CI", null])("that the check of a claimed failure no longer runs is news of its own, which another session can claim, in the workflow %p", (workflow) => {
    failOnDev(["unit"], 3, { workflow });
    acts(a).claim({ change: changeIn(ask(a)[0]!) });
    for (const id of [b, c]) ask(id);
    store.failedChecks.endWithoutPass(SYNCER, [idOf("unit", 3)]);
    const [end, ...others] = ask(b);
    expect(others).toEqual([]);
    expect(end).toMatch(/has not run on the commits read after its last failure, at least 10, and no pass was seen.*; claim it before you act on it/);
    expect(acts(b).claim({ change: changeIn(end!) })).toMatchObject({ held_by: "beta", change: { line: expect.stringContaining("has not run") } });
    refusesAll([b, c], [eventOf("unit", 3)], "alpha");
    refusesAll([a, c], [changeIn(end!)], "beta");
    expect(acts(a).list().requests.find(({ held_by }) => held_by === "alpha")!.change!.line).toContain("failed check");
    // A session that opens now hears of neither.
    expect(ask(openLate("d", "Delta"))).toEqual([]);
  });

  test("a group handed to a session that closed is passed on by one told only of a check the request does not name", () => {
    failOnDev(["unit", "lint"], 3);
    ask(a);
    passes("unit", 3, { next: 4 });
    const d = openLate("d", "Delta");
    expect(ask(d)).toEqual([expect.stringContaining(`"lint"`)]);
    const { id } = acts(a).handOver({ change: eventOf("unit", 3) }, "gamma");
    connected = connected.filter((name) => name !== "c");
    expect(acts(d).handOver({ message: id }, "beta")).toMatchObject({ id, to: "beta" });
  });

  test("a check that only a closed session was given is not offered on once a claim on another check holds it", () => {
    const id = pullRequest(7, { feature: "feat/a" });
    ask(a);
    connected = ["c"];
    failOnPull(id, ["unit"], 3);
    routeOutsideChanges(store, c, signs);
    connected = ["a", "c"];
    failOnPull(id, ["lint"], 3);
    ask(a);
    acts(a).claim({ change: eventOf("lint", 3) });
    connected = ["a", "b"];
    expect(ask(b)).toEqual([]);
    expect(store.deliveries.ofEvents([eventOf("unit", 3)]).map(({ sessionId }) => sessionId)).toEqual([c]);
  });

  describe("one routing", () => {
    const MANY = Array.from({ length: 40 }, (_, at) => `job-${at}`);
    /** The groups a routing of this session reads, by their commit and the commit of the pass, each as often as it is read. */
    const readsOf = (id: string): string[] => {
      const read = spyOn(store.failedChecks, "eventsOfWorkflow");
      try {
        routeOutsideChanges(store, id, signs);
        return read.mock.calls.map(([check, pass]) => `${store.getFailedCheck(check)!.headCommit} ${pass}`);
      } finally {
        read.mockRestore();
      }
    };

    test("reads the group of 40 waiting checks once, also when it offers them on, and no group when none waits", () => {
      const id = pullRequest(7, { feature: "feat/a", startedBy: c });
      expect(readsOf(a)).toEqual([]);
      failOnPull(id, MANY, 3);
      expect(readsOf(a)).toEqual(["c3 null"]);
      connected = ["a", "b"];
      expect(readsOf(a)).toEqual(["c3 null"]);
      ask(a);
      expect(readsOf(b)).toEqual([]);
    });

    test("reads the groups of 40 waiting passes, and of the failures they end, once each", () => {
      connected = ["c"];
      failOnDev(MANY, 3);
      ask(c);
      for (const { id } of store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks) store.failedChecks.recordPasses(SYNCER, id, { lastPass: null, nextPass: { commit: "c5", at: hour(5), place: 5 }, noPass: false });
      expect(readsOf(c).toSorted()).toEqual(["c3 null"]);
      connected = ["a", "b"];
      expect(readsOf(a).toSorted()).toEqual(["c3 c5", "c3 null"]);
    });
  });

  test("a claimed failure is not told with those nobody claimed", () => {
    failOnDev(["unit"], 3);
    acts(a).claim({ change: changeIn(ask(a)[0]!) });
    failOnDev(["lint", "types"], 3);
    expect(ask(b)).toEqual([expect.stringMatching(/"unit": .*; session alpha claimed it; /), expect.stringMatching(/2 failed checks .*; claim it before you act on it/)]);
  });
});
