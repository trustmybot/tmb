// Summary's signals without a server: when a state is told, the sentence and its pairing of the amount with the results, the row
// in words, and the date in the address.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { InsightSignals, Signal, SignalKey, SignalState } from "../../../src/dashboard/answers/index.ts";
import { LASTING_STEPS, parseSplit, SIGNAL_WINDOWS } from "../../../src/dashboard/record/index.ts";
import { type SignalItem, signalOf, SIGNALS, splitSignalOf } from "../../../src/dashboard/record/signals.ts";

setDefaultTimeout(30_000);

const INSIGHTS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "insights");
const words = await import(path.join(INSIGHTS, "signals.ts"));
const splits = await import(path.join(INSIGHTS, "split.ts"));
const { savedChanges } = await import(path.join(INSIGHTS, "period.ts"));

const measureOf = (key: SignalKey) => SIGNALS.find((measure) => measure.key === key)!;
const dayAt = (place: number) => new Date(Date.UTC(2026, 0, 1 + Math.floor(place / 4))).toISOString().slice(0, 10);
/** Items of a rate, 1 where the place counts. */
const items = (count: number, counts: (place: number) => boolean): SignalItem[] => Array.from({ length: count }, (_, i) => ({ id: `t${i}`, day: dayAt(i), value: Number(counts(i)) }));
const everyTenthFails = (place: number) => place % 10 !== 0;

describe("a state", () => {
  const checks = measureOf("firstCheckPassed");
  const { latest, usual } = SIGNAL_WINDOWS.firstCheckPassed;
  const step = latest / 5;
  const total = latest + usual + LASTING_STEPS * step;
  const stateAfter = (failing: number) => signalOf(checks, { items: items(total, (i) => (i < total - failing ? everyTenthFails(i) : false)) });

  test("is told only once the intervals stood apart at each of the last steps", () => {
    let first = 0;
    while (stateAfter(first).latest.interval!.high >= stateAfter(first).usual.interval!.low) first += 1;
    expect(stateAfter(first).state).toBe("steady");
    expect(stateAfter(first + (LASTING_STEPS - 1) * step)).toMatchObject({ state: "worse", since: expect.any(String) });
    expect(stateAfter(first + (LASTING_STEPS - 1) * step - 1).state).toBe("steady");
  });

  test("follows which way is good", () => {
    const rising = (key: SignalKey) => signalOf(measureOf(key), { items: items(total, (i) => i >= total - latest) }).state;
    expect([rising("firstCheckPassed"), rising("tasksReopened")]).toEqual(["better", "worse"]);
  });

  test("has a usual value of fewer items down to as many as the latest, and under that too little data", () => {
    const held = (count: number) => signalOf(checks, { items: items(count, everyTenthFails) });
    expect(held(total + 40).usual.basis).toBe(usual);
    expect(held(2 * latest + 7)).toMatchObject({ state: "steady", latest: { basis: latest }, usual: { basis: latest + 7 } });
    expect(held(2 * latest - 1)).toMatchObject({ state: "too_little", usual: { basis: latest - 1 } });
    expect(held(0)).toMatchObject({ state: "too_little", latest: { value: null, basis: 0 }, ids: [], course: [] });
  });

  test("names a task once among the work behind it", () => {
    const twice = items(total, () => true).map((item, i) => ({ ...item, id: `t${Math.floor(i / 2)}` }));
    expect(signalOf(checks, { items: twice }).ids).toHaveLength(latest / 2);
  });

  test("before and after a date needs no lasting, only ten items on each side", () => {
    const split = parseSplit(dayAt(40), dayAt(79))!;
    const read = (counts: (place: number) => boolean, count = 80) => splitSignalOf(checks, { items: items(count, counts) }, split);
    expect(split).toEqual({ before: { from: dayAt(0), to: dayAt(39) }, after: { from: dayAt(40), to: dayAt(79) } });
    expect(read((i) => i < 40)).toMatchObject({ state: "worse", latest: { value: 0, basis: 40 }, usual: { value: 1, basis: 40 }, since: null });
    expect(read(() => true).state).toBe("steady");
    expect(read(() => true, 49).state).toBe("too_little");
  });
});

const signal = (key: SignalKey, state: SignalState, of: Partial<Signal> = {}): Signal => ({
  ...measureOf(key),
  latest: { value: 0.5, basis: 50, interval: { low: 0.4, high: 0.6 } },
  usual: { value: 0.9, basis: 150, interval: { low: 0.8, high: 0.95 } },
  state,
  since: null,
  ids: ["a", "b"],
  needed: 50,
  course: [],
  ...of,
});
const read = (states: Partial<Record<SignalKey, SignalState>>, split: InsightSignals["split"] = null): InsightSignals => ({ signals: SIGNALS.map(({ key }) => signal(key, states[key] ?? "steady")), split, waiting: 2 });
const said = (...of: Parameters<typeof read>) => words.headlineOf(read(...of));

