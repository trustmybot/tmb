// The dashboard's Model column for a run: the model that ran, else the requested one, and both in words when they clearly differ.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ranAnotherModel } from "../../../src/dashboard/record/ran-on.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const COLUMNS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "columns.tsx");
type Cell = (row: Record<string, unknown>) => unknown;
/** A run as the server answers it. */
const answered = (run: { model: string; requested_model: string | null }) => ({ ...run, ran_another_model: ranAnotherModel(run) });
const runModelCell = async (): Promise<Cell> => ((await import(COLUMNS)) as { runModelCell: Cell }).runModelCell;
/** The second line of a run's row in the Runs & Gates list. */
const runFacts = async () => {
  const { runRow } = (await import(path.join(path.dirname(COLUMNS), "..", "views", "runs", "runRow.tsx"))) as { runRow: (row: Record<string, unknown>) => { facts: ReactElement } };
  return (row: Record<string, unknown>) => renderToStaticMarkup(runRow(row).facts);
};

describe("a run row's Model column", () => {
  test.each([
    ["claude-opus-5-6", "opus"],
    ["claude-opus-5-6", "opus[1m]"],
    ["claude-opus-5-6", "claude-opus-5-6[1m]"],
    ["claude-opus-5-6[1m]", "claude-opus-5-6"],
    ["us.anthropic.claude-opus-5-6-20261101-v1:0", "claude-opus-5-6"],
    ["claude-opus-5-6", "anthropic/claude-opus-5-6"],
    ["anthropic/claude-opus-5.6", "claude-opus-5-6"],
    ["claude-opus-5-6", "best"],
    ["mystery", "opus"],
    ["claude-opus-5-6", "claude-opus-5-6"],
    ["claude-opus-5-6", null],
  ])("shows %s alone when %s was requested", async (model, requested_model) => {
    expect((await runModelCell())(answered({ model, requested_model }))).toBe(model);
  });

  test.each([
    ["claude-sonnet-5-6", "opus"],
    ["claude-sonnet-5-6", "opus[1m]"],
    ["openai/gpt-oss-120b", "sonnet"],
    ["claude-opus-5-6", "claude-opus-5-5"],
    ["anthropic/claude-opus-5.5", "claude-opus-5-6"],
    ["mystery-2", "mystery-1"],
  ])("says in words that %s ran when %s was requested, a clearly different model", async (model, requested_model) => {
    expect((await runModelCell())(answered({ model, requested_model }))).toBe(`${model}, ${requested_model} requested`);
  });

  test("shows the requested model by itself until its host reports one, and a dash when neither is known", async () => {
    const cell = await runModelCell();
    for (const model of [null, undefined, ""]) expect(cell({ model, requested_model: "opus" })).toBe("opus");
    for (const none of [null, undefined, ""]) expect(renderToStaticMarkup(cell({ model: null, requested_model: none }) as ReactElement)).toContain("—");
  });

  test("an empty cell says in a tooltip, and to a screen reader, that the model was not recorded", async () => {
    const words = "The model was not recorded for this run";
    const drawn = renderToStaticMarkup((await runModelCell())({ model: null }) as ReactElement);
    expect(drawn).toContain(`title="${words}"`);
    expect(drawn).toContain(`<span class="sr-only">${words}</span>`);
  });

  test("the run list's row names the model, and draws none for a run whose model was not recorded, a check or a remote check", async () => {
    const facts = await runFacts();
    expect(facts({ kind: "run", role: "worker", model: "claude-sonnet-5-5" })).toMatch(/title="Model".*claude-sonnet-5-5/);
    for (const kind of ["run", "check", "remote_check"]) expect(facts({ kind, model: null })).not.toContain('title="Model"');
  });
});

describe("a run row's Host column", () => {
  test("is its app's logo on the same chip as the role's, then the app's name in words, in the run list too, which draws no host for a row with none", async () => {
    const { RUN_COLUMNS } = (await import(COLUMNS)) as { RUN_COLUMNS: Array<{ key: string; cell: Cell }> };
    const facts = await runFacts();
    const inTable = (host: string | null) => renderToStaticMarkup(RUN_COLUMNS.find((column) => column.key === "host")!.cell({ kind: "run", role: "worker", host }) as ReactElement);
    const inList = (host: string | null) => /<span title="Host">.*$/.exec(facts({ kind: "check", host }))?.[0] ?? "";
    for (const shown of [inTable, inList]) {
      expect(shown("claude-code")).toMatch(/<span aria-hidden="true" data-app-logo="claude-code" class="[^"]*size-5/);
      expect(textOf(shown("claude-code"))).toBe("Claude Code");
      expect(textOf(shown("host-quiet"))).toBe("Host Quiet");
    }
    expect(textOf(inTable(null))).toBe("—");
    expect(inList(null)).toBe("");
  });
});
