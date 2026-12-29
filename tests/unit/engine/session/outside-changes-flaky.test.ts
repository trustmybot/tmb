// Which red stretches of a base branch a planner's session is told of: one that opens while the branch is red hears of it once, and a check that
// looks flaky is told quietly (docs/architecture/COMMUNICATION.md, section 4; TRAJECTORY.md says what looks flaky). The random histories at the
// end hold what each session was given against a model that knows every result read so far.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FAILURE_NAMES_MAX, openProjectStore, OUTSIDE_ANY_TEST } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { continueCleared, messageActs, routeOutsideChanges, takeMessages, takeOutsideChanges } from "../../../../src/engine/session/index.ts";
import { randomFrom } from "../../../lib/random.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const DEV = { remote: "github.com/o/r", branch: "dev" };

let project: string;
let store: Store;
let connected: string[];
const signs = { connections: () => ({ sessions: connected.map((hostSessionId) => ({ host: "claude-code", hostSessionId })), unnamed: false, namingHosts: ["claude-code"] }) };
const lines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("- "));
/** Opens a planner's session, or one that ended again. */
const open = (name: string): string => {
  if (!connected.includes(name)) connected.push(name);
  return store.openSession({ host: "claude-code", hostSessionId: name, role: "planner", starting: true });
};
const close = (name: string): void => {
  connected = connected.filter((each) => each !== name);
  store.endSession("claude-code", name);
};
const ask = (id: string, on: Store = store): string[] => {
  routeOutsideChanges(on, id, signs);
  return lines(takeOutsideChanges(on, id));
};

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-outside-flaky-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  store.mirror.remoteOf(SYNCER, DEV.remote);
  connected = [];
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const START = Date.parse("2026-11-01T00:00:00Z");
/** The time `n` days after the start. */
const day = (n: number): string => new Date(START + n * 86_400_000).toISOString();
const pass = (place: number, n = place) => ({ commit: `c${place}`, at: day(n), place });
type More = { names?: string[] | null; check?: string; last?: number; past?: boolean; at?: number; workflow?: string };
let attempts = 0;
/** A failure on commit `c<place>`, which ended on that day; its names are not read yet when they are null. */
function fails(place: number, { names = ["a"], check = "test", last, past, at = place, workflow = check }: More = {}): string {
  const remoteId = `CR${(attempts += 1)}`;
  store.failedChecks.recordBaseFailures(SYNCER, DEV, [
    { remoteId, name: check, workflow, headCommit: `c${place}`, commitPlace: place, conclusion: "failure", endedAt: day(at), url: `https://ci.example/${remoteId}`, pullRequestIds: [], ...(names === null ? {} : { failures: names }), ...(past === true ? { past } : {}) },
  ]);
  const { id } = store.failedChecks.baseFailures(DEV).find((held) => held.remoteId === remoteId)!;
  if (last !== undefined) store.failedChecks.recordPasses(SYNCER, id, { lastPass: pass(last), nextPass: null, noPass: false });
  return id;
}
const passes = (id: string, place: number, at = place): void => store.failedChecks.recordPasses(SYNCER, id, { lastPass: null, nextPass: pass(place, at), noPass: false });
/** A stretch of one failure that came and passed again, on the commits from `place` on. */
const cameAndPassed = (place: number, more: More = {}): string => {
  const id = fails(place, { last: place - 1, ...more });
  passes(id, place + 1);
  return id;
};
const failed = (id: string): string => expect.stringContaining(`failed check ${id} `);

