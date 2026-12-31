import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { parseAlibaba } from "../../../../scripts/price-list/alibaba.ts";
import { parseAnthropicHtml, textsIn } from "../../../../scripts/price-list/anthropic-html.ts";
import { parseGroqHtml } from "../../../../scripts/price-list/groq.ts";
import { MAX_SPAN, elementsOf, htmlToMarkdown } from "../../../../scripts/price-list/html.ts";
import { plainCell, stripLinks } from "../../../../scripts/price-list/markdown.ts";
import { parseOpenAI } from "../../../../scripts/price-list/openai.ts";
import { ALIBABA_CACHE, ALIBABA_PRICING, ANTHROPIC_PRICING_HTML, OPENAI_PRICING, groqHtml } from "./fixtures.ts";

setDefaultTimeout(30_000);

/** The page with one part replaced, which it must have. */
function changed(page: string, from: string, to: string): string {
  expect(page).toContain(from);
  return page.replace(from, () => to);
}
const contentsOf = (html: string, ...names: string[]): string[] => elementsOf(html, names).map(({ content }) => content);
const alibaba = (from: string, to: string) => () => parseAlibaba(changed(ALIBABA_PRICING, from, to), ALIBABA_CACHE);
const ALIBABA_CELL = "<td>\\$1.2</td>";
const IDS = ["claude-opus-5-6", "claude-opus-4-5"];

describe("time to read", () => {
  const READERS = path.join(import.meta.dir, "../../../../scripts/price-list");
  /** Far above the milliseconds a linear read of this length takes, and far below the half minute or more of a quadratic one. */
  const KILLED_AFTER_MS = 8000;
  const LENGTH = 400_000;

  test.each([
    ["links that never open", "markdown.ts", "stripLinks", "["],
    ["links without an address", "markdown.ts", "stripLinks", "[a]"],
    ["addresses that never close", "markdown.ts", "stripLinks", "[a]("],
    ["tags that never close", "markdown.ts", "plainCell", "<b "],
    ["comments that never close", "anthropic-html.ts", "textsIn", "<!-- >"],
    ["comments that close", "anthropic-html.ts", "textsIn", "<!-- a -->"],
    ["a less-than sign that starts no tag", "anthropic-html.ts", "textsIn", "<"],
    ["scripts that never close", "anthropic-html.ts", "textsIn", "<script>"],
  ])("%s are read in linear time", (_, module, reader, piece) => {
    const script = `
      const reader = await import(${JSON.stringify(path.join(READERS, module))});
      const input = ${JSON.stringify(piece)}.repeat(${Math.ceil(LENGTH / piece.length)});
      try { reader.${reader}(input); } catch (error) { if (!/cannot tell where a tag ends/.test(error.message)) throw error; }`;
    const child = Bun.spawnSync([process.execPath, "-e", script], { timeout: KILLED_AFTER_MS, stdout: "pipe", stderr: "pipe" });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitedDueToTimeout ?? false).toBe(false);
    expect(child.exitCode).toBe(0);
  });

  test("a link gives its text, and what is no whole link stays", () => {
    for (const [cell, text] of [
      ["[a](b) and [c](d)", "a and c"],
      ["[[a](b)", "[a"],
      ["[![logo](x)name](y)z", "![logoname](y)z"],
      ["[a] [b](c)", "[a] b"],
      ["[a](b", "[a](b"],
      ["[a", "[a"],
      ["[](b)c", "c"],
      ["", ""],
    ] as const) expect(stripLinks(cell)).toBe(text);
  });
});

describe("a cell that spans more than the limit", () => {
  const table = (attribute: string): string => `<table><tr><td ${attribute}>a</td></tr></table>`;

  test("makes an HTML page unreadable, and one at the limit does not", () => {
    for (const side of ["colspan", "rowspan"]) {
      expect(() => htmlToMarkdown(table(`${side}="${MAX_SPAN + 1}"`))).toThrow(/spans/);
      expect(() => htmlToMarkdown(table(`${side}="${"9".repeat(400)}"`))).toThrow(/spans/);
      expect(htmlToMarkdown(table(`${side}="${MAX_SPAN}"`))).toContain("| a |");
    }
  });

  test("makes Alibaba's page unreadable, and one at the limit is read as a span", () => {
    for (const side of ["rowSpan", "colSpan"]) {
      for (const span of [MAX_SPAN + 1, 4_000_000_000]) expect(alibaba(ALIBABA_CELL, `<td ${side}={${span}}>\\$1.2</td>`)).toThrow(/spans/);
      expect(alibaba(ALIBABA_CELL, `<td ${side}={${MAX_SPAN}}>\\$1.2</td>`)).toThrow(/overlap|columns|below the last row/);
    }
  });
});

