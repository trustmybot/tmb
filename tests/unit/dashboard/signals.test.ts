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
const { insightRead } = await import(path.join(INSIGHTS, "reads.ts"));
const periods = await import(path.join(INSIGHTS, "period.ts"));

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
    expect(stateAfter(first + (LASTING_STEPS - 1) * step - 1)).toMatchObject({ state: "may_be_worse", since: expect.any(String) });
  });

  test("may be a change when the intervals overlap and hold neither the other's value, once that lasted", () => {
    const usualReopened = (place: number) => place % 17 === 0 && place < 9 * 17;
    /** 9 of the 150 usual tasks, and 8 of the latest 50, the newest `calm` of which hold none. */
    const reopened = (calm: number) => signalOf(measureOf("tasksReopened"), { items: items(200, (i) => (i < 150 ? usualReopened(i) : i < 200 - calm && i >= 192 - calm)) });
    const lasted = reopened(2 * step);
    expect(lasted).toMatchObject({ latest: { value: 8 / 50, basis: 50 }, usual: { value: 9 / 150, basis: 150 }, state: "may_be_worse", since: expect.any(String) });
    expect(lasted.latest.interval!.low).toBeLessThan(lasted.usual.interval!.high);
    expect(reopened(0)).toMatchObject({ latest: { value: 8 / 50 }, usual: { value: 9 / 150 }, state: "steady", since: null });
  });

  test("of a median may be a change by the same rule, after a date without lasting", () => {
    const merge = measureOf("timeToMerge");
    const split = parseSplit(`${dayAt(40)}..${dayAt(79)}`, dayAt(79))!;
    const after = (add: number) => splitSignalOf(merge, { items: Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, day: dayAt(i), value: ((i * 7) % 40) + (i < 40 ? 0 : add) })) }, split);
    expect([0, 10, -10, 60, -60].map((add) => after(add).state)).toEqual(["steady", "may_be_worse", "may_be_better", "worse", "better"]);
    expect(after(10).latest.interval!.low).toBeLessThan(after(10).usual.interval!.high);
    expect(after(10).since).toBeNull();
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
    const split = parseSplit(`${dayAt(40)}..${dayAt(79)}`, dayAt(79))!;
    const read = (counts: (place: number) => boolean, count = 80) => splitSignalOf(checks, { items: items(count, counts) }, split);
    expect(split).toEqual({ before: { from: dayAt(0), to: dayAt(39) }, after: { from: dayAt(40), to: dayAt(79) } });
    expect(read((i) => i < 40)).toMatchObject({ state: "worse", latest: { value: 0, basis: 40 }, usual: { value: 1, basis: 40 }, since: null });
    expect(read(() => true).state).toBe("steady");
    expect(read((i) => (i < 40 ? i % 10 !== 0 : i % 4 !== 0)).state).toBe("may_be_worse");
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

  test("says a likely change as one, after a clear one of its kind, and then never that nothing is worse", () => {
    expect(said({ tasksReopened: "may_be_worse" })).toEqual({ tone: "may_be_worse", words: "Worth a look. Tasks may be reopened more often than usual." });
    expect(said({ timeToMerge: "may_be_better" })).toEqual({ tone: "may_be_better", words: "May be better than usual: pull requests take less time to merge." });
    expect(said({ firstCheckPassed: "may_be_better", firstReviewPassed: "better", tasksReopened: "may_be_worse", timeToMerge: "worse" })).toEqual({
      tone: "worse",
      words: "Something is wrong. Pull requests take longer to merge than usual. Worth a look. Tasks may be reopened more often than usual. Better than usual: pull requests pass their first review more often. May be better than usual: tasks pass their first check more often.",
    });
    expect(said({ firstReviewPassed: "better", tasksReopened: "may_be_worse" }).tone).toBe("may_be_worse");
    expect(said({ firstCheckPassed: "may_be_worse", firstReviewPassed: "may_be_worse", tasksReopened: "may_be_worse" }).words).toBe("Worth a look. Tasks may pass their first check less often and pull requests may pass their first review less often than usual, and 1 more key figure may be worse.");
  });

  test("pairs the amount with the results only when both changed clearly", () => {
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "may_be_worse" }).words).toBe("Something is wrong. The amount per merged pull request is higher than usual. Worth a look. Tasks may pass their first check less often than usual.");
    expect(said({ amountPerPullRequest: "may_be_worse", firstCheckPassed: "worse" }).words).toBe("Something is wrong. Tasks pass their first check less often than usual. Worth a look. The amount per merged pull request may be higher than usual.");
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "may_be_better" }).tone).toBe("worse");
    expect(said({ amountPerPullRequest: "may_be_worse", firstCheckPassed: "better" }).tone).toBe("may_be_worse");
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "better", tasksReopened: "may_be_worse" })).toEqual({
      tone: "trade_off",
      words: "A higher amount and better results: tasks pass their first check more often than usual. Worth a look. Tasks may be reopened more often than usual.",
    });
  });

  test("reads the amount with the results: worse with any worse one, a trade-off with better ones, and by itself an alert", () => {
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "worse", timeToMerge: "better" })).toMatchObject({ tone: "worse", words: expect.stringMatching(/^Something is wrong\. A higher amount and worse results: tasks pass/) });
    expect(said({ amountPerPullRequest: "worse", firstCheckPassed: "better" })).toEqual({ tone: "trade_off", words: "A higher amount and better results: tasks pass their first check more often than usual." });
    expect(said({ amountPerPullRequest: "worse" })).toEqual({ tone: "worse", words: "Something is wrong. The amount per merged pull request is higher than usual." });
    const { rows } = words.signalsModel(read({ amountPerPullRequest: "worse", firstCheckPassed: "better" }));
    expect(rows.at(-1)).toMatchObject({ tone: "trade_off", state: "Trade-off" });
  });

  test("compares with what was in the days before when days are picked, in every form", () => {
    const split = { before: { from: "2026-11-01", to: "2026-11-30" }, after: { from: "2026-12-01", to: "2026-12-30" } };
    const forms: [Parameters<typeof read>[0], string][] = [
      [{}, "Steady. Nothing is worse than in the days before."],
      [{ timeToMerge: "too_little" }, "Steady. Nothing in the 5 of 6 key figures with enough data is worse than in the days before."],
      [{ firstCheckPassed: "worse" }, "Something is wrong. Tasks pass their first check less often than in the days before."],
      [{ firstReviewPassed: "worse" }, "Something is wrong. Pull requests pass their first review less often than in the days before."],
      [{ remoteFailedAfterReview: "worse" }, "Something is wrong. Remote checks fail more often after a passed review than in the days before."],
      [{ tasksReopened: "worse" }, "Something is wrong. Tasks are reopened more often than in the days before."],
      [{ timeToMerge: "worse" }, "Something is wrong. Pull requests take longer to merge than in the days before."],
      [{ amountPerPullRequest: "worse" }, "Something is wrong. The amount per merged pull request is higher than in the days before."],
      [{ firstCheckPassed: "worse", firstReviewPassed: "worse", tasksReopened: "worse" }, "Something is wrong. Tasks pass their first check less often and pull requests pass their first review less often than in the days before, and 1 more key figure is worse."],
      [{ amountPerPullRequest: "worse", tasksReopened: "worse" }, "Something is wrong. A higher amount and worse results: tasks are reopened more often than in the days before."],
      [{ amountPerPullRequest: "worse", tasksReopened: "better" }, "A higher amount and better results: tasks are reopened less often than in the days before."],
      [{ tasksReopened: "may_be_worse" }, "Worth a look. Tasks may be reopened more often than in the days before."],
      [{ timeToMerge: "better" }, "Better than in the days before: pull requests take less time to merge."],
      [{ amountPerPullRequest: "may_be_better" }, "May be better than in the days before: the amount per merged pull request is lower."],
    ];
    for (const [states, sentence] of forms) expect(said(states, split).words).toBe(sentence);
    expect(words.signalsModel(read({}, split)).rows[0]).toMatchObject({ latest: { label: "Picked days" }, usual: { label: "Days before" } });
    expect(words.signalsModel(read({}, split)).subtitle).toBe("1 Dec to 30 Dec 2026 against 1 Nov to 30 Nov 2026");
  });

  test("compares one day picked with the day before it", () => {
    const split = parseSplit("2026-12-29", "2026-12-30");
    const forms: [Parameters<typeof read>[0], string][] = [
      [{}, "Steady. Nothing is worse than on the day before."],
      [{ tasksReopened: "worse" }, "Something is wrong. Tasks are reopened more often than on the day before."],
      [{ timeToMerge: "better" }, "Better than on the day before: pull requests take less time to merge."],
    ];
    for (const [states, sentence] of forms) expect(said(states, split).words).toBe(sentence);
    const model = words.signalsModel(read({}, split));
    expect(model.rows[0]).toMatchObject({ latest: { label: "Picked day" }, usual: { label: "Day before" } });
    expect(model.subtitle).toBe("29 Dec 2026 against 28 Dec 2026");
  });
});