describe("a session that opens on a red branch", () => {
  let a: string;
  beforeEach(() => {
    a = open("a");
    ask(a);
  });

  test("is told of the failure that began each stretch that stands, once and as still failing, with no other news, and later of its pass", async () => {
    const [unit, lint] = [fails(3, { check: "unit" }), fails(3, { check: "lint" })];
    expect(ask(a)).toEqual([failed(unit), failed(lint)]);
    fails(4, { check: "unit", names: ["b"] });
    expect(ask(a)).toHaveLength(1);
    await Bun.sleep(2);
    const b = open("b");
    expect(ask(b)).toEqual([expect.stringMatching(new RegExp(`failed check ${unit} "unit": "failure" in "a" on commit "c3", \\S+ still fails; .*; claim it before you act on it`)), failed(lint)]);
    expect([a, b, a, b].map((id) => ask(id))).toEqual([[], [], [], []]);
    close("b");
    expect(ask(open("b"))).toEqual([]);
    passes(unit, 5);
    const passed = expect.stringContaining(`the check "unit" passes again on commit "c5"`);
    expect([ask(b), ask(a)]).toEqual([[passed], [passed]]);
  });

  test("is told nothing of a stretch that ended, of past failures, or of one no session was given, nor of the pass of one it never heard of", () => {
    const ended = fails(3);
    ask(a);
    const b = open("b");
    passes(ended, 4);
    fails(3, { check: "old", past: true });
    expect(ask(b)).toEqual([]);
    expect(ask(a)).toEqual([expect.stringContaining("passes again")]);
    expect([ask(b), ask(open("c"))]).toEqual([[], []]);
  });

  test("is told once by two asks at the same time, and an ask with nothing to give writes nothing", () => {
    const id = fails(3);
    ask(a);
    const b = open("b");
    const other = openProjectStore(project, { create: false });
    if (!other.ok) throw other.error;
    try {
      routeOutsideChanges(store, b, signs);
      routeOutsideChanges(other.store, b, signs);
      expect([...ask(b, other.store), ...ask(b)]).toEqual([failed(id)]);
      const c = open("c");
      routeOutsideChanges(other.store, c, signs);
      expect([ask(c), ask(b), ask(c, other.store)]).toEqual([[failed(id)], [], []]);
    } finally {
      other.store.close();
    }
    const { db } = store.deliveries["log"];
    const before = db.query("SELECT total_changes() AS n").get();
    const held = store.transaction.bind(store);
    let taken = 0;
    store.transaction = ((work: () => unknown) => ((taken += 1), held(work))) as typeof store.transaction;
    expect(ask(b)).toEqual([]);
    store.transaction = held;
    expect(taken).toBe(0);
    expect(db.query("SELECT total_changes() AS n").get()).toEqual(before);
    let sql = "";
    const query = db.query.bind(db);
    db.query = ((text: string) => query((sql = text))) as typeof db.query;
    expect(store.failedChecks.redNotGivenTo(b)).toEqual([]);
    db.query = query;
    const plan = (query(`EXPLAIN QUERY PLAN ${sql}`).all(b) as { detail: string }[]).map(({ detail }) => detail);
    expect(plan.filter((detail) => detail.startsWith("SCAN"))).toEqual([]);
  });

  test("reads who claimed the failure, and a claimer that lost its own delivery is not given it again", () => {
    const b = open("b");
    const id = fails(3);
    routeOutsideChanges(store, a, signs);
    const [change] = store.deliveries.untold(a);
    ask(b);
    messageActs(store, { ...PLANNER, session: a }, signs).claim({ change: change!.eventId });
    expect(store.deliveries.untold(a)).toEqual([]);
    expect(ask(a)).toEqual([]);
    expect(ask(open("c"))).toEqual([expect.stringMatching(new RegExp(`failed check ${id} .*; session \\S+ claimed it`))]);
    passes(id, 4);
    expect(ask(a)).toEqual([expect.stringContaining("passes again")]);
  });

  test("handed the failure by another session, is told by the message alone", () => {
    const id = fails(3);
    ask(a);
    const b = open("b");
    store.sessions.setName(PLANNER, b, "beta", "user");
    const [change] = store.deliveries.ofEvents(store.history(id).map((event) => event.id));
    messageActs(store, { ...PLANNER, session: a }, signs).handOver({ change: change!.eventId }, "beta");
    expect(lines(takeMessages(store, b))).toEqual([failed(id)]);
    expect(ask(b)).toEqual([]);
  });

  test("carries on a cleared session without being told again", () => {
    fails(3);
    ask(a);
    store.endSession("claude-code", "a", undefined, true);
    connected = [];
    const next = open("next");
    continueCleared(store, next);
    expect(ask(next)).toEqual([]);
  });
});

