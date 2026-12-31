// The first table of Anthropic's pricing page as HTML: the standard prices of the models it features. It is
// archived more often than the markdown page, and says nothing of other tiers, regions or models.
import { parseDollars } from "./amounts.ts";
import { MODEL_NAME, idsNamed } from "./anthropic.ts";
import { COMMENT, elementsOf, spanOf, tokensOf, unknownEnd } from "./html.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const HTML_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

const HEADERS = ["Model", "Base tokens", "Prompt caching", "Name", "Input", "Output", "5m writes", "1h writes", "Hits and refreshes"];
const PRICES: Pick<Key, "kind" | "cache_ttl">[] = [
  { kind: "input", cache_ttl: null },
  { kind: "output", cache_ttl: null },
  { kind: "cache_write", cache_ttl: "5m" },
  { kind: "cache_write", cache_ttl: "1h" },
  { kind: "cache_read", cache_ttl: null },
];

/** Whether the table can hold a price under this key: a standard one, without a condition. */
export const isInHtmlTable = (key: Key): boolean => key.tier === "standard" && key.region === null && key.prompt_over === null && key.prompt_up_to === null;

/** The pieces of text between a cell's tags. A comment does not end a piece; a tag or a comment that never closes throws. */
export function textsIn(html: string): string[] {
  const pieces = [""];
  for (const token of tokensOf(html)) {
    if ("text" in token) {
      if (token.cut !== undefined) throw unknownEnd(html, token.start);
      pieces[pieces.length - 1] += token.text;
    } else if (!("hidden" in token && token.hidden === COMMENT)) pieces.push("");
  }
  return pieces.map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t !== "");
}

/** The table's prices of the models with these ids; a table in a form we do not know throws. */
export function parseAnthropicHtml(html: string, ids: readonly string[]): ParsedVendor {
  const table = elementsOf(html, ["table"])[0]?.content ?? "";
  const head = elementsOf(table, ["thead"])[0]?.content ?? "";
  const headers = elementsOf(head, ["th"]).map((h) => textsIn(h.content).join(" "));
  if (headers.join("|") !== HEADERS.join("|")) throw new Error(`the first table is not the model prices, its headers are [${headers.join(" | ")}]`);
  const out = new Collector();
  let rowsOfSameModel = 0;
  for (const { content: row } of elementsOf(table, ["tr"])) {
    if (rowsOfSameModel > 0) {
      rowsOfSameModel--;
      continue;
    }
    const tds = elementsOf(row, ["td"]);
    if (tds.length === 0) continue; // a row of headers, or a heading between the rows
    const cells = tds.map((td) => td.content);
    const name = textsIn(cells[0]!)[0] ?? "";
    if (!MODEL_NAME.test(name) || cells.length !== PRICES.length + 1) throw new Error(`cannot read the row of "${name}" in the table of model prices`);
    // A model with a price per prompt size has a row for each, and its cells say which.
    rowsOfSameModel = spanOf(tds[0]!.attributes, "rowspan") - 1;
    if (cells.some((c) => textsIn(c).some((t) => /\bfor prompts\b/.test(t)))) {
      out.skip(name, "a price for some prompt sizes only");
      continue;
    }
    const amounts = cells.slice(1).map((c) => parseDollars(textsIn(c).join(" ").replace(/ ?\/ ?MTok$/, ""), name));
    const found = idsNamed(name, ids);
    if (found.length > 1) throw new Error(`${name}: ${found.length} ids match`);
    if (found.length === 1) amounts.forEach((amount, i) => out.add({ ...PRICES[i]!, model: found[0]!, tier: "standard" }, [{ from: null, amount }]));
  }
  return out.result();
}
