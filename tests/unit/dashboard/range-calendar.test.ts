// The dashboard's range calendar: one click makes a period of one day and a second makes it a range, its ends cancel it, a day inside shortens it and a day outside starts the next period, four buttons open wheel pickers of ranges, each period keeps its number and
// its colour, pointing at one fades the others, the month and year wheel pickers turn the calendar, Save alone hands the
// periods over, and all of it by keyboard; with the days' arithmetic, and the period colours in the skin.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CalendarStep } from "./range-calendar-render.ts";
import { stepNamed } from "./steps-fixtures.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
// A non-literal path keeps the page, which the dashboard's own tsconfig checks, out of the root typecheck.
const days = await import(path.join(WEB, "ui", "days.ts"));
const picking = await import(path.join(WEB, "ui", "rangePicking.ts"));
const { MAX_PERIODS } = (await import(path.join(WEB, "views", "insights", "period.ts"))) as { MAX_PERIODS: number };

let steps: CalendarStep[];

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "range-calendar-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`range-calendar-render.ts exited ${code}: ${err}`);
  steps = JSON.parse(out) as CalendarStep[];
});

const step = (name: string) => stepNamed(steps, name);
const RANGE = ["2026-12-07: start 1", "2026-12-08: between 1", "2026-12-09: between 1", "2026-12-10: end 1"];
const NONE = { days: [], rows: ["1 | Period 1 | No days yet"], saveDisabled: true };