describe("a check that looks flaky", () => {
  let a: string;
  const flaky = (times: string, since: number): string => `looks flaky: the same failure came and passed again ${times} since "${day(since)}"`;
  beforeEach(() => {
    a = open("a");
    ask(a);
  });

  test("with one earlier stretch is told at once with how often and since when, and its pass too", () => {
    cameAndPassed(2);
    ask(a);
    const id = fails(5);
    const [line, ...others] = ask(a);
    expect(others).toEqual([]);
    expect(line).toContain(`failed check ${id} "test": "failure" in "a" on commit "c5"`);
    expect(line).toContain(flaky("once", 2));
    passes(id, 6);
    expect(ask(a)).toEqual([expect.stringContaining(`passes again on commit "c6"; that ends failed check ${id}`)]);
  });

  test("with two is told neither when it fails nor when it passes, on one commit however often, and a session that opens then hears nothing", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    ask(a);
    const quiet = [fails(8), fails(8, { at: 8.5 })];
    expect([ask(a), ask(open("b"))]).toEqual([[], []]);
    for (const id of quiet) passes(id, 9);
    expect(ask(a)).toEqual([]);
  });

  test("with two is told once a second commit fails, as the failure it began with, and its pass too", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    ask(a);
    const first = fails(8);
    expect(ask(a)).toEqual([]);
    const second = fails(9);
    expect(ask(a)).toEqual([expect.stringMatching(new RegExp(`failed check ${first} .*${flaky("2 times", 2)}`))]);
    fails(10);
    expect([ask(a), ask(open("b"))]).toEqual([[], [failed(first)]]);
    for (const id of [first, second]) passes(id, 11);
    expect(ask(a)).toEqual([expect.stringContaining(`passes again on commit "c11"; that ends failed check ${first}, `)]);
  });

  test("is told at once with a failed test the earlier stretches did not name, also on a rerun of the commit", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    ask(a);
    const id = fails(8, { names: ["a", "new"] });
    const [line] = ask(a);
    expect(line).toContain(`failed check ${id} "test": "failure" in "a", "new"`);
    expect(line).not.toContain("flaky");
    passes(id, 9);
    ask(a);
    const quiet = fails(11);
    expect(ask(a)).toEqual([]);
    fails(11, { names: ["other"], at: 11.5 });
    expect(ask(a).join("\n")).toContain(`"other"`);
    expect(store.failedChecks.tellableStretches(quiet).at(-1)!.flaky).toBeNull();
  });

  test("whose failed tests come from two stretches, neither of which had both, is not called flaky", () => {
    cameAndPassed(2, { names: ["a"] });
    cameAndPassed(5, { names: ["b"] });
    ask(a);
    fails(8, { names: ["a", "b"] });
    expect(ask(a)[0]).not.toContain("flaky");
  });

  test("with names not read yet or none is told as now; names read later neither repeat it nor take back its pass", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    ask(a);
    const none = fails(8, { names: [] });
    expect(ask(a)).toEqual([expect.not.stringContaining("flaky")]);
    passes(none, 9);
    ask(a);
    const unread = fails(11, { names: null });
    expect(ask(a)).toEqual([failed(unread)]);
    store.failedChecks.recordFailures(SYNCER, unread, ["a"]);
    expect(ask(a)).toEqual([]);
    passes(unread, 12);
    expect(ask(a)).toEqual([expect.stringContaining("passes again")]);
  });

  test("that holds the most names tmb keeps is told each time, as a new failed test may be past them, and one name fewer is judged", () => {
    const full = Array.from({ length: FAILURE_NAMES_MAX }, (_, index) => `test ${index}`);
    for (const place of [2, 5]) cameAndPassed(place, { names: full });
    ask(a);
    const id = fails(8, { names: full });
    expect(ask(a)).toEqual([expect.not.stringContaining("flaky")]);
    expect(store.failedChecks.tellableStretches(id).at(-1)).toMatchObject({ flaky: null, isQuiet: false });
    passes(id, 9);
    expect(ask(a)).toEqual([expect.stringContaining("passes again")]);
    // An earlier full list still names what it holds.
    fails(11, { names: full.slice(1) });
    expect(ask(a)).toEqual([]);
  });

  test("and also failed outside any test is told on its first commit, once while the branch stays red, and again in each later stretch", () => {
    for (const place of [2, 5]) cameAndPassed(place, { names: [OUTSIDE_ANY_TEST, "a"] });
    ask(a);
    const id = fails(8, { names: [OUTSIDE_ANY_TEST, "a"] });
    const [line, ...others] = ask(a);
    expect(others).toEqual([]);
    expect(line).toContain(`failed check ${id} "test": "failure" in "${OUTSIDE_ANY_TEST}", "a" on commit "c8"`);
    expect(line).not.toContain("flaky");
    fails(9, { names: [OUTSIDE_ANY_TEST, "a"] });
    expect(ask(a)).toEqual([]);
    passes(id, 10);
    ask(a);
    const again = fails(11, { names: [OUTSIDE_ANY_TEST, "a"] });
    expect(ask(a)).toEqual([failed(again)]);
  });

  test("and fails outside any test only later in its red stretch is told of that as of a new failed test", () => {
    const first = fails(3);
    ask(a);
    const later = fails(4, { names: [OUTSIDE_ANY_TEST, "a"] });
    expect(ask(a)).toEqual([expect.stringContaining(`failed check ${later} "test": "failure" again, now also in "${OUTSIDE_ANY_TEST}" on commit "c4"`)]);
    fails(5, { names: [OUTSIDE_ANY_TEST, "a"] });
    expect(ask(a)).toEqual([]);
    expect(store.failedChecks.tellableStretches(first)).toHaveLength(1);
  });

  test("is not called so by earlier stretches that also failed outside any test", () => {
    for (const place of [2, 5]) cameAndPassed(place, { names: [OUTSIDE_ANY_TEST, "a"] });
    ask(a);
    fails(8);
    expect(ask(a)).toEqual([expect.not.stringContaining("flaky")]);
  });

  test("is judged with names that come in a later event of the same telling", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    ask(a);
    const id = fails(8, { names: null });
    store.failedChecks.recordFailures(SYNCER, id, ["a"]);
    expect(ask(a)).toEqual([]);
  });

  test("counts an earlier stretch that nobody was told of, up to 14 days after it ended, and none with no known pass before it", () => {
    cameAndPassed(2, { past: true });
    cameAndPassed(5, { past: true });
    ask(a);
    passes(fails(20, { last: 19 }), 21);
    // Both ended within 14 days only of a stretch that began by day 17: the one that ended on day 6 counts here.
    const { flaky: judged } = store.failedChecks.tellableStretches(fails(23)).at(-2)!;
    expect(judged).toEqual({ times: 1, since: day(5) });
  });

  test("counts no earlier stretch with no known pass before it", () => {
    passes(fails(2), 3);
    ask(a);
    const id = fails(5);
    expect(store.failedChecks.tellableStretches(id).at(-1)!.flaky).toBeNull();
    expect(ask(a)).toEqual([expect.not.stringContaining("flaky")]);
  });

  test("that is kept quiet after a stretch that was told lets that one's pass be told", () => {
    for (const place of [2, 5]) cameAndPassed(place);
    const red = fails(8, { names: ["a", "new"], last: 7 });
    expect(ask(a)).toHaveLength(3);
    const quiet = fails(10);
    passes(red, 9);
    expect(ask(a)).toEqual([expect.stringContaining(`passes again on commit "c9"; that ends failed check ${red}, `)]);
    passes(quiet, 11);
    expect(ask(a)).toEqual([]);
  });
});

