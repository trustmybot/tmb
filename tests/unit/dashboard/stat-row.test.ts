// The Overview's stat row: each total with its label shown whole, wrapping to a second line on a
// narrow card rather than cut off with an ellipsis, and its running agents counted as the Live page counts its running runs.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveRun, LiveWork } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
const STAT_ROW = path.join(VIEWS, "overview", "StatRow.tsx");
const SUMMARY = { issues: { open: 448, closed: 3 }, tasks_by_state: [{ state: "in_progress", count: 2 }], tasks_in_no_pull_request: 2, open_runs: 2, recent_runs: [] };
const LABELS = ["Open Issues", "Tasks in Progress", "Tasks Not in a Pull Request Yet", "Agents Running"];
const NO_WRAP = /(^|\s)(truncate|text-ellipsis|whitespace-nowrap|line-clamp-\d+|overflow-hidden)(\s|$)/;

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
const run = (id: string, signs: Pick<LiveRun, "stalled" | "stalled_at">): LiveRun => ({
  id, session_id: null, role: "worker", host: "codex", model: null, requested_model: null, effort: null, task_id: null, task_title: null,
  issue_id: null, issue_title: null, started_at: at(-60), last_event_at: at(-5), author_session: null, maker: null, billed_as: "not_recorded", api: null, ran_another_model: false, ...signs,
});
const RUNS = [
  run("running", { stalled: false, stalled_at: at(30) }),
  run("judged", { stalled: false, stalled_at: null }),
  run("stalled", { stalled: true, stalled_at: null }),
  run("stalled-since-read", { stalled: false, stalled_at: at(-1) }),
];
const tile = (html: string, label: string) => new RegExp(`<span class="sr-only">([\\d,]+)</span></span></span><span[^>]*>${label}</span>`).exec(html)?.[1];

let StatRow: ComponentType<{ summary: typeof SUMMARY; runs: readonly LiveRun[] }>;
let Live: ComponentType<{ work: LiveWork }>;

beforeAll(async () => {
  ({ StatRow } = await import(STAT_ROW));
  ({ Live } = await import(path.join(VIEWS, "live", "Live.tsx")));
});

describe("the Overview's stat labels", () => {
  test("each label is shown whole and wraps when its card is narrow, never cut with an ellipsis", () => {
    const html = renderToStaticMarkup(createElement(StatRow, { summary: SUMMARY, runs: RUNS }));
    for (const label of LABELS) {
      const classes = new RegExp(`<span class="([^"]*)">${label}</span>`).exec(html)?.[1];
      expect(classes).toBeDefined();
      expect(classes).not.toMatch(NO_WRAP);
      expect(classes).toContain("break-words");
    }
  });

  test("the totals are one highlight's host, and each tile a row of it", () => {
    const html = renderToStaticMarkup(createElement(StatRow, { summary: SUMMARY, runs: RUNS }));
    expect(html).toMatch(/<nav [^>]*data-hover-highlight-host="rows"/);
    expect(html.match(/<a [^>]*data-hover-highlight-row=""/g)).toHaveLength(LABELS.length);
    expect(html.match(/class="tmb-hover-highlight"/g)).toHaveLength(1);
  });

  test("Agents Running counts the runs the Live page counts as running, not every run with no end", () => {
    const work: LiveWork = { project: "shop", frozen: null, tasks_in_no_pull_request: 0, conversations: [], sessions: [], runs: RUNS, tasks: [], last_run_at: null };
    const live = tile(renderToStaticMarkup(createElement(Live, { work })), "Runs Running");
    expect(live).toBe("2");
    expect(tile(renderToStaticMarkup(createElement(StatRow, { summary: { ...SUMMARY, open_runs: RUNS.length }, runs: RUNS })), "Agents Running")).toBe(live);
    expect(tile(renderToStaticMarkup(createElement(StatRow, { summary: SUMMARY, runs: [] })), "Agents Running")).toBe("0");
  });
});
