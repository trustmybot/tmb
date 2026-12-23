// The project's Theme settings in the served page: written into its data block as JSON that no value
// can break out of, and never into a script's text.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { withThemeValues } from "../../../src/dashboard/routes/theme.ts";
import { inlineScript } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PAGE = readFileSync(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "index.html"), "utf8");

/** What an HTML parser finds in `html`: each element's tag, and the data block's text. */
function parsed(html: string): { tags: string[]; data: string } {
  const tags: string[] = [];
  let data = "";
  new HTMLRewriter()
    .on("*", { element: (el) => void tags.push(el.tagName) })
    .on("script#tmb-theme", { text: (chunk) => void (data += chunk.text) })
    .transform(html);
  return { tags, data };
}

const HOSTILE = [`</script><script>globalThis.ran = true</script>`, `</SCRIPT ><img src=x onerror="globalThis.ran = true">`, `<!--<script>`, `"'};globalThis.ran = true;//`, `\\" $& $\` \u2028 &lt;/script&gt;`];

describe("the served page's data block", () => {
  test("holds the values as JSON", () => {
    const values = { color_mode: "dark", background: "rain" };
    expect(JSON.parse(parsed(withThemeValues(PAGE, values)).data)).toEqual(values);
  });

  test.each(HOSTILE)("keeps %j as text: no element is added, the script is unchanged, and nothing runs or is applied", (hostile) => {
    const html = withThemeValues(PAGE, { background: hostile, font: hostile });
    const { tags, data } = parsed(html);
    expect(tags).toEqual(parsed(PAGE).tags);
    expect(data).not.toContain("<");
    expect(JSON.parse(data)).toEqual({ background: hostile, font: hostile });
    expect(inlineScript(html)).toBe(inlineScript(PAGE));

    const applied: string[] = [];
    const document = { getElementById: () => ({ textContent: data }), documentElement: { setAttribute: (name: string) => applied.push(name) } };
    new Function("localStorage", "document", inlineScript(html))({ getItem: () => null }, document);
    expect(applied).toEqual([]);
    expect(globalThis).not.toHaveProperty("ran");
  });
});