describe("the count of a workflow's line", () => {
  let a: string;
  beforeEach(() => {
    a = open("a");
    ask(a);
  });

  test("holds each check once by its newest attempt, with what failed in any, and marks every attempt told", () => {
    fails(3, { check: "unit", workflow: "CI", names: ["a"] });
    const lint = fails(3, { check: "lint", workflow: "CI" });
    const again = fails(3, { check: "unit", workflow: "CI", names: ["b"], at: 3.5 });
    expect(ask(a)).toEqual([expect.stringMatching(new RegExp(`: 2 failed checks of the workflow "CI" on commit "c3", \\S+ failed check ${again} "unit": "failure" in "a", "b"; failed check ${lint} "lint"`))]);
    expect(store.deliveries.untold(a)).toEqual([]);
    expect(ask(a)).toEqual([]);
  });

  test("of two attempts of one check is that check's own line", () => {
    fails(3, { names: ["a"] });
    const again = fails(3, { names: ["b"], at: 3.5 });
    expect(ask(a)).toEqual([expect.stringContaining(`base branch "dev": failed check ${again} "test": "failure" in "a", "b" on commit "c3"`)]);
  });

  test("of passes holds a check once that passed twice on one commit", () => {
    const b = open("b");
    for (const check of ["unit", "lint"]) {
      const first = fails(3, { check, workflow: "CI" });
      ask(a);
      passes(first, 4);
      ask(a);
      if (check === "lint") continue;
      const rerun = fails(4, { check, workflow: "CI", at: 4.2 });
      ask(a);
      passes(rerun, 4, 4.4);
      ask(a);
    }
    expect(ask(b).filter((line) => line.includes("pass again"))).toEqual([expect.stringContaining(`: 2 checks of the workflow "CI" pass again on commit "c4"`)]);
  });
});

