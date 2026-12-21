// The dashboard's Model column for a run: the resolved model, with the requested one when it differs.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const COLUMNS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "columns.tsx");
type Cell = (row: Record<string, unknown>) => unknown;
const runModelCell = async (): Promise<Cell> => ((await import(COLUMNS)) as { runModelCell: Cell }).runModelCell;

describe("a run row's Model column", () => {
  test("shows the resolved model and the alias it was asked for when they differ", async () => {
    expect((await runModelCell())({ model: "claude-sonnet-5-5", requested_model: "sonnet" })).toBe("claude-sonnet-5-5 (asked: sonnet)");
  });

  test("shows the model alone when the requested one is the same, or NULL on an old row", async () => {
    const cell = await runModelCell();
    expect(cell({ model: "claude-sonnet-5-5", requested_model: "claude-sonnet-5-5" })).toBe("claude-sonnet-5-5");
    expect(cell({ model: "claude-sonnet-5-5", requested_model: null })).toBe("claude-sonnet-5-5");
  });
});