describe("text that a damaged tag would hide", () => {
  test("a tag or a comment that never closes is refused in a cell", () => {
    for (const cell of ["$1.2 <b, $9 above", "$1.2 <b, $9 <i>above</i>", "$1.2 </b", "$1.2 <!-- $9 above", "$1.2 <b '> or $9 <i '>"]) {
      expect(() => textsIn(cell)).toThrow(/cannot tell where a tag ends/);
    }
    expect(textsIn("$1.2 <128K, $9>")).toEqual(["$1.2 <128K, $9>"]);
    expect(() => parseAnthropicHtml(changed(ANTHROPIC_PRICING_HTML, "$20<", "$20 <b, $9 above<"), IDS)).toThrow(/cannot tell where a tag ends/);
    expect(() => parseGroqHtml(groqHtml("0.15 <b, $9 above", "0.60"))).toThrow(/cannot tell where a tag ends/);
  });

  test("a comment ends where a browser ends it, and joins the text around it", () => {
    expect(textsIn("$4<!-- a --!> or $9<!-- b -->")).toEqual(["$4 or $9"]);
    expect(textsIn("$4<!--> or $9<!-- b -->")).toEqual(["$4 or $9"]);
    expect(textsIn("$4<!---> or $9<!-- b -->")).toEqual(["$4 or $9"]);
    expect(textsIn("$<!-- a > b -->4")).toEqual(["$4"]);
  });

  test("a hidden element is no text and parts the text around it", () => {
    expect(textsIn("$4<script>1 < 2</script>5<svg/> or $9<svg></svg>")).toEqual(["$4", "5", "or $9"]);
  });

  test("Alibaba's reader gives no price for a cell with it", () => {
    for (const text of [" <128K, \\$9>", " <Token≤128K, \\$9>", " <b \\$9 <br>", " <!-- a --!> or \\$9 <!-- b -->"]) {
      expect(alibaba(ALIBABA_CELL, `<td>\\$1.2${text}</td>`)).toThrow(/cannot read a price from "\$1\.2 ?</);
    }
    expect(alibaba(ALIBABA_CELL, "<td>\\$1.2<BR>5</td>")).toThrow(/cannot read a price from "\$1\.2 5"/);
  });

  test("plainCell keeps it, so its callers give no price", () => {
    expect(plainCell("$1.2 <b $9 <br>")).toBe("$1.2 < b $9");
    expect(plainCell("$1.2 <128K, $9>")).toBe("$1.2 <128K, $9>");
    expect(plainCell('<b class="x">$1.2</b><br/> <!-- a -->each')).toBe("$1.2 each");
    const row = OPENAI_PRICING.split("\n").find((line) => /^\|.*\| *\$[\d.]+ *\|/.test(line))!;
    const price = /\$[\d.]+/.exec(row)![0];
    for (const text of [" <b $9 <br>", " <128K, $9>"]) {
      expect(() => parseOpenAI(changed(OPENAI_PRICING, row, row.replace(price, () => price + text)))).toThrow(/cannot read a price/);
    }
  });
});

describe("where a cell ends", () => {
  test("is outside comments, attributes and scripts", () => {
    for (const content of ["$0.6<!-- </td > --> or $9", '$0.6<b title="</td>"> or $9</b>', "$0.6<b title='</td>'> or $9</b>", "$0.6<script>'</td>'</script> or $9"]) {
      expect(contentsOf(`<tr><td>${content}</td><td>b</td></tr>`, "td")).toEqual([content, "b"]);
    }
    expect(contentsOf('<td title="</td>">$4</td><!-- <td>$9</td> -->', "td")).toEqual(["$4"]);
  });

  test("is refused when it cannot be told", () => {
    for (const html of ["<td>$4", "<td>$4<td>$9</td>", "<td>$4</td $9 <td>$5</td>", "<td $9</td> <td>$5</td>"]) {
      expect(() => elementsOf(html, ["td"])).toThrow(/cannot tell where a/);
    }
  });

  test("is found for tags in any case", () => {
    expect(elementsOf('<TR Class="a"><Td>1</tD></TR>', ["tr"])).toEqual([{ name: "tr", attributes: ' Class="a"', content: "<Td>1</tD>" }]);
    const upper = (page: string): string => page.replace(/<\/?(?:table|thead|tbody|tr|t[hd])\b/g, (tag) => tag.toUpperCase());
    expect(parseGroqHtml(upper(groqHtml("0.15", "0.60")))).toEqual(parseGroqHtml(groqHtml("0.15", "0.60")));
    expect(parseAnthropicHtml(upper(ANTHROPIC_PRICING_HTML), IDS)).toEqual(parseAnthropicHtml(ANTHROPIC_PRICING_HTML, IDS));
    expect(parseAlibaba(upper(ALIBABA_PRICING), ALIBABA_CACHE)).toEqual(parseAlibaba(ALIBABA_PRICING, ALIBABA_CACHE));
  });

  test("a price beside a comment with an end tag is not read alone", () => {
    const hidden = "<!-- </td > --> or ";
    expect(() => parseGroqHtml(changed(groqHtml("0.15", "0.60"), "output</span></span>", `output</span></span>${hidden}$9`))).toThrow(/cannot read a price/);
    expect(() => parseAnthropicHtml(changed(ANTHROPIC_PRICING_HTML, "$20<", "$20<!-- </td> --> or $9<"), IDS)).toThrow(/cannot read a price/);
    expect(alibaba(ALIBABA_CELL, `<td>\\$1.2${hidden}\\$9</td>`)).toThrow(/cannot read a price/);
  });

  test("a table whose end is in a comment is refused, so no row after it is left out", () => {
    expect(alibaba(ALIBABA_CELL, `${ALIBABA_CELL}<!--\n</table>\n-->`)).toThrow(/cannot tell where a/);
  });
});