/** One result of a check on the branch; `id` is a failure's record id once it is read, and `names` what is read of its failed tests, late when the check had passed by then. */
type Result = { check: string; isPass: boolean; place: number; at: number; tests: string[]; id: string | null; names: string[] | null; isPast: boolean; isNamedLate: boolean };
type Stretch = { failures: Result[]; pass: Result | null; before: Result | null };

/** The branch as the remote has it, and the syncer that reads it into the record. */
class Branch {
  readonly results: Result[] = [];
  /** The results that no poll read yet. */
  private unread: Result[] = [];

  add(result: Pick<Result, "check" | "isPass" | "place" | "at" | "tests">): void {
    const added = { ...result, id: null, names: null, isPast: false, isNamedLate: false };
    this.results.push(added);
    this.unread.push(added);
  }

  /** What was read of a check, in the order of the branch. */
  read(check: string): Result[] {
    return this.results.filter((result) => result.check === check && !this.unread.includes(result)).sort((x, y) => x.place - y.place || x.at - y.at);
  }

  /** Reads all that is new; the names of what failed come with it, or stay unread. */
  poll(hasNames: () => boolean): void {
    const fresh = this.unread;
    this.unread = [];
    const around = (failure: Result) => {
      const known = this.read(failure.check);
      const at = known.indexOf(failure);
      const [next, last] = [known.slice(at).find(({ isPass }) => isPass), known.slice(0, at).findLast(({ isPass }) => isPass)];
      const passOf = (result: Result | undefined) => (result === undefined ? null : pass(result.place, result.at));
      return { nextPass: passOf(next), lastPass: passOf(last), noPass: false };
    };
    for (const held of this.results) if (held.id !== null) store.failedChecks.recordPasses(SYNCER, held.id, around(held));
    for (const failure of fresh.filter(({ isPass }) => !isPass)) {
      const found = around(failure);
      failure.isPast = found.nextPass !== null;
      failure.id = fails(failure.place, { names: null, check: failure.check, past: failure.isPast, at: failure.at });
      store.failedChecks.recordPasses(SYNCER, failure.id, found);
    }
    for (const failure of this.results) {
      if (failure.id === null || failure.names !== null || !hasNames()) continue;
      failure.names = failure.tests;
      failure.isNamedLate = around(failure).nextPass !== null;
      store.failedChecks.recordFailures(SYNCER, failure.id, failure.tests);
    }
  }
}

