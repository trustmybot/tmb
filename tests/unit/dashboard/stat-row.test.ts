// The Overview's stat row: each total with its label shown whole, wrapping to a second line on a
// narrow card rather than cut off with an ellipsis.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const STAT_ROW = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "overview", "StatRow.tsx");
const SUMMARY = { issues: { open: 448, closed: 3 }, tasks_by_state: [{ state: "in_progress", count: 2 }], open_features: 2, open_runs: 2, recent_runs: [] };
const LABELS = ["Open Issues", "Tasks in Progress", "Open Feature Branches", "Agents Running"];
const NO_WRAP = /(^|\s)(truncate|text-ellipsis|whitespace-nowrap|line-clamp-\d+|overflow-hidden)(\s|$)/;

let StatRow: ComponentType<{ summary: typeof SUMMARY }>;

beforeAll(async () => {
  ({ StatRow } = await import(STAT_ROW));
});

describe("the Overview's stat labels", () => {
  test("each label is shown whole and wraps when its card is narrow, never cut with an ellipsis", () => {
    const html = renderToStaticMarkup(createElement(StatRow, { summary: SUMMARY }));
    for (const label of LABELS) {
      const classes = new RegExp(`<span class="([^"]*)">${label}</span>`).exec(html)?.[1];
      expect(classes).toBeDefined();
      expect(classes).not.toMatch(NO_WRAP);
      expect(classes).toContain("break-words");
    }
  });
});
