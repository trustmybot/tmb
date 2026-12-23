// The dashboard's range calendar: two clicks make a range, its ends cancel it, each period keeps its number and
// its colour, pointing at one fades the others, the month and year rolls turn the calendar, Save alone hands the
// periods over, and all of it by keyboard; with the days' arithmetic, and the period colours in the skin.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CalendarStep } from "./range-calendar-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
// A non-literal path keeps the page, which the dashboard's own tsconfig checks, out of the root typecheck.
const days = await import(path.join(WEB, "ui", "days.ts"));
const picking = await import(path.join(WEB, "ui", "rangePicking.ts"));

let steps: CalendarStep[];

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "range-calendar-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`range-calendar-render.ts exited ${code}: ${err}`);
  steps = JSON.parse(out) as CalendarStep[];
});

const step = (name: string) => {
  const found = steps.find((s) => s.step === name);
  if (!found) throw new Error(`no step "${name}"`);
  return found;
};
const RANGE = ["2026-12-07: start 1", "2026-12-08: between 1", "2026-12-09: between 1", "2026-12-10: end 1"];
const NONE = { days: [], rows: ["1 | Period 1 | No days yet"], saveDisabled: true };

describe("picking a range", () => {
  test("the menu opens on the calendar: two months, the period in force numbered on its first day and in the list", () => {
    expect(step("opens")).toMatchObject({ open: true, months: ["November 2026", "December 2026"], numbers: ["2026-12-16: 1"], rows: ["1 | Period 1 | 16 Dec to 22 Dec 2026 | 7 days"], pressed: ["Last 7 days"], saveDisabled: false });
  });

  test("two clicks make a range that starts on the earlier day, whichever came first", () => {
    expect(step("click 7 Dec")).toMatchObject({ days: RANGE, rows: ["1 | Period 1 | 7 Dec to 10 Dec 2026 | 4 days"] });
    expect(step("pick 10 Dec").days).toEqual(RANGE);
    expect(step("pick 7 Dec second").days).toEqual(RANGE);
  });

  test("a click on either end cancels the range, and so does the same day while half picked", () => {
    for (const name of ["click the start again", "click the end again", "click 10 Dec again"]) expect(step(name)).toMatchObject(NONE);
  });

  test("a click elsewhere on a whole range starts a new one", () => {
    expect(step("click elsewhere").days).toEqual(["2026-12-14: single 1"]);
    expect(step("complete elsewhere").days).toEqual(["2026-12-14: start 1", "2026-12-15: end 1"]);
  });

  test("while half picked, the pointed day previews the range either way, on the same day elements, and Save says why it waits", () => {
    expect(step("point at 7 Dec")).toMatchObject({ sameDays: true, days: ["2026-12-07: preview start", "2026-12-08: preview between", "2026-12-09: preview between", "2026-12-10: single 1, preview end"] });
    expect(step("point at 12 Dec")).toMatchObject({ sameDays: true, days: ["2026-12-10: single 1, preview start", "2026-12-11: preview between", "2026-12-12: preview end"] });
    expect(step("click 10 Dec")).toMatchObject({ addDisabled: true, saveDisabled: true, note: "Pick the other end of Period 1 to save it, or 10 Dec 2026 again to cancel." });
    expect(step("save half picked")).toMatchObject({ open: true, saved: [] });
  });

  test("Save hands the periods over and closes; Escape closes with nothing saved", () => {
    expect(step("Escape closes unsaved")).toMatchObject({ open: false, saved: [], focus: "Period: Last 7 days" });
    expect(step("opens again").rows).toEqual(step("opens").rows);
    expect(step("save")).toMatchObject({ open: false, saved: [[{ from: "2026-02-05", to: "2026-03-30" }]], focus: "Period: Last 7 days" });
  });
});

