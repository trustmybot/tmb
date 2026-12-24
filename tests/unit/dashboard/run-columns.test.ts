// The agent runs table's columns: the run's Outcome beside its Role, so the status is in view
// without sideways scroll, and every column kept.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const COLUMNS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "columns.tsx");

describe("the agent runs table", () => {
  test("puts Outcome second, right after Role, and keeps all 13 columns in their order otherwise", async () => {
    const { RUN_COLUMNS } = (await import(COLUMNS)) as { RUN_COLUMNS: Array<{ key: string; header: string }> };
    expect(RUN_COLUMNS.map((c) => c.header)).toEqual([
      "Role",
      "Outcome",
      "Task",
      "Feature",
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
