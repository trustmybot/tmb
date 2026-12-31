// Runs & Gates' list over rows a test gives, answered as the server answers them: each address is filtered,
// searched, sorted and cut by the record's own pageOfRuns, so a step that changes the address shows what the
// page would. `onMore` reads the next page.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Intent } from "../../../src/dashboard/answers/index.ts";
import { shownEnding } from "../../../src/dashboard/record/failed-checks.ts";
import { billedName, billedOf } from "../../../src/dashboard/record/index.ts";
import path from "node:path";
import { createElement, useState } from "react";
import type { Actor } from "../../../src/engine/index.ts";
import { type ListedRun, pageOfRuns, parseRunFilters, parseRunSort } from "../../../src/dashboard/record/run-filters.ts";

type Row = Record<string, unknown>;
export type HarnessProps = { runs?: Row[]; checks?: Row[]; remoteChecks?: Row[] };

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// Non-literal paths keep the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const { RUN_PINS, RunList } = await import(path.join(WEB, "views", "runs", "RunsView.tsx"));
const { usePinChanging, usePinnedRows } = await import(path.join(WEB, "shared", "index.ts"));
const { useListParams } = (await import(path.join(WEB, "shared", "list", "index.ts"))) as { useListParams: () => URLSearchParams };

const textOrNull = (value: unknown) => (value === undefined || value === null ? null : String(value));
const msBetween = (row: Row) => (row.ended_at ? Date.parse(String(row.ended_at)) - Date.parse(String(row.started_at)) : null);

function listed(kind: "run" | "check", row: Row): ListedRun {
  const actor = row.created_by as Extract<Actor, { kind: "agent" }>;
  return {
    kind,
    id: String(row.id),
    title: textOrNull(row.task_title),
    dimensions: { role: actor.role, vendor: null, family: null, model: null, model_id: textOrNull(row.model), effort: null, billing: kind === "run" ? billedName(billedOf({ billing: null, provider: null, ...row })) : null },
    outcome: row.ended_at ? String(kind === "run" ? row.outcome : row.result) : "running",
    ending: null,
    host: actor.host,
    stopCause: null,
    startedAt: String(row.started_at),
    durationMs: msBetween(row),
    tokens: () => (row.usage as { total: number } | null | undefined)?.total ?? null,
    amount: () => [],
    intents: (row.intents ?? []) as Intent[],
    texts: [`${kind}:${String(row.id)}`, row.task_title, row.model, actor.role, actor.host],
  };
}

const listedRemote = (row: Row): ListedRun => {
  const ending = shownEnding(row as Parameters<typeof shownEnding>[0]);
  return {
    ...listed("check", { ...row, created_by: {} }),
    kind: "remote_check",
    title: String(row.name),
    dimensions: { role: null, vendor: null, family: null, model: null, model_id: null, effort: null, billing: null },
    outcome: `check_${ending ?? "not_known"}`,
    ending,
    host: null,
    startedAt: textOrNull(row.ended_at),
    durationMs: null,
    texts: [`remote_check:${String(row.id)}`, row.name, row.branch, ...(row.pull_requests as { url: string }[]).map((held) => held.url)],
  };
};

/** The answers of the first `pages` reads of the list at an address. */
export function answers({ runs = [], checks = [], remoteChecks = [] }: HarnessProps, params: URLSearchParams, pages = 1) {
  const rows = { run: runs, check: checks, remote_check: remoteChecks };
  const all = [...runs.map((row) => listed("run", row)), ...checks.map((row) => listed("check", row)), ...remoteChecks.map(listedRemote)];
  const read: Array<{ rows: Array<{ kind: string; row: Row }>; matching: number }> = [];
  for (let offset = 0; read.length < pages; offset += read.at(-1)!.rows.length) {
    const { page, ...counts } = pageOfRuns(all, { filters: parseRunFilters(params), sort: parseRunSort(params), offset });
    read.push({ rows: page.map(({ kind, id }) => ({ kind, row: rows[kind].find((row) => String(row.id) === id)! })), ...counts });
  }
  return read;
}

const MODEL_OPTIONS = { vendor: [], family: [], model: [], effort: [{ value: "high", runs: 1, conversations: 0 }] };
const useModelOptions = () => ({ data: MODEL_OPTIONS, isPlaceholderData: false });

export function ServedRunList(props: HarnessProps) {
  const params = useListParams();
  const [pages, setPages] = useState(1);
  const read = answers(props, params, pages);
  const shown = read.reduce((sum, page) => sum + page.rows.length, 0);
  return createElement(RunList, { pages: read, useModelOptions, onMore: shown < read[0]!.matching ? () => setPages(pages + 1) : undefined });
}

type Pin = { kind: string; id: string };

/** The same list with its rows pinned and unpinned as the page does it, by a stand-in for the server that keeps `pinned`; each write is counted in `harnessReads`. */
export function PinnableRunList({ pinned = [], ...props }: HarnessProps & { pinned?: Pin[] }) {
  const [client] = useState(() => {
    let pins = pinned;
    const writes: string[] = ((globalThis as { harnessReads?: string[] }).harnessReads = []);
    const rows = { run: props.runs ?? [], check: props.checks ?? [] } as Record<string, Row[]>;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const route = String(input).replace(/^.*\/api\//, "");
      if (route === "token") return Response.json({ token: "t" });
      if (route.startsWith("graph/repos")) return Response.json({ repos: [] });
      if (init?.method !== "POST") return Response.json({ cap: 3, pins: pins.map((pin) => ({ ...pin, repo: null, at: "", row: rows[pin.kind]!.find((row) => String(row.id) === pin.id) })) });
      const { kind, id } = JSON.parse(String(init.body)) as Pin;
      writes.push(`${route} ${kind}:${id}`);
      const others = pins.filter((pin) => pin.kind !== kind || pin.id !== id);
      pins = route.endsWith("/pin") ? [{ kind, id }, ...others] : others;
      return Response.json({});
    }) as typeof fetch;
    return new QueryClient();
  });
  return createElement(QueryClientProvider, { client }, createElement(PinnedList, props));
}

function PinnedList(props: HarnessProps) {
  const pins = usePinnedRows("runs", RUN_PINS);
  const changing = usePinChanging("runs", RUN_PINS);
  return createElement(RunList, { pages: answers(props, useListParams()), pins, changing });
}
