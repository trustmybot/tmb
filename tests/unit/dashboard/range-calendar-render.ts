// Drives the range calendar inside its settings menu, by pointer and by keyboard, in a DOM of its own process,
// as theme-menu-render.ts does, and prints as JSON what a user would see after each step.
//
// Usage: bun range-calendar-render.ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import path from "node:path";

export type CalendarStep = {
  step: string;
  open: boolean;
  months: string[];
  /** Each day in a period or a preview, as "2026-12-03: start 1", with "faded" and "preview start" where they hold. */
  days: string[];
  /** The period numbers written on the calendar, each with its day. */
  numbers: string[];
  rows: string[];
  /** The patterns of the list, by its swatches. */
  rowPatterns: string[];
  /** The patterns drawn on each marked day, as "2026-12-03: hatch". */
  dayPatterns: string[];
  /** The colour each marked day's outline is stroked in and how far down the day, as "2026-12-03: var(--colour) at 4". */
  dayOutlines: string[];
  fadedRows: string[];
  /** The words of the buttons under the list, left to right. */
  foot: string[];
  /** The four group buttons' words. */
  groups: string[];
  pressed: string[];
  note: string;
  /** The heading of the open panel, with the line under it. */
  heading: string[];
  saveDisabled: boolean;
  wheelPicker: string[] | null;
  /** Every item of each open wheel picker, left to right. */
  wheelPickerItems: string[][];
  /** The months or quarters the wheel picker strikes through. */
  afterToday: string[];
  focus: string;
  sameDays: boolean;
  saved: unknown[];
};

