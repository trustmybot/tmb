// An agent run's facts: those a task's timeline lists, in their order, and those its row says on Overview.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PLANNER_MEANING } from "../../../src/dashboard/web/shared/help-copy.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const COLUMNS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "columns.tsx");

type RunFact = { key: string; header: ReactNode; cell: (run: object) => ReactNode };
const markup = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

const DASHBOARD = { host: "claude-code", address: null, name: "Dashboard", started_at: "2026-01-01T09:00:00Z", told_by: "name", billed_as: "subscription", api: null };
const CHECKOUT = { ...DASHBOARD, host: "codex", name: "Checkout" };

describe("a run in a task's timeline", () => {
  test("has its Status right after its Role, and names no task, which the page does", async () => {
    const { RUN_COLUMNS } = (await import(COLUMNS)) as { RUN_COLUMNS: RunFact[] };
    expect(RUN_COLUMNS.map((c) => (typeof c.header === "string" ? c.header : c.key))).toEqual([
      "Role",
      "Status",
      "planner",
      "Host",
      "Started",
      "Ended",
      "Model",
      "Runner",
      "Tokens",
      "Duration",
      "Tool calls",
      "Stop cause",
    ]);
  });

  test("names its planner with its app, the word which explains itself, and a dash for none", async () => {
    const { RUN_COLUMNS } = (await import(COLUMNS)) as { RUN_COLUMNS: RunFact[] };
    const { header, cell } = RUN_COLUMNS.find(({ key }) => key === "planner")!;
    expect(markup(header)).toMatch(/<button type="button"[^>]*aria-describedby="([^"]+)"[^>]*>Planner<\/button><div id="\1"[^>]*role="tooltip"/);
    expect(markup(header)).not.toContain("About Planner");
    expect(textOf(markup(header), "|").replaceAll(/\|+/g, "|")).toBe(`|Planner|${PLANNER_MEANING}|`);
    expect(textOf(markup(cell({ planners: [DASHBOARD] })), "|").replaceAll(/\|+/g, "|")).toBe("|Dashboard|Claude Code|");
    for (const run of [{}, { planners: [] }]) expect(textOf(markup(cell(run)))).toBe("—");
  });
});

describe("a run's row", () => {
  type RunRow = { facts: ReactElement };
  const RUN = { id: "r1", role: "worker", host: "codex", outcome: "stopped", stop_cause: "timeout", task_id: "t1", task_title: "Task 1", started_at: "2026-01-01T10:00:00Z", ended_at: "2026-01-01T10:30:00Z", model: "gpt-x", runner: "tmux", tool_calls: 1234 };

  test("says on Overview when the run ended, its runner and its tool calls too, which the Runs page's leaves out", async () => {
    const { runRow, runsAndChecks } = (await import(path.join(path.dirname(COLUMNS), "..", "views", "runs", "runRow.tsx"))) as {
      runRow: (row: object, options?: { isDetailed: boolean }) => RunRow;
      runsAndChecks: (runs: object[], checks: object[]) => object[];
    };
    const [run] = runsAndChecks([{ ...RUN, ended_at: "2026-01-02T10:30:00Z" }], []);
    const said = (isDetailed: boolean) => textOf(renderToStaticMarkup(runRow(run!, { isDetailed }).facts));
    for (const words of ["worker", "Why it stopped: timeout", "Model: gpt-x", "Codex", "Duration: 24.5 h"]) for (const isDetailed of [true, false]) expect(said(isDetailed).toLowerCase()).toContain(words.toLowerCase());
    const ended = /ended (on|\d)/;
    expect(said(true)).toMatch(ended);
    for (const words of ["Runner: tmux", "Tool calls: 1,234"]) expect(said(true)).toContain(words);
    expect(said(false)).not.toMatch(ended);
    expect(said(false)).not.toMatch(/Runner|Tool calls/);
  });

  test("says neither the role nor the time twice: a runner named as the role and an end that reads as the start are left out, and the start's hover keeps both times", async () => {
    const { runRow, runsAndChecks } = (await import(path.join(path.dirname(COLUMNS), "..", "views", "runs", "runRow.tsx"))) as {
      runRow: (row: object, options?: { isDetailed: boolean }) => RunRow;
      runsAndChecks: (runs: object[], checks: object[]) => object[];
    };
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const factsOf = (run: object, isDetailed = true) => renderToStaticMarkup(runRow(runsAndChecks([{ ...RUN, ...run }], [])[0]!, { isDetailed }).facts);
    const hovers = (html: string) => [...html.matchAll(/<time [^>]*title="([^"]*)"/g)].map(([, title]) => title);

    const same = factsOf({ runner: "worker", started_at: hoursAgo(8.8), ended_at: hoursAgo(8.2) });
    expect(textOf(same)).not.toContain("Runner");
    expect(hovers(same)).toEqual([expect.stringMatching(/^Started 8 hours ago, .+; ended .+/)]);
    expect(same.match(/>8 hours ago<\/time>/g)).toHaveLength(1);

    const apart = factsOf({ started_at: hoursAgo(8.5), ended_at: hoursAgo(3.5) });
    expect(textOf(apart)).toContain("Runner: tmux");
    expect(textOf(apart)).toContain("ended 3 hours ago");
    expect(hovers(apart)).toHaveLength(2);

    const running = factsOf({ started_at: hoursAgo(8.5), ended_at: null, outcome: null });
    expect(hovers(running)).toEqual([expect.not.stringContaining("ended")]);
    expect(hovers(factsOf({ started_at: hoursAgo(8.8), ended_at: hoursAgo(8.2) }, false))).toEqual([expect.not.stringContaining("ended")]);
  });

  test.each([
    ["one planner", [DASHBOARD], "Planner: Dashboard, Claude Code"],
    ["several, each with its app", [DASHBOARD, CHECKOUT], "Planner: Dashboard, Claude Code; Checkout, Codex"],
    ["one billed by the API", [{ ...DASHBOARD, billed_as: "api", api: "Anthropic API" }], "Planner: Dashboard, Claude Code, billed by the API"],
    ["several with one on a local model", [{ ...CHECKOUT, billed_as: "local" }, DASHBOARD], "Planner: Checkout, Codex, local model; Dashboard, Claude Code"],
    ["one of a name another app has too", [{ ...DASHBOARD, told_by: "app" }], "Planner: Dashboard, Claude Code"],
    ["one whose name says its app", [{ ...CHECKOUT, name: "Codex 3", billed_as: "local" }], "Planner: Codex 3, local model"],
    ["one with no name but its app's", [{ ...CHECKOUT, name: null }], "Planner: Codex"],
  ])("says on hover and to a screen reader %s", async (_, planners, words) => {
    const { runRow, runsAndChecks } = (await import(path.join(path.dirname(COLUMNS), "..", "views", "runs", "runRow.tsx"))) as {
      runRow: (row: object) => { side: ReactNode };
      runsAndChecks: (runs: object[], checks: object[]) => object[];
    };
    const [run] = runsAndChecks([{ ...RUN, planners }], []);
    expect(markup(runRow(run!).side)).toContain(`role="img" aria-label="${words}" title="${words}"`);
  });
});
