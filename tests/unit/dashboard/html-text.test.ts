// The dashboard tests' text helpers: tags stripped until none is left, regular-expression literals
// that match only themselves, and a page's inline script whatever its end tag's case or spacing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { escapeRegExp, inlineScript, textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("textOf", () => {
  test("keeps the text between tags", () => {
    expect(textOf('<p class="a">one <b>two</b></p>')).toBe("one two");
  });

  test("leaves no tag behind in nested or broken markup", () => {
    for (const html of ["<<b>script>alert(1)</script>", "<scr<script>ipt>alert(1)", "<><i>x</i>"]) expect(textOf(html)).not.toMatch(/<[^>]+>/);
    expect(textOf("<<b>script>alert(1)</script>")).toBe("script>alert(1)");
  });

  test("puts the separator in each tag's place", () => {
    expect(textOf("<dt>a</dt><dd>b</dd>", " ")).toBe(" a  b ");
  });

  test("returns empty markup unchanged", () => {
    expect(textOf("")).toBe("");
  });
});

describe("escapeRegExp", () => {
  test("makes every metacharacter, the backslash too, match only itself", () => {
    const text = String.raw`.tmb-x \d*+?^$ {1}(a|b)[c]/`;
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
    expect(new RegExp(escapeRegExp(".a")).test("xa")).toBe(false);
    expect(new RegExp(escapeRegExp(String.raw`\d`)).test("1")).toBe(false);
  });
});

describe("inlineScript", () => {
  test("reads the script whatever its end tag's case, spacing or attributes", () => {
    expect(inlineScript("<head><script>a()</script></head>")).toBe("a()");
    expect(inlineScript("<SCRIPT>b()</SCRIPT >")).toBe("b()");
    expect(inlineScript("<script >c()</script foo='bar'>")).toBe("c()");
  });

  test("skips a script with a source", () => {
    expect(inlineScript('<script type="module" src="x.js"></script><script>d()</script>')).toBe("d()");
  });

  test("names a page with no inline script", () => {
    expect(() => inlineScript("<p></p>")).toThrow("no inline <script> block");
  });
});