test("a row says both values with their counts, since when, what is missing, and links to the work by its ids", () => {
  const { rows, waiting } = words.signalsModel({ signals: [signal("firstCheckPassed", "worse", { since: "2026-12-12" }), signal("firstReviewPassed", "too_little", { usual: { value: null, basis: 0, interval: null }, needed: 20 })], split: null, waiting: 1 });
  expect(rows[0]).toMatchObject({ latest: { value: "50%", basis: "50 checked tasks" }, usual: { value: "90%", basis: "150 checked tasks" }, state: "Worse", detail: "Since 12 Dec 2026", work: { href: "#/tasks?ids=a.b", words: "2 tasks" } });
  expect(rows[1]).toMatchObject({ usual: { value: "No data" }, state: "Too little data", detail: "Needs 20 reviewed pull requests in each value" });
  expect(new URLSearchParams(rows[1].work.href.split("?")[1]).get("author")).toBe("~any");
  expect(words.signalsModel(read({ tasksReopened: "may_be_worse", timeToMerge: "may_be_better" })).rows.map(({ state }: { state: string }) => state)).toEqual(["Steady", "Steady", "Steady", "May be worse", "May be better", "Steady"]);
  expect(waiting.words).toBe("1 item waits on you, as of now");
});

describe("the days the signals compare", () => {
  const TODAY = "2026-12-30";

  test("a day or a range stands against as many days right before it", () => {
    expect(parseSplit("2026-12-29", TODAY)).toEqual({ before: { from: "2026-12-28", to: "2026-12-28" }, after: { from: "2026-12-29", to: "2026-12-29" } });
    expect(parseSplit("2026-12-01..2026-12-10", TODAY)!.before).toEqual({ from: "2026-11-21", to: "2026-11-30" });
  });

  test("a period of centuries answers at once, from the earliest day that can be named, and draws nothing before the first item", () => {
    const start = performance.now();
    const split = parseSplit(`0001-01-01..${TODAY}`, TODAY)!;
    const { course, usual, latest } = splitSignalOf(measureOf("firstCheckPassed"), { items: [{ id: "t", day: "2026-12-20", value: 1 }] }, split);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(split.before).toEqual({ from: "0000-01-01", to: "0000-12-31" });
    expect(course.map(({ from, to }) => [from, to])).toEqual([["2026-12-20", "2026-12-20"], ["2026-12-21", "2026-12-27"], ["2026-12-28", TODAY]]);
    expect([usual.basis, latest.basis]).toEqual([0, 1]);
  });

  test("a course of a day and the day before it is drawn by the day", () => {
    const { course } = splitSignalOf(measureOf("firstCheckPassed"), { items: ["2026-12-28", "2026-12-29"].map((day) => ({ id: day, day, value: 1 })) }, parseSplit("2026-12-29", TODAY)!);
    expect(course.map(({ from, basis }) => [from, basis])).toEqual([["2026-12-28", 1], ["2026-12-29", 1]]);
  });

  test("the read is sent the days of a single period the address names; none for the default, All time or compared periods", () => {
    const sent = (query: string) => {
      const params = new URLSearchParams(query);
      const scope = { period: periods.periodOf(params, TODAY), compared: periods.comparedPeriods(params, TODAY), isPicked: periods.namesPeriod(params, TODAY), today: TODAY, filters: {} };
      return new URLSearchParams(insightRead("signals", scope, 0, null).split("?")[1]).get("split");
    };
    expect(sent("days=7")).toBe("2026-12-24..2026-12-30");
    expect(sent("days=30")).toBe("2026-12-01..2026-12-30");
    expect(sent("days=last-week")).toBe("2026-12-21..2026-12-27");
    expect(sent("days=2026-q3")).toBe("2026-07-01..2026-09-30");
    expect(sent("from=2026-12-01&to=2026-12-10")).toBe("2026-12-01..2026-12-10");
    expect(sent("from=2026-12-01&to=2026-12-01")).toBe("2026-12-01");
    for (const query of ["", "days=all", "days=soon", "split=2026-12-01", "compare=1", "compare=1&days=7&p1_days=30"]) expect(sent(query)).toBeNull();
  });

  test("Back to default drops every period and the comparison, and nothing else", () => {
    const dropped = Object.entries(periods.defaultChanges());
    expect(dropped.every(([, value]) => value === null)).toBe(true);
    expect(dropped.map(([name]) => name)).toEqual(expect.arrayContaining(["compare", "days", "from", "to", "p1_days", "p1_from", "p1_to", "p6_days"]));
    expect(dropped.map(([name]) => name)).not.toContain("role");
  });
});