/** What a model tells: a failure, or that a check passes. */
type Told = { check: string; result: Result };
const said = ({ check, result }: Told): string => (result.isPass ? `${check} passes on c${result.place} at ${result.at}` : `${check} fails: ${result.id}`);

/**
 * What each session is given, by the rules in plain words, when every result is read in the order of the branch. A routing looks at all that was
 * read since the last one.
 */
class Model {
  private readonly routed = new Set<Result>();
  private readonly told: Told[] = [];
  /** What each session was given, in order, and how much of it the session heard. */
  readonly given = new Map<string, { of: Told[]; heard: number }>();
  isOpen = new Set<string>();

  constructor(private readonly branch: Branch, private readonly checks: readonly string[]) {}

  private stretches(check: string): Stretch[] {
    const found: Stretch[] = [];
    let before: Result | null = null;
    let current: Stretch | null = null;
    for (const result of this.branch.read(check)) {
      if (result.isPass) {
        if (current !== null) current.pass = result;
        [before, current] = [result, null];
      } else if (current === null) found.push((current = { failures: [result], pass: null, before }));
      else current.failures.push(result);
    }
    return found;
  }

  /** The earlier stretches that make one look flaky. */
  alike(stretches: readonly Stretch[], at: number): Stretch[] {
    const { failures } = stretches[at]!;
    if (failures.some(({ names }) => names === null || names.length === 0)) return [];
    const tests = failures.flatMap(({ names }) => names!);
    return stretches.slice(0, at).filter((earlier) => {
      const seen = earlier.failures.flatMap(({ names }) => names ?? []);
      return earlier.before !== null && Date.parse(day(failures[0]!.at)) - Date.parse(day(earlier.pass!.at)) <= Date.parse(day(14)) - START && tests.every((name) => seen.includes(name));
    });
  }

  /** How often a told failure looks to have come before. */
  timesOf(id: string): number {
    for (const check of this.checks) {
      const stretches = this.stretches(check);
      const at = stretches.findIndex(({ failures }) => failures.some((each) => each.id === id));
      if (at !== -1) return this.alike(stretches, at).length;
    }
    throw new Error(`no failure ${id}`);
  }

  private isTold(result: Result): boolean {
    return this.told.some((each) => each.result === result);
  }

  private knows(session: string, result: Result): boolean {
    return this.given.get(session)?.of.some((each) => each.result === result) ?? false;
  }

  private give(session: string, told: Told): void {
    if (!this.given.has(session)) this.given.set(session, { of: [], heard: 0 });
    if (!this.knows(session, told.result)) this.given.get(session)!.of.push(told);
  }

  /** Whether the session holds the check for red when it passes: the last it was given of it, up to there on the branch, is a failure, and it knows of none since. */
  private holdsRed(session: string, { check, result }: Told): boolean {
    const known = this.branch.read(check);
    const [before, after] = [known.slice(0, known.indexOf(result)), known.slice(known.indexOf(result) + 1)].map((each) => each.filter((one) => this.knows(session, one)));
    return before!.at(-1)?.isPass === false && after!.every(({ isPass }) => isPass);
  }

  private tell(told: Told): void {
    this.told.push(told);
    for (const session of this.isOpen) if (!told.result.isPass || this.holdsRed(session, told)) this.give(session, told);
  }