describe("picking a range", () => {
  test("the menu opens on the calendar: two months, the period in force numbered on its first day and in the list", () => {
    expect(step("opens")).toMatchObject({ open: true, months: ["November 2026", "December 2026"], numbers: ["2026-12-16: 1"], rows: ["1 | Period 1 | 16 Dec to 22 Dec 2026 | 7 days"], groups: ["Days: Last 7 days", "Week", "Month", "Quarter"], pressed: ["Days: Last 7 days"], saveDisabled: false });
  });

  test("the calendar has no heading and no line naming the current selection, and its menu of one setting no tile", () => {
    expect(step("opens")).toMatchObject({ heading: [], tiles: 0 });
  });

  test("two clicks make a range that starts on the earlier day, whichever came first", () => {
    expect(step("click 7 Dec")).toMatchObject({ days: RANGE, rows: ["1 | Period 1 | 7 Dec to 10 Dec 2026 | 4 days"] });
    expect(step("pick 10 Dec").days).toEqual(RANGE);
    expect(step("pick 7 Dec second").days).toEqual(RANGE);
  });

  test("a click on either end cancels the range, and so does the same day after one click", () => {
    for (const name of ["click the last day of the range in force", "click the start again", "click the end again", "click 10 Dec again"]) expect(step(name)).toMatchObject(NONE);
  });

  test("a click inside a whole range moves its end there, and a click on the new end clears it", () => {
    expect(step("click inside the range").rows).toEqual(["1 | Period 1 | 1 Aug to 5 Aug 2026 | 5 days"]);
    expect(step("click its new end")).toMatchObject(NONE);
    const week = { from: "2026-12-01", to: "2026-12-07" };
    const click = (day: string) => picking.pickDay(picking.startPicking([week]), day, [], 6);
    expect(click("2026-12-05")).toEqual({ slots: [{ from: "2026-12-01", to: "2026-12-05" }], active: 0, pivot: null });
    for (const end of ["2026-12-01", "2026-12-07"]) expect(click(end)).toEqual({ slots: [null], active: 0, pivot: null });
    for (const outside of ["2026-11-30", "2026-12-08"]) expect(click(outside)).toEqual({ slots: [week, { from: outside, to: outside }], active: 1, pivot: outside });
  });

  test("with several periods a click inside shortens the one being edited alone, even on another's end", () => {
    const first = { from: "2026-12-01", to: "2026-12-10" };
    const edited = { from: "2026-12-05", to: "2026-12-20" };
    const click = (day: string) => picking.pickDay(picking.startPicking([first, edited]), day, [], 6).slots;
    expect(click("2026-12-10")).toEqual([first, { from: "2026-12-05", to: "2026-12-10" }]);
    expect(click("2026-12-03")).toEqual([first, edited, { from: "2026-12-03", to: "2026-12-03" }]);
  });

  test("a click inside a preset range shortens it to dates; All time with no known first day cannot be shortened, so it is kept", () => {
    const presets = (from: string | null) => [{ group: null, key: "all", label: "All time", span: { from, to: "2026-12-22" } }];
    const click = (from: string | null) => picking.pickDay(picking.startPicking([{ preset: "all" }]), "2026-12-10", presets(from), 6);
    expect(click("2026-11-02").slots).toEqual([{ from: "2026-11-02", to: "2026-12-10" }]);
    expect(click(null)).toEqual({ slots: [{ preset: "all" }, { from: "2026-12-10", to: "2026-12-10" }], active: 1, pivot: "2026-12-10" });
  });

  test("a click outside a whole range keeps it and starts the next period, which a second click completes", () => {
    expect(step("click elsewhere")).toMatchObject({ days: [...RANGE, "2026-12-14: single 2"], rows: ["1 | Period 1 | 7 Dec to 10 Dec 2026 | 4 days", "2 | Period 2 | 14 Dec 2026 | 1 day"], saveDisabled: false });
    expect(step("complete elsewhere")).toMatchObject({ days: [...RANGE, "2026-12-14: start 2", "2026-12-15: end 2"], rows: ["1 | Period 1 | 7 Dec to 10 Dec 2026 | 4 days", "2 | Period 2 | 14 Dec to 15 Dec 2026 | 2 days"], saveDisabled: false });
    const click = (state: unknown, day: string) => picking.pickDay(state, day, [], 6);
    const week = { from: "2026-12-01", to: "2026-12-07" };
    const started = click(picking.startPicking([week]), "2026-12-08");
    expect(started).toEqual({ slots: [week, { from: "2026-12-08", to: "2026-12-08" }], active: 1, pivot: "2026-12-08" });
    expect(click(started, "2026-12-12").slots).toEqual([week, { from: "2026-12-08", to: "2026-12-12" }]);
    expect(click(started, "2026-12-07").slots).toEqual([week, { from: "2026-12-07", to: "2026-12-08" }]);
    expect(click(started, "2026-12-08")).toEqual(picking.startPicking([week]));
  });

  test("a preset range is kept by a click outside it, as any other", () => {
    const presets = [{ group: "Week", key: "last-week", label: "Last week", span: { from: "2026-12-14", to: "2026-12-20" } }];
    expect(picking.pickDay(picking.startPicking([{ preset: "last-week" }]), "2026-12-10", presets, 6)).toEqual({ slots: [{ preset: "last-week" }, { from: "2026-12-10", to: "2026-12-10" }], active: 1, pivot: "2026-12-10" });
  });

  test("after one click, the pointed day previews the range either way, on the same day elements, and Save is on with no hint", () => {
    expect(step("point at 7 Dec")).toMatchObject({ sameDays: true, days: ["2026-12-07: preview start", "2026-12-08: preview between", "2026-12-09: preview between", "2026-12-10: single 1, preview end"] });
    expect(step("point at 12 Dec")).toMatchObject({ sameDays: true, days: ["2026-12-10: single 1, preview start", "2026-12-11: preview between", "2026-12-12: preview end"] });
    expect(step("click 10 Dec")).toMatchObject({ saveDisabled: false, note: "", rows: ["1 | Period 1 | 10 Dec 2026 | 1 day"] });
  });

  test("one click and Save hand over that one day, alone or after a whole period", () => {
    const day = { from: "2026-12-14", to: "2026-12-14" };
    expect(step("opens on no period")).toMatchObject(NONE);
    expect(step("pick 14 Dec alone")).toMatchObject({ days: ["2026-12-14: single 1"], rows: ["1 | Period 1 | 14 Dec 2026 | 1 day"], saveDisabled: false });
    expect(step("save 14 Dec alone")).toMatchObject({ open: false });
    expect(step("save 14 Dec alone").saved.at(-1)).toEqual([day]);
    expect(step("focus 14 Dec").focus).toBe("14 Dec 2026, the one day of Period 2");
    expect(step("save 14 Dec beside the week").saved.at(-1)).toEqual([{ from: "2026-12-01", to: "2026-12-07" }, day]);
  });

  test("the first click on the default, inside it, at an end of it or outside it, leaves that one day alone with Save on, and a second makes a range", () => {
    for (const [at, date, words, range] of [["inside", "2026-12-18", "18 Dec", "18 Dec to 20 Dec 2026 | 3 days"], ["at an end of", "2026-12-16", "16 Dec", "16 Dec to 20 Dec 2026 | 5 days"], ["outside", "2026-12-10", "10 Dec", "10 Dec to 20 Dec 2026 | 11 days"]] as const) {
      expect(step(`opens on the default for ${at} it`)).toMatchObject({ rows: step("opens").rows, saveDisabled: false });
      expect(step(`click ${at} the default`)).toMatchObject({ days: [`${date}: single 1`], rows: [`1 | Period 1 | ${words} 2026 | 1 day`], saveDisabled: false, note: "" });
      expect(step(`click 20 Dec after ${at} the default`).rows).toEqual([`1 | Period 1 | ${range}`]);
    }
    const presets = [{ group: "Days", key: "7", label: "Last 7 days", span: { from: "2026-12-16", to: "2026-12-22" } }];
    const opened = picking.startPicking([{ preset: "7" }], true);
    for (const day of ["2026-12-16", "2026-12-18", "2026-12-22", "2026-12-10"]) {
      const clicked = picking.pickDay(opened, day, presets, 1);
      expect(clicked).toEqual({ slots: [{ from: day, to: day }], active: 0, pivot: day });
      expect(picking.pickDay(clicked, day, presets, 1)).toEqual(picking.startPicking([]));
    }
    expect(picking.wholePeriods(opened)).toEqual([{ preset: "7" }]);
    expect(picking.removePeriod(opened, 0)).toEqual(picking.startPicking([]));
  });

  test("a preset chosen over the default is a pick: a click inside it shortens it, one on an end clears it and one outside starts the next", () => {
    expect(step("click inside Last week").rows).toEqual(["1 | Period 1 | 14 Dec to 16 Dec 2026 | 3 days"]);
    const presets = [{ group: "Week", key: "last-week", label: "Last week", span: { from: "2026-12-14", to: "2026-12-20" } }];
    const chosen = picking.pickPreset(picking.startPicking([{ preset: "7" }], true), { preset: "last-week" });
    expect(picking.pickDay(chosen, "2026-12-20", presets, 6)).toEqual(picking.startPicking([]));
    expect(picking.pickDay(chosen, "2026-12-10", presets, 6).slots).toEqual([{ preset: "last-week" }, { from: "2026-12-10", to: "2026-12-10" }]);
  });

  test("a saved single day opened again is a whole period: a click on it clears it, one on another day starts the next", () => {
    const day = { from: "2026-12-14", to: "2026-12-14" };
    const click = (on: string) => picking.pickDay(picking.startPicking([day]), on, [], 6);
    expect(click("2026-12-14")).toEqual(picking.startPicking([]));
    expect(click("2026-12-16")).toEqual({ slots: [day, { from: "2026-12-16", to: "2026-12-16" }], active: 1, pivot: "2026-12-16" });
  });

  test("Save hands the periods over and closes; Escape and a press outside close with nothing saved", () => {
    expect(step("opens to press outside").open).toBe(true);
    expect(step("press outside").open).toBe(false);
    expect(step("Escape closes unsaved")).toMatchObject({ open: false, saved: [], focus: "Period: Last 7 days" });
    expect(step("opens again").rows).toEqual(step("opens").rows);
    expect(step("save")).toMatchObject({ open: false, saved: [[{ preset: "7" }, { from: "2026-02-05", to: "2026-03-30" }]], focus: "Period: Last 7 days" });
  });
});

