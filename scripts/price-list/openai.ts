// OpenAI's pricing page (markdown): the Standard, Fast, Ultrafast, Batch and Flex tables of "Flagship models"
// and the Standard and Fast tables of "Specialized models". The multimodal, fine-tuning and tools tables are not read.
import { parseDollars } from "./amounts.ts";
import { plainCell, readTable, type RawTable } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://developers.openai.com/api/docs/pricing.md";

type Tier = "standard" | "fast" | "ultrafast" | "batch" | "flex";
const FLAGSHIP: Tier[] = ["standard", "fast", "ultrafast", "batch", "flex"];
const SPECIALIZED: Tier[] = ["standard", "fast"];
const STARTS = ["Flagship models", "Specialized models"];
// The last four are headings of older copies.
const ENDS = ["Multimodal models", "Tools", "Fine-tuning", "Finetuning", "Cyber models", "Life sciences models", "Legal model configurations"];
// Older copies give a promotion a table of its own, in force on that day, and the later list price another one.
const PROMOTION = "### Ultrafast promotion pricing data";
const AFTER_PROMOTION = "### Ultrafast list pricing data";
const SKIPPED_CATEGORIES = ["Embedding", "Moderation"];

type Priced = Pick<Key, "kind" | "cache_ttl">;
const PRICE_COLUMNS: Record<string, Priced> = {
  input: { kind: "input", cache_ttl: null },
  output: { kind: "output", cache_ttl: null },
  "cached input": { kind: "cache_read", cache_ttl: null },
  "30m write": { kind: "cache_write", cache_ttl: "30m" },
  "12h write": { kind: "cache_write", cache_ttl: "12h" },
};

/** The limit between short and long context, from the sentence that states it, in either wording the page has used. */
function contextLimit(text: string): number {
  const count = (digits: string): number => Number(digits.replace(/,/g, ""));
  const limits = [
    ...[...text.matchAll(/up to ([\d,]+) input tokens/g)].map((m) => count(m[1]!)),
    ...[...text.matchAll(/Short context: ≤([\d,]+)K input tokens\. Long context: >([\d,]+)K input tokens\./g)].flatMap((m) => [count(m[1]!) * 1000, count(m[2]!) * 1000]),
  ];
  if (limits.length === 0) throw new Error('the sentence with "up to <n> input tokens" or "≤<n>K input tokens" (the short and long context limit) is gone');
  if (new Set(limits).size > 1) throw new Error(`the page states different short and long context limits: ${[...new Set(limits)].join(", ")}`);
  return limits[0]!;
}

type Column = { index: number; price: Priced; context: "short" | "long" | null };

function priceColumns(table: RawTable, firstPriceColumn: number): Column[] {
  return table.headers.slice(firstPriceColumn).map((header, i) => {
    const m = /^(?:(short|long) context )?(input|output|cached input|30m write|12h write)$/i.exec(header);
    if (!m) throw new Error(`unknown column "${header}" in a pricing table`);
    return { index: firstPriceColumn + i, price: PRICE_COLUMNS[m[2]!.toLowerCase()]!, context: (m[1]?.toLowerCase() as "short" | "long" | undefined) ?? null };
  });
}

function readModel(cell: string): { model: string; context: "short" | "long" | null } {
  const text = plainCell(cell);
  const m = /^(\S+?)(?: \((?:(<)\d+K context length|(short) context|(long) context)\))?$/.exec(text);
  if (!m || !/^[a-z0-9][a-z0-9._-]*$/i.test(m[1]!)) throw new Error(`cannot read a model id from "${text}"`);
  return { model: m[1]!, context: m[2] || m[3] ? "short" : m[4] ? "long" : null };
}

export function parseOpenAI(text: string): ParsedVendor {
  const limit = contextLimit(text);
  const lines = text.split("\n");
  const out = new Collector();
  const seen = new Set<string>();
  let section: "flagship" | "specialized" | null = null;
  let tier: Tier | null = null;
  let isPromoted = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (STARTS.includes(line)) {
      section = line.startsWith("Flagship") ? "flagship" : "specialized";
      tier = null;
    } else if (ENDS.includes(line)) section = null;
    if (line === PROMOTION) isPromoted = true;
    else if (line === AFTER_PROMOTION && isPromoted) tier = null;
    const label = /^(?:#### )?(Standard|Fast|Ultrafast|Batch|Flex)$/.exec(line);
    if (label) tier = label[1]!.toLowerCase() as Tier;
    if (!section || !tier || !(section === "flagship" ? FLAGSHIP : SPECIALIZED).includes(tier)) continue;
    const table = readTable(lines, i);
    if (!table) continue;
    i = table.next - 1;
    seen.add(`${section} ${tier}`);
    const categorized = table.headers[0] === "Category";
    const modelAt = categorized ? 1 : 0;
    if (table.headers[modelAt] !== "Model") throw new Error(`a ${section} ${tier} table has headers [${table.headers.join(" | ")}], expected a Model column`);
    const columns = priceColumns(table, modelAt + 1);
    for (const row of table.rows) {
      const { model, context: modelContext } = readModel(row[modelAt]!);
      const category = categorized ? plainCell(row[0]!).split(" ")[0]! : "";
      if (SKIPPED_CATEGORIES.includes(category)) {
        out.skip(model, `${category} models are not read`);
        continue;
      }
      for (const column of columns) {
        const cell = plainCell(row[column.index]!);
        if (cell === "-") continue;
        const context = column.context ?? modelContext;
        const amount = parseDollars(cell, `${model} ${table.headers[column.index]}`);
        out.add({ model, ...column.price, tier, prompt_over: context === "long" ? limit : null, prompt_up_to: context === "short" ? limit : null }, [{ from: null, amount }]);
      }
    }
  }
  for (const [name, tiers] of [["flagship", FLAGSHIP], ["specialized", SPECIALIZED]] as const) {
    for (const t of tiers) if (!seen.has(`${name} ${t}`)) throw new Error(`no ${t} table under the ${name} models`);
  }
  return out.result();
}