  private route(check: string): void {
    const stretches = this.stretches(check);
    let ending: Result | null = null;
    for (const [at, { failures, pass: ended }] of stretches.entries()) {
      const mayTell = failures.filter(({ isPast }) => !isPast);
      const isFresh = (failure: Result): boolean => !this.routed.has(failure);
      const isQuiet = this.alike(stretches, at).length >= 2 && new Set(failures.map(({ place }) => place)).size === 1;
      if (!mayTell.some((failure) => this.isTold(failure))) {
        if (mayTell.length === 0 || isQuiet || (ended !== null && !mayTell.some(isFresh))) continue;
        this.tell({ check, result: mayTell[0]! });
      }
      ending = ended;
      for (const failure of mayTell) {
        const named = mayTell.filter((each) => this.isTold(each)).flatMap(({ names }) => names ?? []);
        // Names that come once the check passed tell nothing, but of a failure that is itself new.
        const isJudged = this.judged.has(failure) || (failure.isNamedLate && !isFresh(failure));
        if (!this.isTold(failure) && !isJudged && (failure.names ?? []).some((name) => !named.includes(name))) this.tell({ check, result: failure });
      }
    }
    if (ending !== null && !this.isTold(ending) && !this.routed.has(ending)) this.tell({ check, result: ending });
    for (const result of this.branch.read(check)) {
      this.routed.add(result);
      if (result.names !== null) this.judged.add(result);
    }
  }
  /** The failures whose names a routing had. */
  private readonly judged = new Set<Result>();

  /** What a session hears when it asks: what is new to all, then what was left untold with sessions that closed, then what it missed. */
  ask(session: string): string[] {
    for (const check of this.checks) this.route(check);
    for (const told of this.told) {
      const holders = [...this.given].filter(([, { of }]) => of.includes(told));
      const isHeard = holders.some(([, { of, heard }]) => of.indexOf(told) < heard);
      if (holders.length === 0 || isHeard || holders.some(([id]) => this.isOpen.has(id))) continue;
      if (told.result.isPass && !this.holdsRed(session, told)) continue;
      for (const each of this.isOpen) if (!told.result.isPass || this.holdsRed(each, told)) this.give(each, told);
    }
    for (const check of this.checks) {
      const last = this.stretches(check).at(-1);
      if (last === undefined || last.pass !== null) continue;
      const began = this.told.find(({ result }) => last.failures.includes(result) && [...this.given.values()].some(({ of }) => of.some((each) => each.result === result)));
      if (began !== undefined && !last.failures.some((failure) => this.knows(session, failure))) this.give(session, began);
    }
    const own = this.given.get(session) ?? { of: [], heard: 0 };
    const heard = own.of.slice(own.heard);
    own.heard = own.of.length;
    return heard.map(said);
  }
}

/** What the session is told now, each change as the model says it, with the lines. */
function hears(session: string, branch: Branch): { heard: string[]; text: string[] } {
  routeOutsideChanges(store, session, signs);
  const events = store.eventsById(store.deliveries.untold(session).map(({ eventId }) => eventId));
  const heard = events.map(({ recordId, data }) => {
    const { name } = store.getFailedCheck(recordId)!;
    if (!("next_pass_commit" in data)) return `${name} fails: ${recordId}`;
    const { place, at } = branch.results.find((each) => each.check === name && each.isPass && day(each.at) === data.next_pass_at)!;
    return `${name} passes on c${place} at ${at}`;
  });
  const text = lines(takeOutsideChanges(store, session));
  expect(store.deliveries.untold(session)).toEqual([]);
  return { heard, text };
}