describe("the sentence", () => {
  test("says steady when nothing changed, and on how many when some have too little data", () => {
    expect(said({})).toEqual({ tone: "steady", words: "Steady. Nothing is worse than usual." });
    expect(said({ timeToMerge: "too_little" }).words).toBe("Steady. Nothing is worse than usual in the 5 of 6 key figures with enough data.");
    expect(words.headlineOf({ signals: SIGNALS.map(({ key }) => signal(key, "too_little")), split: null })).toEqual({ tone: "too_little", words: "Too little data to say yet." });
  });

  test("says what is worse first, then what is better, and counts what it does not name", () => {
    expect(said({ firstCheckPassed: "worse" })).toEqual({ tone: "worse", words: "Something is wrong. Tasks pass their first check less often than usual." });
    expect(said({ timeToMerge: "better" })).toEqual({ tone: "better", words: "Better than usual: pull requests take less time to merge." });
    expect(said({ firstCheckPassed: "better", tasksReopened: "worse" }).words).toBe("Something is wrong. Tasks are reopened more often than usual. Better than usual: tasks pass their first check more often.");
    expect(said({ firstCheckPassed: "worse", firstReviewPassed: "worse", tasksReopened: "worse" }).words).toBe("Something is wrong. Tasks pass their first check less often and pull requests pass their first review less often than usual, and 1 more key figure is worse.");
  });

  test("reads the amount with the results: worse with any worse one, a trade-off with better ones, and by itself an alert", () => {
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "worse", timeToMerge: "better" })).toMatchObject({ tone: "worse", words: expect.stringMatching(/^Something is wrong\. Costs more and works worse: tasks pass/) });
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "better" })).toEqual({ tone: "trade_off", words: "Costs more and works better: tasks pass their first check more often than usual." });
    expect(said({ amountPerPullRequest: "worse" })).toEqual({ tone: "worse", words: "Something is wrong. A merged pull request costs more than usual." });
    const { rows } = words.signalsModel(read({ amountPerPullRequest: "worse", firstCheckPassed: "better" }));
    expect(rows.at(-1)).toMatchObject({ tone: "trade_off", state: "Trade-off" });
  });

  test("names the date in place of usual when one is picked", () => {
    const split = { before: { from: "2026-11-01", to: "2026-11-30" }, after: { from: "2026-12-01", to: "2026-12-30" } };
    expect(said({}, split).words).toBe("Steady. Nothing is worse than before 1 Dec 2026.");
    expect(said({ firstCheckPassed: "worse" }, split).words).toBe("Something is wrong. Tasks pass their first check less often than before 1 Dec 2026.");
    expect(words.signalsModel(read({}, split)).rows[0]).toMatchObject({ latest: { label: "After" }, usual: { label: "Before" } });
  });
});

test("a row says both values with their counts, since when, what is missing, and links to the work by its ids", () => {
  const { rows, waiting } = words.signalsModel({ signals: [signal("firstCheckPassed", "worse", { since: "2026-12-12" }), signal("firstReviewPassed", "too_little", { usual: { value: null, basis: 0, interval: null }, needed: 20 })], split: null, waiting: 1 });
  expect(rows[0]).toMatchObject({ latest: { value: "50%", basis: "50 checked tasks" }, usual: { value: "90%", basis: "150 checked tasks" }, state: "Worse", detail: "Since 12 Dec 2026", work: { href: "#/tasks?ids=a.b", words: "2 tasks" } });
  expect(rows[1]).toMatchObject({ usual: { value: "No data" }, state: "Too little data", detail: "Needs 20 reviewed pull requests in each value" });
  expect(new URLSearchParams(rows[1].work.href.split("?")[1]).get("author")).toBe("~any");
  expect(waiting.words).toBe("1 item waits on you, as of now");
});

describe("the date in the address", () => {
  const TODAY = "2026-12-30";
  const splitOf = (query: string) => splits.splitOf(new URLSearchParams(query), TODAY);

  test("one day runs through today and two are the range after it; any other word is no date", () => {
    expect(splitOf("split=2026-12-01")).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(splitOf("split=2026-12-01..2026-12-10")).toEqual({ from: "2026-12-01", to: "2026-12-10" });
    for (const query of ["", "split=soon", "split=2027-01-01", "split=2026-12-01T09"]) expect(splitOf(query)).toBeNull();
    expect(parseSplit("2026-12-29", TODAY)).toEqual({ before: { from: "2026-12-27", to: "2026-12-28" }, after: { from: "2026-12-29", to: TODAY } });
    expect(parseSplit("2026-12-01..2026-12-10", TODAY)!.before).toEqual({ from: "2026-11-21", to: "2026-11-30" });
  });

  test("Compare Periods takes its place, and a date saved ends the comparison and leaves the period", () => {
    expect(splitOf("compare=1&split=2026-12-01")).toBeNull();
    const changes = splits.splitChanges({ from: "2026-12-01", to: "2026-12-10" });
    expect(changes).toMatchObject({ split: "2026-12-01..2026-12-10", compare: null });
    expect(changes).not.toHaveProperty("days");
    expect({ ...splits.splitChanges(null), ...savedChanges([{ preset: "7" }]) }).toMatchObject({ split: null, days: "7" });
  });
});
