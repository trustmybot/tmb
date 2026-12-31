// A small list under a head that holds every kind of filter: a drop-down list, a wheel picker, a number, two fields only a
// link sets and the Model menu. The list says how many rows the filters leave.
import { CalendarIcon, PlayIcon, StackIcon, StopIcon } from "@primer/octicons-react";
import path from "node:path";
import { createElement, Fragment } from "react";

type Row = Record<string, unknown>;
type Choice = Record<string, string[]>;

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const { applyFilters, ListHeader, MODEL_FIELDS, textValues, timeRangeField, useListQuery } = await import(path.join(WEB, "shared", "index.ts"));

const FIELDS = [
  { key: "kind", label: "Kind", icon: StackIcon, values: textValues("kind"), multi: "any" },
  { key: "status", label: "Status", icon: StackIcon, values: textValues("status") },
  ...MODEL_FIELDS.map((field: { key: string }) => ({ ...field, values: textValues(field.key) })),
  { kind: "number", key: "agent_runs", label: "Agent runs", icon: PlayIcon, number: (row: Row) => row.agent_runs },
  { key: "stop_cause", label: "Stop cause", icon: StopIcon, values: textValues("stop_cause"), chipOnly: true },
  timeRangeField({ key: "started", label: "Started", icon: CalendarIcon }, (row: Row) => row.started_at),
];

const ROWS: Row[] = [
  { kind: "code", status: "done", vendor: "Anthropic", family: "Claude Opus", agent_runs: 2, stop_cause: "timeout", started_at: "2026-01-02T12:00:00Z" },
  { kind: "code", status: "open", vendor: "OpenAI", family: "GPT", agent_runs: 5, stop_cause: null, started_at: "2026-01-03T12:00:00Z" },
  { kind: "docs", status: "failed", vendor: "OpenAI", family: "GPT", agent_runs: 9, stop_cause: "limit", started_at: "2026-01-04T12:00:00Z" },
];

const offered = (field: string, rows: Row[]) => [...new Set(rows.map((row) => row[field]))].map((value) => ({ value, runs: rows.filter((row) => row[field] === value).length, conversations: 0 }));

const useOptions = ({ vendor = [] }: Choice) => ({ data: { vendor: offered("vendor", ROWS), family: offered("family", ROWS.filter((row) => vendor.length === 0 || vendor.includes(String(row.vendor)))), model: [], model_id: [], effort: [] }, isPlaceholderData: false });

/** The head's width and that of each of its buttons, which the DOM under test does not lay out. */
function layOut(headerWidth: number): void {
  const { prototype } = (globalThis as unknown as { HTMLElement: { prototype: object } }).HTMLElement;
  Object.assign(prototype, {
    getBoundingClientRect(this: { parentElement: { hasAttribute(name: string): boolean } | null }) {
      return { left: 0, top: 0, right: 0, bottom: 0, height: 0, width: this.parentElement?.hasAttribute("data-list-header") ? headerWidth : 36 };
    },
  });
}

const SORT = { key: "started_at", desc: true };

export function ListUnderHead({ headerWidth, disabledReason }: { headerWidth?: number; disabledReason?: string }) {
  if (headerWidth !== undefined) layOut(headerWidth);
  const list = useListQuery(FIELDS, SORT);
  const shown = applyFilters(ROWS, list.narrowing, list.choice);
  const sort = { sort: SORT, choices: [{ name: "Newest first", sort: SORT }], columns: [] };
  const head = createElement(ListHeader, { list, filters: FIELDS, wheels: [{ keys: ["status"] }], model: { useOptions, disabledReason }, rows: ROWS, searchLabel: "Search", searchPlaceholder: "", tabs: null, sort });
  return createElement(Fragment, null, head, createElement("p", { "data-list-count": "" }, String(shown.length)));
}
