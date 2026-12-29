// The agent runs table's columns: the run's Status beside its Role, so it is in view
// without sideways scroll, and every column kept.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const COLUMNS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "columns.tsx");

describe("the agent runs table", () => {
  test("puts Status second, right after Role, and keeps all 12 columns in their order otherwise", async () => {
    const { RUN_COLUMNS } = (await import(COLUMNS)) as { RUN_COLUMNS: Array<{ key: string; header: string }> };
    expect(RUN_COLUMNS.map((c) => c.header)).toEqual([
      "Role",
      "Status",
      "Task",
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
});

describe("a run's row", () => {
  type RunRow = { facts: ReactElement };
  const RUN = { id: "r1", role: "worker", host: "codex", outcome: "stopped", stop_cause: "timeout", task_id: "t1", task_title: "Task 1", started_at: "2026-01-01T10:00:00Z", ended_at: "2026-01-01T10:30:00Z", model: "gpt-x", runner: "tmux", tool_calls: 1234 };

  test("says on Overview when the run ended, its runner and its tool calls too, which the Runs page's leaves out", async () => {
    const { runRow, runsAndChecks } = (await import(path.join(path.dirname(COLUMNS), "..", "views", "runs", "runRow.tsx"))) as {
      runRow: (row: object, options?: { isDetailed: boolean }) => RunRow;
      runsAndChecks: (runs: object[], checks: object[]) => object[];
    };
    const [run] = runsAndChecks([RUN], []);
    const said = (isDetailed: boolean) => textOf(renderToStaticMarkup(runRow(run!, { isDetailed }).facts));
    for (const words of ["worker", "Why it stopped: timeout", "Model: gpt-x", "Codex", "Duration: 30 min"]) for (const isDetailed of [true, false]) expect(said(isDetailed).toLowerCase()).toContain(words.toLowerCase());
    const ended = /ended (on|\d)/;
    expect(said(true)).toMatch(ended);
    for (const words of ["Runner: tmux", "Tool calls: 1,234"]) expect(said(true)).toContain(words);
    expect(said(false)).not.toMatch(ended);
    expect(said(false)).not.toMatch(/Runner|Tool calls/);
  });
});
