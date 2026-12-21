// The Audit page's detail: a setting change's new value as fields labelled by their keys in words,
// never as raw JSON; other entries keep their own text.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Column = { key: string; cell?: (row: Record<string, unknown>) => ReactNode };

// Loaded by a non-literal path, as render-page.ts loads the page, which keeps the pages, checked by
// the dashboard's own tsconfig, out of the root typecheck.
const AUDIT = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "audit");
const { AUDIT_COLUMNS } = (await import(path.join(AUDIT, "AuditView.tsx"))) as { AUDIT_COLUMNS: Column[] };
const { keyWords } = (await import(path.join(AUDIT, "fields.tsx"))) as { keyWords: (key: string) => string };

/** The Detail cell of `row`, rendered. */
const detail = (row: Record<string, unknown>) => renderToStaticMarkup(createElement("div", null, AUDIT_COLUMNS.find((c) => c.key === "detail")!.cell!(row)));
const text = (html: string) => textOf(html, " ").replace(/\s+/g, " ").trim();

describe("the Audit page's detail", () => {
  test("an object value shows each field labelled by its key in words, nested ones too, and no JSON", () => {
    const html = detail({ what: "setting:repos", detail: "via settings_set", value: { base_branch: "main", checks: ["bun test", "bun run lint"], prTests: { required: true } } });
    expect(html).toContain("<dt");
    expect(text(html)).toBe("base branch main checks bun test, bun run lint pr tests required true via settings_set");
    expect(text(html)).not.toMatch(/[{}"[\]]/);
  });

  test("a word, a number or a list shows as text, without JSON quotes", () => {
    expect(text(detail({ detail: "", value: "claude-code" }))).toBe("claude-code");
    expect(text(detail({ detail: "", value: 3 }))).toBe("3");
    expect(text(detail({ detail: "", value: ["a", "b"] }))).toBe("a, b");
    expect(text(detail({ detail: "", value: [] }))).toBe("none");
  });

  test("an entry with no value shows its own text, or a dash when it has none", () => {
    expect(text(detail({ what: "waiver", detail: "abc123: flaky", value: null }))).toBe("abc123: flaky");
    expect(text(detail({ what: "setting:host", detail: "", value: null }))).toBe("—");
  });

  test("keys read as words whatever their case", () => {
    expect(keyWords("base_branch")).toBe("base branch");
    expect(keyWords("baseBranch")).toBe("base branch");
    expect(keyWords("pr-tests")).toBe("pr tests");
  });
});