describe("random histories", () => {
  const CHECKS = ["unit", "lint"];
  const NAMES = ["a", "b", "c", "d"];

  /** Goes through a history: results come, polls read them, and sessions open, close and ask. `isLate` lets results come for older commits. */
  function history(seed: number, isLate: boolean, onAsk: (name: string, heard: string[], text: string[], log: string[], branch: Branch, model: Model) => void): void {
    const random = randomFrom(seed);
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const branch = new Branch();
    const model = new Model(branch, CHECKS);
    const log: string[] = [];
    const ids = new Map<string, string>();
    const askAs = (name: string): void => {
      const { heard, text } = hears(ids.get(name)!, branch);
      log.push(`${name} hears ${heard.join("; ")}`);
      onAsk(name, heard, text, log, branch, model);
    };
    const enter = (name: string): void => {
      ids.set(name, open(name));
      model.isOpen.add(name);
      log.push(`${name} opens`);
      askAs(name);
    };
    enter("a");
    let [place, at] = [1, 0];
    for (const check of CHECKS) if (random() < 0.8) branch.add({ check, isPass: true, place, at, tests: [] });
    branch.poll(() => true);
    for (let step = 0; step < 60; step += 1) {
      const kind = random();
      if (kind < 0.55) {
        at += pick([0.1, 0.5, 1, 3]);
        const isLanding = random() < 0.6;
        if (isLanding) place += 1;
        const on = isLate && random() < 0.25 ? Math.max(1, place - 1 - Math.floor(random() * 3)) : place;
        const result = { check: pick(CHECKS), isPass: random() < 0.5, place: on, at, tests: pick([["a"], ["a"], ["a"], ["b"], ["a", "b"], [], [pick(NAMES)]]) };
        branch.add(result);
        log.push(`${result.check} ${result.isPass ? "passes" : `fails in ${result.tests.join(", ")}`} on c${on} at ${at}`);
        if (random() < 0.8) branch.poll(() => random() < 0.85);
      } else if (kind < 0.85) askAs(pick([...model.isOpen]));
      else {
        const name = pick(["a", "b", "c", "d"]);
        if (!model.isOpen.has(name)) enter(name);
        else if (model.isOpen.size > 1) {
          close(name);
          model.isOpen.delete(name);
          log.push(`${name} closes`);
        }
      }
    }
  }

  test.each(Array.from({ length: 60 }, (_, index) => index + 1))("seed %i: each session is given what the model gives it, and a line says that it looks flaky when it does", (seed) => {
    history(seed, false, (name, heard, text, log, _branch, model) => {
      const state = `seed ${seed}\n${log.join("\n")}`;
      expect({ state, heard: heard.toSorted() }).toEqual({ state, heard: model.ask(name).toSorted() });
      for (const line of text) {
        const id = /failed check (\w{26}) "/.exec(line)?.[1];
        if (id === undefined || line.includes("passes again")) continue;
        const times = model.timesOf(id);
        expect({ state, line: line.includes(times === 1 ? "came and passed again once since" : `came and passed again ${times} times since`) }).toEqual({ state, line: times > 0 });
      }
    });
  });

  test.each(Array.from({ length: 60 }, (_, index) => index + 1001))("seed %i: with results that come late for older commits no session hears of a pass without its failure, or of a failure twice", (seed) => {
    const all = new Map<string, string[]>();
    history(seed, true, (name, heard, _text, log, branch) => {
      const state = `seed ${seed}\n${log.join("\n")}`;
      const before = all.get(name) ?? [];
      all.set(name, [...before, ...heard]);
      const failures = all.get(name)!.filter((each) => each.includes(" fails: "));
      expect({ state, twice: failures.filter((each, at) => failures.indexOf(each) !== at) }).toEqual({ state, twice: [] });
      for (const check of CHECKS) {
        const own = all.get(name)!.filter((each) => each.startsWith(`${check} `));
        const alone = own.filter((each, at) => each.includes(" passes ") && !(own[at - 1] ?? "").includes(" fails: "));
        expect({ state, alone }).toEqual({ state, alone: [] });
        const red = branch.read(check).slice(branch.read(check).findLastIndex(({ isPass }) => isPass) + 1).filter(({ isPast }) => !isPast);
        const isRed = new Set(red.map(({ place }) => place)).size > 1;
        if (isRed) expect({ state, check, isToldRed: own.some((each) => red.some(({ id }) => each.endsWith(id!))) }).toEqual({ state, check, isToldRed: true });
      }
    });
  });
});