describe("several periods", () => {
  test("a preset range can fill a period once its first day is clicked", () => {
    expect(step("start the next period").rows).toEqual(["1 | Period 1 | 14 Dec to 15 Dec 2026 | 2 days", "2 | Period 2 | 17 Dec 2026 | 1 day"]);
    const both = step("fill it with last month");
    expect(both).toMatchObject({ numbers: ["2026-11-01: 2", "2026-12-14: 1"], pressed: ["Month: Last month"], wheelPicker: null, focus: "Month: Last month", rows: ["1 | Period 1 | 14 Dec to 15 Dec 2026 | 2 days", "2 | Period 2 | 1 Nov to 30 Nov 2026 | 30 days"] });
    expect(both.days).toHaveLength(32);
  });

  test("a hint shows only after a click refused at the most periods, and goes with the next change", () => {
    const { days, rows } = step("complete elsewhere");
    expect(step("click a third at the most")).toMatchObject({ days, rows, note: "2 periods at most." });
    expect(step("click outside both").rows).toEqual(step("fill it with last month").rows);
    const firstRefused = steps.findIndex(({ note }) => note !== "");
    expect(steps[firstRefused]!.step).toBe("click a third at the most");
    expect(step("remove the first range").note).toBe("");
  });

  test("a preset replaces a whole period, and after a click outside it fills the new one, leaving the first, and Save hands both over", () => {
    expect(step("choose Last week")).toMatchObject({ rows: ["1 | Period 1 | 14 Dec to 20 Dec 2026 | 7 days"], pressed: ["Week: Last week"], wheelPicker: null, focus: "Week: Last week", saveDisabled: false });
    expect(step("choose this quarter").rows).toEqual(["1 | Period 1 | 14 Dec to 20 Dec 2026 | 7 days", "2 | Period 2 | 1 Oct to 22 Dec 2026 | 83 days"]);
    expect(step("save the presets").saved.at(-1)).toEqual([{ preset: "last-week" }, { from: "2026-10-01", to: "2026-12-22", quarter: true }]);
  });

  test("a preset replaces the period being edited, whether empty, begun by one click or whole, and leaves the others", () => {
    const week = { from: "2026-12-01", to: "2026-12-07" };
    const preset = { preset: "7" };
    expect(picking.pickPreset(picking.startPicking([]), preset)).toEqual({ slots: [preset], active: 0, pivot: null });
    expect(picking.pickPreset(picking.pickDay(picking.startPicking([]), "2026-12-03", [], 6), preset)).toEqual({ slots: [preset], active: 0, pivot: null });
    expect(picking.pickPreset(picking.pickDay(picking.startPicking([week]), "2026-12-10", [], 6), preset)).toEqual({ slots: [week, preset], active: 1, pivot: null });
    expect(picking.pickPreset(picking.startPicking([{ preset: "30" }]), preset)).toEqual({ slots: [preset], active: 0, pivot: null });
    expect(picking.pickPreset(picking.startPicking([week, { preset: "30" }]), preset)).toEqual({ slots: [week, preset], active: 1, pivot: null });
  });

  test("at the most periods a preset still replaces the one being edited", () => {
    expect(step("choose Last month at the most")).toMatchObject({ rows: [step("All time").rows[0]!, "2 | Period 2 | 1 Nov to 30 Nov 2026 | 30 days"], wheelPicker: null, note: "" });
  });

  test("a range cleared while another stands leaves no empty row", () => {
    const [first, second] = [{ from: "2026-11-01", to: "2026-11-05" }, { from: "2026-12-01", to: "2026-12-05" }];
    const both = picking.startPicking([first, second]);
    expect(picking.pickDay(both, "2026-12-05", [], 6)).toEqual(picking.startPicking([first]));
    expect(picking.pickDay(both, "2026-11-05", [], 6)).toEqual(picking.startPicking([second]));
  });

  test("removing another period leaves a day begun by one click open to its second click, at its new number", () => {
    const [first, second] = [{ from: "2026-11-01", to: "2026-11-05" }, { from: "2026-12-01", to: "2026-12-05" }];
    const click = (on: string, from: unknown) => picking.pickDay(from, on, [], 6);
    const begun = click("2026-12-10", picking.startPicking([first]));
    const alone = picking.removePeriod(begun, 0);
    expect(alone).toEqual({ slots: [{ from: "2026-12-10", to: "2026-12-10" }], active: 0, pivot: "2026-12-10" });
    expect(click("2026-12-14", alone)).toEqual(picking.startPicking([{ from: "2026-12-10", to: "2026-12-14" }]));
    expect(click("2026-12-10", alone)).toEqual(picking.startPicking([]));
    const third = picking.removePeriod(click("2026-12-10", picking.startPicking([first, second])), 0);
    expect(click("2026-12-08", third)).toEqual(picking.startPicking([second, { from: "2026-12-08", to: "2026-12-10" }]));
    expect(click("2026-12-10", third)).toEqual(picking.startPicking([second]));
  });

  test("removing the period begun by one click clears it, and the next click starts another", () => {
    const week = { from: "2026-12-01", to: "2026-12-07" };
    const removed = picking.removePeriod(picking.pickDay(picking.startPicking([week]), "2026-12-10", [], 6), 1);
    expect(removed).toEqual(picking.startPicking([week]));
    for (const day of ["2026-12-14", "2026-12-10"]) expect(picking.pickDay(removed, day, [], 6)).toEqual({ slots: [week, { from: day, to: day }], active: 1, pivot: day });
  });

  test("six periods can be picked and saved, each with a number on the calendar and in the list", () => {
    const six = step("pick its last day");
    expect(step("click for a seventh")).toMatchObject({ days: six.days, rows: six.rows, note: `${MAX_PERIODS} periods at most.` });
    expect(six.rows.map((row) => row.split(" | ").slice(0, 2))).toEqual([1, 2, 3, 4, 5, 6].map((n) => [`${n}`, `Period ${n}`]));
    expect(six.numbers).toEqual([1, 3, 5, 7, 9, 11].map((from, i) => `2026-12-${String(from).padStart(2, "0")}: ${i + 1}`));
    expect((step("save the six").saved.at(-1) as unknown[]).length).toBe(6);
  });

  test("no period has a pattern, on a day between, an end day, a faded day or in the list", () => {
    for (const name of ["pick its last day", "fill it with last month", "opens on Period 4", "opens on one day of Period 4", "fade Period 4", "point at Period 1 on the calendar"]) expect([name, step(name).drawings]).toEqual([name, 0]);
  });

  test("pointing at a period, on the calendar, in the list or by keyboard focus, fades every other one", () => {
    const faded = (name: string) => [...new Set(step(name).days.filter((d) => d.endsWith("faded")).map((d) => d.match(/: \w+ (\d)/)![1]))];
    expect([faded("point at Period 1 on the calendar"), step("point at Period 1 on the calendar").fadedRows]).toEqual([["2"], ["2"]]);
    expect([faded("point at Period 2's row"), step("point at Period 2's row").fadedRows]).toEqual([["1"], ["1"]]);
    expect(faded("focus Period 1 by keyboard")).toEqual(["2"]);
    for (const name of ["pointer leaves the days", "pointer leaves the row"]) expect([faded(name), step(name).fadedRows]).toEqual([[], []]);
    expect(step("point at Period 1 on the calendar").sameDays).toBe(true);
  });

  test("a faded period keeps its number on the calendar and its number and words in the list", () => {
    const { numbers, rows } = step("click outside both");
    expect([numbers.length, rows.length]).toEqual([2, 2]);
    for (const name of ["point at Period 1 on the calendar", "point at Period 2's row"]) expect(step(name)).toMatchObject({ numbers, rows });
  });

  test("removing a period closes the gap in the numbers", () => {
    expect(step("remove Period 1")).toMatchObject({ numbers: ["2026-11-01: 1"], rows: ["1 | Period 1 | 1 Nov to 30 Nov 2026 | 30 days"] });
  });

  test("a day two periods share shows both, an end before a day between, and the highlighted period alone", () => {
    const spans = [{ from: "2026-12-01", to: "2026-12-10" }, { from: "2026-12-08", to: "2026-12-20" }];
    const shown = (day: string, highlighted: number | null) => picking.paintDay(day, spans, highlighted).map(({ slot, part, faded }: { slot: number; part: string; faded: boolean }) => `${slot + 1} ${part}${faded ? " faded" : ""}`);
    expect(shown("2026-12-09", null)).toEqual(["1 between", "2 between"]);
    expect(shown("2026-12-08", null)).toEqual(["2 start"]);
    expect(shown("2026-12-08", 0)).toEqual(["1 between"]);
    expect(shown("2026-12-15", 0)).toEqual(["2 between faded"]);
    expect(shown("2026-12-25", null)).toEqual([]);
  });
});