describe("several periods", () => {
  test("Add a period keeps the first on the calendar and starts the next, which a fixed range can fill", () => {
    expect(step("add a period")).toMatchObject({ days: ["2026-12-14: start 1", "2026-12-15: end 1"], rows: ["1 | Period 1 | 14 Dec to 15 Dec 2026 | 2 days", "2 | Period 2 | No days yet"], addDisabled: true, saveDisabled: false });
    const both = step("fill it with last month");
    expect(both).toMatchObject({ numbers: ["2026-11-01: 2", "2026-12-14: 1"], pressed: ["Last month"], rows: ["1 | Period 1 | 14 Dec to 15 Dec 2026 | 2 days", "2 | Period 2 | 1 Nov to 30 Nov 2026 | 30 days"] });
    expect(both.days).toHaveLength(32);
  });

  test("at the most periods, Add a period is disabled and says why; with one at most it is not there", () => {
    expect(step("add a third")).toMatchObject({ addDisabled: true, note: "Two at most." });
    expect(step("add a third").rows).toHaveLength(2);
    expect(step("one period only").addDisabled).toBeNull();
  });

  test("pointing at a period, on the calendar, in the list or by keyboard focus, fades every other one", () => {
    const faded = (name: string) => [...new Set(step(name).days.filter((d) => d.endsWith("faded")).map((d) => d.match(/: \w+ (\d)/)![1]))];
    expect([faded("point at Period 1 on the calendar"), step("point at Period 1 on the calendar").fadedRows]).toEqual([["2"], ["2"]]);
    expect([faded("point at Period 2's row"), step("point at Period 2's row").fadedRows]).toEqual([["1"], ["1"]]);
    expect(faded("focus Period 1 by keyboard")).toEqual(["2"]);
    for (const name of ["pointer leaves the days", "pointer leaves the row"]) expect([faded(name), step(name).fadedRows]).toEqual([[], []]);
    expect(step("point at Period 1 on the calendar").sameDays).toBe(true);
  });

  test("the pointer passing over the menu's other setting keeps the calendar and its unsaved periods", () => {
    expect(step("pass over Group by").rows).toHaveLength(2);
  });

  test("removing a period closes the gap in the numbers", () => {
    expect(step("remove Period 1")).toMatchObject({ numbers: ["2026-11-01: 1"], rows: ["1 | Period 1 | 1 Nov to 30 Nov 2026 | 30 days"], addDisabled: false });
  });

  test("a cancelled period keeps its number for the next pick", () => {
    const first = { from: "2026-11-01", to: "2026-11-05" };
    const second = { from: "2026-12-01", to: "2026-12-05" };
    const cancelled = picking.pickDay(picking.startPicking([first, second]), "2026-11-05", []);
    expect(cancelled).toEqual({ slots: [null, second], active: 0, pivot: null });
    const again = picking.pickDay(picking.pickDay(cancelled, "2026-11-20", []), "2026-11-10", []);
    expect(again.slots).toEqual([{ from: "2026-11-10", to: "2026-11-20" }, second]);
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

describe("the month and year roll", () => {
  test("one button opens a month and a year, and the calendar follows each turn", () => {
    expect(step("open the roll")).toMatchObject({ roll: ["November", "2026"], focus: "Month" });
    expect(step("ArrowUp")).toMatchObject({ roll: ["October", "2026"], months: ["October 2026", "November 2026"] });
    expect(step("click 2025").months).toEqual(["October 2025", "November 2025"]);
    expect(step("click March")).toMatchObject({ roll: ["March", "2025"], months: ["February 2025", "March 2025"] });
  });

  test("Escape, Enter and a press outside close the roll and leave the calendar open on the month chosen", () => {
    expect(step("Escape closes the roll")).toMatchObject({ open: true, roll: null, focus: "October 2026", months: ["October 2026", "November 2026"] });
    expect(step("Enter closes the roll")).toMatchObject({ open: true, roll: null, focus: "March 2026" });
    expect(step("press outside the roll")).toMatchObject({ open: true, roll: null, months: ["March 2026", "April 2026"] });
    expect(step("previous month").months).toEqual(["February 2026", "March 2026"]);
  });

  test("months after today are struck through, and the roll turns back from one to today's month", () => {
    expect(step("End turns to December")).toMatchObject({ roll: ["December", "2026"], afterToday: ["November", "December"], months: ["September 2026", "October 2026"] });
    expect(step("the roll settles")).toMatchObject({ roll: ["October", "2026"], months: ["September 2026", "October 2026"] });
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
    expect(step("Enter picks").focus).toBe("14 Dec 2026, one end of Period 1");
    expect(step("Enter completes").rows).toEqual(["1 | Period 1 | 14 Oct to 14 Dec 2026 | 62 days"]);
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

  test("six are named in the skin, white reads on each by day and by night, and none is the red of a failure", () => {
    const colours = [1, 2, 3, 4, 5, 6].flatMap((n) => pair(`--tmb-period-${n}`));
    expect(new Set(colours).size).toBe(12);
    for (const colour of colours) expect({ colour, reads: 1.05 / (luminance(colour) + 0.05) >= 4.5 }).toEqual({ colour, reads: true });
    for (const red of pair("--tone-bad")) expect(colours).not.toContain(red);
  });
});