type El = {
  textContent: string | null;
  dataset: Record<string, string | undefined>;
  disabled?: boolean;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  matches(selector: string): boolean;
  appendChild(child: El): void;
  dispatchEvent(event: unknown): boolean;
  focus(): void;
  click(): void;
};
type Dom = {
  document: El & { body: El; activeElement: El | null; createElement(tag: string): El };
  HTMLElement: { prototype: El };
  KeyboardEvent: new (type: string, init: object) => { defaultPrevented: boolean };
  PointerEvent: new (type: string, init: object) => unknown;
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

const TODAY = "2026-12-22";
const PRESET_RANGES = [
  { group: "Week", key: "last-week", label: "Last week", span: { from: "2026-12-14", to: "2026-12-20" } },
  { group: "Month", key: "this-month", label: "This month", span: { from: "2026-12-01", to: TODAY } },
  { group: "Month", key: "last-month", label: "Last month", span: { from: "2026-11-01", to: "2026-11-30" } },
  { group: "Days", key: "7", label: "Last 7 days", span: { from: "2026-12-16", to: TODAY } },
  { group: null, key: "all", label: "All time", span: { from: null, to: TODAY } },
];

async function main(): Promise<void> {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  const { MotionGlobalConfig } = await import("motion/react");
  MotionGlobalConfig.skipAnimations = true;
  const web = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
  const [{ RangeCalendar, SettingsMenu }, { CalendarIcon }, { createRoot }, { act, createElement }] = await Promise.all([import(path.join(web, "ui", "index.ts")), import("@primer/octicons-react"), import("react-dom/client"), import("react")]);
  const dom = globalThis as unknown as Dom;
  const { document, KeyboardEvent, PointerEvent } = dom;
  dom.IS_REACT_ACT_ENVIRONMENT = true;
  let byKeyboard = false;
  const matches = dom.HTMLElement.prototype.matches;
  dom.HTMLElement.prototype.matches = function (this: El, selector: string) {
    return selector === ":focus-visible" ? byKeyboard && document.activeElement === this : matches.call(this, selector);
  };

  const saved: unknown[] = [];
  const Page = ({ max, today = TODAY, periods = [{ preset: "7" }] }: { max: number; today?: string; periods?: object[] }) =>
    createElement(SettingsMenu, {
      name: "Period",
      icon: CalendarIcon,
      summary: "Last 7 days",
      opensAt: "range",
      rows: [
        {
          key: "range",
          label: "Range",
          icon: CalendarIcon,
          current: "last 7 days",
          holdsDraft: true,
          choices: (close: () => void) =>
            createElement(RangeCalendar, {
              today,
              firstDay: "2025-03-04",
              presets: PRESET_RANGES,
              periods,
              max,
              fullReason: "Two at most.",
              onSave: (periods: unknown[]) => {
                saved.push(periods);
                close();
              },
            }),
        },
        { key: "by", label: "Group by", icon: CalendarIcon, current: "Day", choices: "Day or week" },
      ],
    });
  const holder = document.createElement("div");
  document.body.appendChild(holder);
  const root = createRoot(holder as never);
  await act(async () => root.render(createElement(Page, { max: 2 })));

  const all = (selector: string) => Array.from(document.querySelectorAll(selector));
  const get = (selector: string) => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector}`);
    return found;
  };
  const steps: CalendarStep[] = [];
  let before: El[] = [];
  const run = async (step: string, action: () => void, wait = 20) => {
    await act(async () => {
      action();
      await new Promise((resolve) => setTimeout(resolve, wait));
    });
    const days = all("[data-day]");
    const active = document.activeElement;
    steps.push({
      step,
      open: document.querySelector("[data-calendar]") !== null,
      months: all("[data-month-button]").map((e) => e.textContent ?? ""),
      days: days.flatMap((e) => {
        const d = e.dataset;
        const [above, below] = ["--period", "--period-below"].map((name) => new RegExp(`${name}:\\s*var\\(--tmb-period-(\\d)\\)`).exec(e.getAttribute("style") ?? "")?.[1]);
        const shown = [d["part"] && `${d["part"]} ${above}${below === above ? "" : `+${below}`}`, d["faded"] && "faded", d["preview"] && `preview ${d["preview"]}`].filter(Boolean);
        return shown.length > 0 ? [`${d["day"]}: ${shown.join(", ")}`] : [];
      }),
      numbers: days.flatMap((e) => (e.querySelector(".tmb-day-period")!.textContent ? [`${e.dataset["day"]}: ${e.querySelector(".tmb-day-period")!.textContent}`] : [])),
      rows: all("[data-period-row]").map((row) => Array.from(row.querySelectorAll("span"), (e) => e.textContent).filter(Boolean).join(" | ")),
      rowPatterns: all("[data-period-row]").map((row) => row.querySelector("[data-swatch]")!.dataset["swatch"]!),
      dayPatterns: days.filter(({ dataset }) => dataset["part"]).map((e) => `${e.dataset["day"]}: ${Array.from(e.querySelectorAll("[data-day-pattern]"), (p) => p.dataset["dayPattern"]).join("+")}`),
      dayOutlines: days.flatMap((e) => Array.from(e.querySelectorAll('[data-day-pattern="outline"] rect'), (rect) => `${e.dataset["day"]}: ${/--series:\s*([^;]+)/.exec(rect.getAttribute("style") ?? "")?.[1]} at ${rect.getAttribute("y")}`)),
      foot: all(".tmb-calendar-foot button").map((e) => e.textContent ?? ""),
      fadedRows: all("[data-period-row][data-faded]").map((row) => row.dataset["periodRow"]!),
      groups: all("[data-preset-group]").map((e) => e.textContent ?? ""),
      pressed: all('[data-calendar] [aria-pressed="true"]').map((e) => e.textContent ?? ""),
      note: document.querySelector("[data-calendar-note]")?.textContent ?? "",
      heading: all(".tmb-settings-menu-sub-panel .tmb-settings-menu-label").map((e) => e.textContent ?? ""),
      saveDisabled: document.querySelector("[data-calendar-save]")?.getAttribute("aria-disabled") === "true",
      wheelPicker: document.querySelector(".tmb-wheel-picker-window") && all('.tmb-wheel-picker [aria-selected="true"]').map((e) => e.textContent ?? ""),
      wheelPickerItems: all(".tmb-wheel-picker").map((wheelPicker) => Array.from(wheelPicker.querySelectorAll('[role="option"]'), (e) => e.textContent ?? "")),
      afterToday: all('.tmb-wheel-picker [aria-disabled="true"]').map((e) => e.textContent ?? ""),
      focus: active?.getAttribute("aria-label") ?? active?.textContent ?? "",
      sameDays: days.length === before.length && days.every((e, i) => e === before[i]),
      saved: structuredClone(saved),
    });
    before = days;
  };
  const day = (date: string) => `[data-day="${date}"]`;
  const over = (selector: string) => () => {
    const target = get(selector);
    target.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  };
  const click = (selector: string) => () => {
    byKeyboard = false;
    const target = get(selector);
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    target.focus();
    target.click();
  };
  const press = (key: string) => () => {
    byKeyboard = true;
    const active = document.activeElement!;
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
    active.dispatchEvent(event);
    if (!event.defaultPrevented && key === "Enter") active.click();
  };
  const out = (selector: string) => () => void get(selector).dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
  const group = (name: string) => `[data-preset-group="${name}"]`;
  const item = (label: string) => () => {
    const found = all(".tmb-wheel-picker-item").find((e) => e.textContent === label);
    if (!found) throw new Error(`no item "${label}"`);
    found.click();
  };
  const menu = ".tmb-settings-menu-trigger";

  await run("opens", click(menu));
  await run("click the last day of the range in force", click(day(TODAY)));
  await run("click 10 Dec", click(day("2026-12-10")));
  await run("point at 7 Dec", over(day("2026-12-07")));
  await run("point at 12 Dec", over(day("2026-12-12")));
  await run("click 10 Dec again", click(day("2026-12-10")));
  await run("click 10 Dec anew", click(day("2026-12-10")));
  await run("click 7 Dec", click(day("2026-12-07")));
  await run("click the start again", click(day("2026-12-07")));
  await run("pick 7 Dec", click(day("2026-12-07")));
  await run("pick 10 Dec", click(day("2026-12-10")));
  await run("click the end again", click(day("2026-12-10")));
  await run("pick 10 Dec first", click(day("2026-12-10")));
  await run("pick 7 Dec second", click(day("2026-12-07")));
  await run("click elsewhere", click(day("2026-12-14")));
  await run("complete elsewhere", click(day("2026-12-15")));
  await run("click a third at the most", click(day("2026-12-18")));
  await run("remove the first range", click('[aria-label="Remove Period 1"]'));
  await run("start the next period", click(day("2026-12-17")));
  await run("open Month", click(group("Month")));
  await run("fill it with last month", item("Last month"));
  await run("pointer leaves", out(".tmb-calendar-months"));
  await run("click outside both", click(day("2026-12-17")));
  await run("point at Period 1 on the calendar", over(day("2026-12-14")));
  await run("pointer leaves the days", out(day("2026-12-14")));
  await run("point at Period 2's row", over('[data-period-row="2"]'));
  await run("pointer leaves the row", out('[data-period-row="2"]'));
  await run("focus Period 1 by keyboard", () => {
    byKeyboard = true;
    get(day("2026-12-15")).focus();
  });
  await run("pass over Group by", over('[data-setting="by"] .tmb-settings-menu-sub-trigger'));
  await run("remove Period 1", click('[aria-label="Remove Period 1"]'));
  await run("Escape closes unsaved", press("Escape"), 60);
  await run("opens again", click(menu));
  await run("open the wheel picker", click('[data-month-button="0"]'));
  await run("ArrowUp", press("ArrowUp"));
  await run("Escape closes the wheel picker", press("Escape"));
  await run("open the right wheel picker", click('[data-month-button="1"]'));
  await run("click 2025", () => all(".tmb-wheel-picker-item").find((e) => e.textContent === "2025")!.click());
  await run("click December", () => all(".tmb-wheel-picker-item").find((e) => e.textContent === "December")!.click());
  await run("click March", () => all(".tmb-wheel-picker-item").find((e) => e.textContent === "March")!.click());
  await run("click 2026", () => all(".tmb-wheel-picker-item").find((e) => e.textContent === "2026")!.click());
  await run("Enter closes the wheel picker", press("Enter"));
  await run("open the wheel picker once more", click('[data-month-button="1"]'));
  await run("press outside the wheel picker", click('[aria-label="Next month"]'));
  await run("previous month", click('[aria-label="Previous month"]'));
  await run("start a range across two months", click(day("2026-03-30")));
  await run("save half picked", click("[data-calendar-save]"));
  await run("finish it", click(day("2026-02-05")));
  await run("save", click("[data-calendar-save]"), 60);
  await run("opens for the keyboard", click(menu));
  await run("focus today", () => {
    byKeyboard = true;
    get(day(TODAY)).focus();
  });
  await run("ArrowRight stops at today", press("ArrowRight"));
  await run("ArrowLeft", press("ArrowLeft"));
  await run("ArrowUp a week", press("ArrowUp"));
  await run("Enter picks", press("Enter"));
  await run("PageUp", press("PageUp"));
  await run("PageUp again", press("PageUp"));
  await run("Enter completes", press("Enter"));
  await run("Escape", press("Escape"), 60);
  await act(async () => root.render(createElement(Page, { max: 1 })));
  await run("one period only", click(menu));
  await run("point at Group by's tile", click('[data-setting="by"] .tmb-settings-menu-sub-trigger'));
  await run("closes", click(menu), 60);
  await act(async () => root.render(createElement(Page, { max: 1, today: "2026-10-07", periods: [{ from: "2026-09-01", to: "2026-10-07" }] })));
  await run("opens in October", click(menu));
  await run("open October's wheel picker", click('[data-month-button="1"]'));
  await run("End turns to December", press("End"));
  await run("the wheel picker settles", () => {}, 400);
  await run("closes October", press("Escape"), 60);
  await run("closes October's calendar", press("Escape"), 60);
  const five = [1, 3, 5, 7, 9].map((from) => ({ from: `2026-12-0${from}`, to: `2026-12-${String(from + 1).padStart(2, "0")}` }));
  await act(async () => root.render(createElement(Page, { key: "six", max: 6, periods: five })));
  await run("opens on five", click(menu));
  await run("pick its first day", click(day("2026-12-11")));
  await run("pick its last day", click(day("2026-12-12")));
  await run("click for a seventh", click(day("2026-12-14")));
  await run("save the six", click("[data-calendar-save]"), 60);
  const outlined = (to: string) => [...five.slice(0, 3), { from: "2026-12-10", to }];
  await act(async () => root.render(createElement(Page, { key: "outline", max: 4, periods: outlined("2026-12-12") })));
  await run("opens on an outlined period", click(menu));
  await run("fade the outlined period", over('[data-period-row="1"]'));
  await act(async () => root.render(createElement(Page, { key: "outlined-day", max: 4, periods: outlined("2026-12-10") })));
  await run("opens on an outlined day", click(menu));
  await run("closes the outlined day", press("Escape"), 60);
  await act(async () => root.render(createElement(Page, { key: "groups", max: 2, today: "2026-08-20", periods: [{ from: "2026-08-01", to: "2026-08-07" }] })));
  await run("opens in August", click(menu));
  await run("click inside the range", click(day("2026-08-05")));
  await run("click its new end", click(day("2026-08-05")));
  await run("open Quarter", click(group("Quarter")));
  await run("click a quarter not started", item("Q4"));
  await run("ArrowDown to a quarter not started", press("ArrowDown"));
  await run("Enter on a quarter not started", press("Enter"));
  await run("the quarters settle", () => {}, 400);
  await run("turn the year", item("2025"));
  await run("pick Q2", item("Q2"));
  await run("open Quarter again", click(group("Quarter")));
  await run("Escape leaves the quarter", press("Escape"));
  await run("open Quarter for Enter", click(group("Quarter")));
  await run("Enter picks this quarter", press("Enter"));
  await run("open Days", click(group("Days")));
  await run("open Week instead", click(group("Week")));
  await run("press outside Week", click('[aria-label="Previous month"]'));
  await run("start a period for All time", click(day("2026-06-10")));
  await run("All time", click('[data-preset-range="all"]'));
  await run("open Month at the most", click(group("Month")));
  await run("choose Last month at the most", item("Last month"));
  await run("closes the groups", press("Escape"), 60);
  await act(async () => root.render(createElement(Page, { key: "presets", max: 6, periods: [{ from: "2026-12-01", to: "2026-12-07" }] })));
  await run("opens on 1 to 7 Dec", click(menu));
  await run("open Week", click(group("Week")));
  await run("choose Last week", item("Last week"));
  await run("start a period beside Last week", click(day("2026-12-10")));
  await run("open Quarter for the second", click(group("Quarter")));
  await run("choose this quarter", press("Enter"));
  await run("save the presets", click("[data-calendar-save]"), 60);
  process.stdout.write(JSON.stringify(steps));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(String(error instanceof Error ? error.stack : error));
    process.exit(1);
  },
);