describe("the wheel pickers of ranges", () => {
  test("a group's button opens one wheel picker of its ranges, the pick closes it, and one wheel picker is open at a time", () => {
    expect(step("open Month")).toMatchObject({ wheelPickerItems: [["This month", "Last month"]], wheelPicker: ["This month"], focus: "Month" });
    expect(step("open Days").wheelPickerItems).toEqual([["Last 7 days"]]);
    expect(step("open Week instead").wheelPickerItems).toEqual([["Last week"]]);
    expect(step("press outside Week")).toMatchObject({ open: true, wheelPicker: null });
  });

  test("All time is a button in the bottom row that fills the period being edited, and no group names it", () => {
    expect(step("opens").foot).toEqual(["All time", "Save"]);
    expect(step("All time")).toMatchObject({ pressed: ["All time"], groups: ["Days", "Week", "Month", "Quarter"], focus: "All time", rows: ["1 | Period 1 | 1 Jul to 20 Aug 2026 | 51 days", "2 | Period 2 | Through 22 Dec 2026"] });
    expect(picking.presetGroupPick({ preset: "all" }, [{ group: null, key: "all", label: "All time", span: { from: null, to: "2026-12-22" } }], "2026-12-22")).toBeNull();
  });

  test("an action stands in the bottom row between All time and Save, all of one size, and a press runs it alone", () => {
    const opened = step("opens with an action");
    expect(opened).toMatchObject({ foot: ["All time", "Back to default", "Save"], otherSizes: [], acted: 0 });
    expect(step("press the action")).toMatchObject({ open: false, acted: 1, saved: opened.saved });
    expect(/\.tmb-calendar-foot \{[^}]*flex-wrap: wrap;/.test(SKIN)).toBe(true);
  });

  test("Quarter opens on the current quarter, quarters on the left and years on the right", () => {
    expect(step("open Quarter")).toMatchObject({ wheelPickerItems: [["Q1", "Q2", "Q3", "Q4"], ["2025", "2026"]], wheelPicker: ["Q3", "2026"], afterToday: ["Q4"], focus: "Quarter" });
  });

  test("a quarter not started is struck through and cannot be picked, by pointer or by keyboard, and the wheel picker turns back", () => {
    expect(step("click a quarter not started")).toMatchObject({ wheelPicker: ["Q3", "2026"], rows: NONE.rows });
    expect(step("ArrowDown to a quarter not started").wheelPicker).toEqual(["Q4", "2026"]);
    expect(step("Enter on a quarter not started")).toMatchObject({ wheelPicker: ["Q4", "2026"], rows: NONE.rows });
    expect(step("the quarters settle").wheelPicker).toEqual(["Q3", "2026"]);
  });

  test("a quarter picked closes the wheel picker, turns the calendar to it and names it on the button; the current one ends today", () => {
    expect(step("turn the year")).toMatchObject({ wheelPicker: ["Q3", "2025"], afterToday: [], rows: NONE.rows });
    expect(step("pick Q2")).toMatchObject({ wheelPicker: null, focus: "Quarter: Q2 2025", pressed: ["Quarter: Q2 2025"], months: ["May 2025", "June 2025"], rows: ["1 | Period 1 | 1 Apr to 30 Jun 2025 | 91 days"] });
    expect(step("Escape leaves the quarter")).toMatchObject({ open: true, wheelPicker: null, rows: step("pick Q2").rows });
    expect(step("Enter picks this quarter")).toMatchObject({ pressed: ["Quarter: Q3 2026"], rows: ["1 | Period 1 | 1 Jul to 20 Aug 2026 | 51 days"] });
  });
});

