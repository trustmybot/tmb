// A list whose filter bar pairs Type with Label, for the tests of what every pair does: a page's own pairs may change, and none of these rules is a page's.
import path from "node:path";
import { createElement } from "react";

type Row = Record<string, unknown>;

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { applyFilters, DataTable, FilterBar, useListQuery } = await import(path.join(WEB, "shared", "index.ts"));
const { ISSUE_FILTERS, ISSUE_TABS } = await import(path.join(WEB, "views", "issues", "IssueList.tsx"));

const COLUMNS = [{ key: "title", header: "Title" }];
const PAIRS = [["type", "label"]];

export function PairedList({ rows }: { rows: Row[] }) {
  const list = useListQuery(ISSUE_FILTERS, { key: "title", desc: false }, ISSUE_TABS);
  return createElement(
    "div",
    null,
    createElement(FilterBar, { list, rows, searchLabel: "Search", searchPlaceholder: "Search", pairs: PAIRS }),
    createElement(DataTable, { rows: applyFilters(rows, list.narrowing, list.choice), columns: COLUMNS, filter: false }),
  );
}
