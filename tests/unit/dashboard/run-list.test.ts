// The page of Runs & Gates' list, cut after its rows are filtered, searched and sorted: which of the three kinds
// each filter keeps, each sort's order with the rows that have no value, and what the menus count.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ListedRun, pageOfRuns, parseRunFilters, parseRunSort, RUN_PAGE_SIZE } from "../../../src/dashboard/record/run-filters.ts";

setDefaultTimeout(30_000);

const row = (id: string, day: number | null, more: Partial<ListedRun> = {}): ListedRun => ({
  kind: "run",
  id,
  title: null,
  dimensions: { role: "worker", vendor: null, family: null, model: null, model_id: null, effort: null, billing: null },
  outcome: "finished",
  ending: null,
  host: "codex",
  stopCause: null,
  startedAt: day === null ? null : new Date(Date.UTC(2026, 0, day)).toISOString(),
  durationMs: null,
  tokens: () => null,
  amount: () => [],
  intents: [],
  texts: [id],
  ...more,
});
const usd = (low: number) => () => [{ currency: "USD", low, high: low }];
const opus = { role: "worker", vendor: "Anthropic", family: "Claude", model: "Opus", model_id: "opus", effort: "high", billing: "Subscription" };
const NO_ROLE = { role: null, vendor: null, family: null, model: null, model_id: null, effort: null, billing: null };

const ROWS = [
  row("old", 1, { title: "Task 10", tokens: () => 5, amount: usd(3), dimensions: opus }),
  row("check", 2, { kind: "check", title: "Task 9", outcome: "failed" }),
  row("remote", 3, { kind: "remote_check", title: "lint", outcome: "check_fixed", ending: "fixed", host: null, dimensions: NO_ROLE }),
  row("untimed", null, { kind: "remote_check", title: "test", outcome: "check_not_known", host: null, dimensions: NO_ROLE }),
  row("new", 4, { tokens: () => 50, amount: usd(1) }),
];
const ask = (query: string, offset = 0, rows = ROWS) => {
  const params = new URLSearchParams(query);
  return pageOfRuns(rows, { filters: parseRunFilters(params), sort: parseRunSort(params), offset });
};
const ids = (query: string) => ask(query).page.map(({ id }) => id);

describe("a filter keeps", () => {
  test.each([
    ["", ["new", "remote", "check", "old", "untimed"]],
    ["kind=check&kind=remote_check", ["remote", "check", "untimed"]],
    ["role=worker", ["new", "check", "old"]],
    ["role=~none", []],
    ["outcome=failed", ["check"]],
    ["host=codex", ["new", "check", "old"]],
    ["ended_as=fixed", ["remote"]],
    ["ended_as=~none", ["untimed"]],
    ["ended_as=fixed&role=worker", []],
    ["model=Opus", ["old"]],
    ["model_id=opus", ["old"]],
    ["model_id=~none", ["new"]],
    ["q=che", ["check"]],
  ])("under %p only %p", (query, kept) => {
    expect(ids(query)).toEqual(kept);
    expect(ask(query)).toMatchObject({ matching: kept.length });
  });
});

describe("a sort", () => {
  test.each([
    ["sort=started_at&order=asc", ["untimed", "old", "check", "remote", "new"]],
    ["sort=task_title&order=asc", ["new", "remote", "check", "old", "untimed"]],
    ["sort=tokens&order=desc", ["new", "old", "remote", "check", "untimed"]],
    ["sort=amount&order=desc", ["old", "new", "remote", "check", "untimed"]],
    ["sort=amount&order=asc", ["new", "old", "remote", "check", "untimed"]],
    ["sort=no_such_column", ["new", "remote", "check", "old", "untimed"]],
    ["sort=toString", ["new", "remote", "check", "old", "untimed"]],
  ])("by %p orders every row before the page is cut", (query, order) => {
    expect(ids(query)).toEqual(order);
  });
});

test("the menus count the rows the search and the Model menu leave, whatever else is chosen", () => {
  const counts = (query: string) => ask(query).offered.map(({ kind, status, count }) => [kind, status, count]);
  const every = [["run", "finished", 2], ["check", "failed", 1], ["remote_check", "check_fixed", 1], ["remote_check", "check_not_known", 1]];
  expect(ask("kind=check&outcome=failed").offered.reduce((sum, { count }) => sum + count, 0)).toBe(ROWS.length);
  expect(counts("model_id=opus")).toContainEqual(["run", "finished", 1]);
  expect(counts("q=lint")).toEqual([]);
  expect(counts("q=remote")).toEqual([every[2]!]);
});

test("the pages follow one another to the last row, and one past the end is empty", () => {
  const rows = Array.from({ length: 2 * RUN_PAGE_SIZE + 1 }, (_, at) => row(String(at), 1));
  const pages = [0, 1, 2, 3].map((nth) => ask("", nth * RUN_PAGE_SIZE, rows).page);
  expect(pages.map((page) => page.length)).toEqual([RUN_PAGE_SIZE, RUN_PAGE_SIZE, 1, 0]);
  expect(new Set(pages.flat().map(({ id }) => id)).size).toBe(rows.length);
});