describe("the month and year wheel picker", () => {
  test("one button opens a month and a year, and the calendar keeps its months while a wheel picker turns", () => {
    const opened = step("open the wheel picker");
    expect(opened).toMatchObject({ wheelPicker: ["November", "2026"], focus: "Month", months: ["November 2026", "December 2026"] });
    expect(step("ArrowUp")).toMatchObject({ wheelPicker: ["October", "2026"], months: opened.months, sameDays: true });
    expect(step("click 2025")).toMatchObject({ wheelPicker: ["December", "2025"], months: opened.months, sameDays: true });
    expect(step("click December")).toMatchObject({ wheelPicker: ["December", "2025"], months: opened.months, sameDays: true });
    expect(step("click March")).toMatchObject({ wheelPicker: ["March", "2025"], months: opened.months, sameDays: true });
  });

  test("the calendar turns once, to the month and year in the middle band, when the wheel pickers have rested", () => {
    expect(step("the wheel picker rests on October")).toMatchObject({ wheelPicker: ["October", "2026"], months: ["October 2026", "November 2026"], sameDays: false });
    expect(step("the wheel picker rests on March")).toMatchObject({ wheelPicker: ["March", "2025"], months: ["February 2025", "March 2025"], sameDays: false });
  });

  test("a wheel picker closed before it has rested turns the calendar to its middle band as it closes", () => {
    expect(step("ArrowDown")).toMatchObject({ wheelPicker: ["November", "2026"], months: ["October 2026", "November 2026"] });
    expect(step("Escape closes the wheel picker")).toMatchObject({ wheelPicker: null, months: ["November 2026", "December 2026"] });
    expect(step("click 2026")).toMatchObject({ wheelPicker: ["March", "2026"], months: ["February 2025", "March 2025"] });
    expect(step("Enter closes the wheel picker").months).toEqual(["February 2026", "March 2026"]);
  });

  test("Escape, Enter and a press outside close the wheel picker and leave the calendar open on the month chosen", () => {
    expect(step("Escape closes the wheel picker")).toMatchObject({ open: true, wheelPicker: null, focus: "November 2026", months: ["November 2026", "December 2026"] });
    expect(step("Enter closes the wheel picker")).toMatchObject({ open: true, wheelPicker: null, focus: "March 2026" });
    expect(step("press outside the wheel picker")).toMatchObject({ open: true, wheelPicker: null, months: ["March 2026", "April 2026"] });
    expect(step("previous month").months).toEqual(["February 2026", "March 2026"]);
  });

  test("months after today are struck through, and the wheel picker turns back from one to today's month", () => {
    expect(step("End turns to December")).toMatchObject({ wheelPicker: ["December", "2026"], afterToday: ["November", "December"], months: ["September 2026", "October 2026"] });
    expect(step("the wheel picker settles")).toMatchObject({ wheelPicker: ["October", "2026"], months: ["September 2026", "October 2026"] });
  });
});

describe("the calendar by keyboard", () => {
  test("the arrows move by a day and a week, never past today, and PageUp by a month, turning the calendar", () => {
    expect(step("ArrowRight stops at today").focus).toStartWith("22 Dec 2026");
    expect(step("ArrowLeft").focus).toBe("21 Dec 2026, in Period 1");
    expect(step("ArrowUp a week").focus).toBe("14 Dec 2026");
    expect(step("PageUp again")).toMatchObject({ focus: "14 Oct 2026", months: ["October 2026", "November 2026"] });
  });

  test("Enter picks both ends, and Escape closes", () => {
    expect(step("Enter picks").focus).toBe("14 Dec 2026, the one day of Period 2");
    expect(step("Enter completes").rows).toEqual(["1 | Period 1 | 16 Dec to 22 Dec 2026 | 7 days", "2 | Period 2 | 14 Oct to 14 Dec 2026 | 62 days"]);
    expect(step("Escape").open).toBe(false);
  });
});

describe("days", () => {
  test("weeks start on Monday, and a month's weeks hold its days alone", () => {
    expect(days.weekStart("2026-12-20")).toBe("2026-12-14");
    expect(days.weekStart("2026-12-21")).toBe("2026-12-21");
    expect(days.monthWeeks("2027-02")).toHaveLength(4);
    const december = days.monthWeeks("2026-12");
    expect(december[0]).toEqual([null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(december.flat().filter(Boolean)).toHaveLength(31);
  });

  test("a quarter has its three months, and the current one stops at today", () => {
    expect(days.quarterSpan(2026, 1, "2026-12-22")).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(days.quarterSpan(2026, 4, "2026-12-22")).toEqual({ from: "2026-10-01", to: "2026-12-22" });
    expect(["2026-01-31", "2026-03-31", "2026-04-01", "2026-12-01"].map(days.quarterNumber)).toEqual([1, 1, 2, 4]);
  });

  test("months step across years, and a day a month on stays in that month", () => {
    expect(days.addMonths("2026-12", 1)).toBe("2027-01");
    expect(days.addMonths("2026-01", -13)).toBe("2024-12");
    expect(days.sameDayMonthsOn("2026-03-31", -1)).toBe("2026-02-28");
  });
});

describe("the period colours", () => {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const luminance = (hex: string) => channels(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const pair = (name: string) => new RegExp(`${name}: light-dark\\((#\\w{6}), (#\\w{6})\\);`).exec(SKIN)!.slice(1);

  test("six are named in the skin, the numeral reads on each by day and by night, and none is the red of a failure", () => {
    const colours = [1, 2, 3, 4, 5, 6].flatMap((n) => pair(`--tmb-period-${n}`));
    expect(new Set(colours).size).toBe(12);
    const numerals = pair("--tmb-period-numeral").map(luminance);
    colours.forEach((colour, i) => {
      const [lo, hi] = [luminance(colour), numerals[i % 2]!].sort((a, b) => a - b);
      expect({ colour, reads: (hi! + 0.05) / (lo! + 0.05) >= 4.5 }).toEqual({ colour, reads: true });
    });
    for (const red of pair("--tone-bad")) expect(colours).not.toContain(red);
    expect(picking.PERIOD_COLOURS).toEqual([1, 2, 3, 4, 5, 6].map((n) => `var(--tmb-period-${n})`));
  });
});

describe("the calendar's text over the page behind its glass", () => {
  type Rgb = number[];
  type Mode = "day" | "night";
  const PRIMER = readFileSync(path.join(WEB, "theme", "primer-tokens.css"), "utf8");
  const BUTTON = readFileSync(path.join(WEB, "ui", "Button.tsx"), "utf8");
  /** No colour behind the glass takes more contrast from dark text than black does, or from light text than white. */
  const STRONGEST_BEHIND: Record<Mode, Rgb> = { day: [0, 0, 0], night: [255, 255, 255] };
  const PERIODS = [1, 2, 3, 4, 5, 6];

  const read = (pattern: RegExp, text = SKIN) => {
    const found = pattern.exec(text);
    if (!found) throw new Error(`nothing matches ${pattern}`);
    return found.slice(1);
  };
  const hex = (value: string): Rgb => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
  const over = (top: Rgb, alpha: number, under: Rgb): Rgb => top.map((c, i) => c * alpha + under[i]! * (1 - alpha));
  const luminance = (colour: Rgb) => colour.map((c) => c / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: Rgb, b: Rgb) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const colour = (name: string, mode: Mode) => hex(read(new RegExp(`${name}: light-dark\\((#\\w{6}), (#\\w{6})\\);`))[mode === "day" ? 0 : 1]!);
  const white = (name: string, mode: Mode) => (under: Rgb) => over([255, 255, 255], Number(read(new RegExp(`${name}: light-dark\\(rgb\\(255 255 255 / ([\\d.]+)\\), rgb\\(255 255 255 / ([\\d.]+)\\)\\);`))[mode === "day" ? 0 : 1]), under);
  const primer = (name: string, mode: Mode) => hex(read(new RegExp(`\\[data-color-mode="${mode === "day" ? "light" : "dark"}"\\][^]*?${name}: (#[0-9a-f]{6});`), PRIMER)[0]!);
  const percent = (pattern: RegExp) => Number(read(pattern)[0]) / 100;
  const opacity = (name: string) => Number(read(new RegExp(`${name}: ([\\d.]+);`))[0]);
  const rule = (selector: string) => {
    const at = SKIN.lastIndexOf(`\n  ${selector} {`);
    if (at < 0) throw new Error(`no rule ${selector}`);
    return SKIN.slice(at, SKIN.indexOf("}", at));
  };

  /** The strongest square of the highlight over a pointed button. */
  const darkest = (mode: Mode) => Number(read(/--tmb-hover-highlight-dark: light-dark\(rgb\(from var\(--tone\) r g b \/ (\d+)%\), rgb\(from var\(--tone\) r g b \/ (\d+)%\)\);/)[mode === "day" ? 0 : 1]) / 100;

  function surfaces(mode: Mode) {
    const popover = colour("--tmb-popover", mode);
    const teal = colour("--tmb-teal", mode);
    const plain = primer("--fgColor-default", mode);
    const muted = primer("--fgColor-muted", mode);
    const glass = over(popover, percent(/--tmb-calendar-glass: rgb\(from var\(--tmb-popover\) r g b \/ (\d+)%\);/), STRONGEST_BEHIND[mode]);
    const pointed = over(plain, percent(/--control-transparent-bgColor-active: rgb\(from var\(--fgColor-default\) r g b \/ (\d+)%\);/), glass);
    const band = percent(/--tmb-wheel-picker-band: rgb\(from var\(--tmb-teal\) r g b \/ (\d+)%\);/);
    const primary = percent(/\.tmb-button-primary:not\(:disabled, \[aria-disabled="true"\]\):hover \{\s*--tmb-primary-from: rgb\(from var\(--tmb-teal\) r g b \/ (\d+)%\);/);
    const faded = over(plain, percent(/--tmb-period-faded-text: color-mix\(in srgb, var\(--fgColor-default\) (\d+)%, var\(--fgColor-muted\)\);/), muted);
    const field = white("--tmb-field", mode);
    const glow = read(/--tmb-wash-corner: light-dark\(rgb\(45 212 191 \/ ([\d.]+)\), rgb\(45 212 191 \/ ([\d.]+)\)\);/)[mode === "day" ? 0 : 1];
    const lit = over([45, 212, 191], Number(glow), glass);
    return { lit, popover, teal, plain, muted, glass, pointed, band, primary, faded, field };
  }

  function texts(mode: Mode): [string, Rgb, Rgb][] {
    const { lit, popover, teal, plain, muted, glass, pointed, band, primary, faded, field } = surfaces(mode);
    const fixed: [string, Rgb, Rgb][] = [
      ["a day, a month, a period's words", plain, glass],
      ["a pointed day", plain, pointed],
      ["a weekday, a day after today, a count, the note, a faded row, a disabled button", muted, glass],
      ["a period's number on its first day", plain, popover],
      ["a faded period's number on its first day", muted, popover],
      ["a button", plain, field(glass)],
      ["a pointed button", plain, over(teal, darkest(mode), field(glass))],
      ["the pressed group", plain, over(teal, band, glass)],
      ["a button in the aurora", plain, field(lit)],
      ["a pointed button in the aurora", plain, over(teal, darkest(mode), field(lit))],
      ["the pressed group in the aurora", plain, over(teal, band, lit)],
      ["a pointed Save", plain, over(teal, primary, field(glass))],
      ["the wheel picker's months", muted, popover],
      ["the wheel picker's months passing its band", muted, over(teal, band, popover)],
      ["the wheel picker's chosen month", plain, over(teal, band, popover)],
    ];
    const between = opacity("--tmb-period-between");
    const fade = opacity("--tmb-period-faded");
    const numeral = colour("--tmb-period-numeral", mode);
    return PERIODS.reduce((all, n) => {
      const period = colour(`--tmb-period-${n}`, mode);
      return all.concat([
        [`an end of Period ${n}`, numeral, period],
        [`a day in Period ${n}`, plain, over(period, between, glass)],
        [`a pointed day in Period ${n}`, plain, over(period, between, pointed)],
        [`a day in faded Period ${n}`, faded, over(period, fade, glass)],
        [`a day in faded Period ${n} under a resting pointer`, faded, over(period, fade, pointed)],
      ]);
    }, fixed);
  }

  test("every text reads at 4.5:1 or more whatever lies behind, by day and by night", () => {
    for (const mode of ["day", "night"] as const) {
      expect(texts(mode).map(([name, text, under]) => ({ mode, name, ratio: contrast(text, under) })).filter(({ ratio }) => ratio < 4.5)).toEqual([]);
    }
  });

  test("each period's colour stands off a card, a card in a card and the calendar's popover at 3:1 or more, by day and by night", () => {
    for (const mode of ["day", "night"] as const) {
      const { popover } = surfaces(mode);
      const glassCard = white("--tmb-surface", mode);
      const card = glassCard(colour("--tmb-bg", mode));
      for (const n of PERIODS) for (const under of [card, glassCard(card), popover]) expect({ mode, n, standsOff: contrast(colour(`--tmb-period-${n}`, mode), under) >= 3 }).toEqual({ mode, n, standsOff: true });
    }
  });

  test("the skin and the buttons paint those texts and surfaces", () => {
    expect(rule(".tmb-settings-menu-positioner[data-wide] .tmb-settings-menu-sub-panel")).toContain("background: var(--tmb-calendar-glass);");
    expect(rule(".tmb-calendar")).toContain("color: var(--fgColor-default);");
    expect(rule(".tmb-day")).toContain("color: var(--fgColor-default);");
    expect(rule(".tmb-day:hover")).toContain("background: var(--control-transparent-bgColor-active);");
    expect(rule(".tmb-day[data-faded]")).toContain("color: var(--tmb-period-faded-text);");
    expect(rule(".tmb-day[data-faded]::before")).toContain("opacity: var(--tmb-period-faded);");
    expect(rule('.tmb-day[data-part="between"]::before')).toContain("opacity: var(--tmb-period-between);");
    expect(rule(".tmb-day:disabled")).toContain("background: none;");
    expect(rule(".tmb-day-period")).toContain("background: var(--tmb-popover);");
    expect(rule(".tmb-wheel-picker-window")).toContain("background: var(--tmb-popover);");
    expect(rule(".tmb-calendar-period[data-faded] .tmb-period-swatch")).toContain("background: transparent;");
    for (const selector of [".tmb-calendar-weekday", ".tmb-day:disabled", ".tmb-day[data-faded] .tmb-day-period", ".tmb-period-count", ".tmb-calendar-note", ".tmb-wheel-picker-item"]) expect(rule(selector)).toContain("color: var(--fgColor-muted);");
    expect(SKIN).toMatch(/\n\.tmb-calendar \[aria-disabled="true"\][^{]*\{[^}]*background: transparent;[^}]*color: var\(--fgColor-muted\);/);
    expect(BUTTON).toMatch(/default: '[^']*bg-\(--tmb-field\)/);
  });

  test("the panel's aurora is one teal glow in its top-left corner, gone before the first muted text under it", () => {
    const [width, height, fade] = read(/--tmb-calendar-aurora: radial-gradient\(([\d.]+)rem ([\d.]+)rem at 0% 0%, var\(--tmb-wash-corner\), transparent (\d+)%\);/).map(Number);
    const months = 0.75 + 1.75 + 0.75;
    expect((height! * fade!) / 100).toBeLessThan(months);
    expect((width! * fade!) / 100).toBeLessThan(35.75 / 2);
    const panel = rule(".tmb-settings-menu-positioner[data-wide] .tmb-settings-menu-sub-panel");
    expect(panel).toContain("background-image: var(--tmb-calendar-aurora);");
    expect(panel).toContain("background-attachment: local;");
    for (const mode of ["day", "night"] as const) {
      const { popover } = surfaces(mode);
      const [red, green, blue] = over([45, 212, 191], mode === "day" ? 0.36 : 0.24, popover);
      expect(Math.min(green!, blue!) - red!).toBeGreaterThan(40);
    }
  });

  test("a band is one plain fill as wide as its days, with no line or gap along its rows or across its ends", () => {
    expect(rule(".tmb-day::after")).toContain("inset: var(--tmb-calendar-day-inset) 0;");
    expect(rule(".tmb-calendar-week")).not.toContain("gap");
    for (const selector of [".tmb-day::before", ".tmb-day[data-part]::before", '.tmb-day[data-part="between"]::before']) expect(rule(selector)).not.toMatch(/border(-(?!radius)\w+)*:|box-shadow|outline|repeating/);
    expect(rule('.tmb-day[data-part="between"]::before')).toContain("border-radius: 0;");
    expect(rule('[role="gridcell"]:not(:first-child) > .tmb-day[data-part="end"]:not([data-faded])::before')).toContain("inset-inline-start: calc(-1 * var(--tmb-calendar-day-inset));");
  });

  test("a faded period is dimmer than the highlighted one: a lighter fill, weaker text, and ends neither solid nor bold", () => {
    expect(opacity("--tmb-period-faded")).toBeLessThanOrEqual(opacity("--tmb-period-between") / 2);
    for (const mode of ["day", "night"] as const) {
      const { faded, plain, glass } = surfaces(mode);
      for (const n of PERIODS) {
        const fill = (alpha: string) => over(colour(`--tmb-period-${n}`, mode), opacity(alpha), glass);
        const strength = contrast(fill("--tmb-period-between"), glass);
        expect(contrast(fill("--tmb-period-faded"), glass)).toBeLessThan(strength);
        expect(contrast(faded, fill("--tmb-period-faded"))).toBeLessThan(contrast(plain, fill("--tmb-period-between")));
      }
    }
    expect(rule('.tmb-day:is([data-part="start"], [data-part="end"], [data-part="single"]):not([data-faded])')).toContain("font-weight: 700;");
  });
});
