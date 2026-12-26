// DeepSeek's pricing page (markdown): the PRICING rows of "Model Details", one column per model. A price depends on
// the time of day, so each is a row of the tier off_peak or peak. The names a footnote says are billed as another
// model get that model's prices, when the footnote ties them to it in the one form read here.
import { parseDollars } from "./amounts.ts";
import { plainCell, tableUnder } from "./markdown.ts";
import { Collector, type Key, type ParsedVendor } from "./types.ts";

export const PRICING_URL = "https://api-docs.deepseek.com/quick_start/pricing.md";

const LABEL_COLUMNS = 3;
const KINDS: Record<string, Key["kind"]> = {
  "1M INPUT TOKENS (CACHE HIT)": "cache_read",
  "1M INPUT TOKENS (CACHE MISS)": "input",
  "1M OUTPUT TOKENS": "output",
};
const TIMES: Record<string, Key["tier"]> = { "OFF-PEAK": "off_peak", PEAK: "peak" };

const LEGACY = /The legacy names ((?:`[^`\s]+`(?:, and |, | and )?)+) are still accepted, but the corresponding models have been retired[,;] their requests are served by (?:the )?(\S+)(?: model)? and billed at the (\w+) price\./;

function readModel(header: string): string {
  const m = /^([a-z0-9][a-z0-9._-]*)(?:\(\d+\))?$/.exec(header);
  if (!m) throw new Error(`cannot read a model id from "${header}"`);
  return m[1]!;
}

/** The old names and the model whose prices they have: the one of that version whose id ends in the price's name. Null when the page does not say so exactly. */
function legacyNames(text: string, versions: ReadonlyMap<string, string>): { names: string[]; model: string } | null {
  const m = LEGACY.exec(text);
  if (!m) return null;
  const [, list, version, price] = m;
  const served = [...versions].filter(([model, v]) => v === version && model.endsWith(`-${price!.toLowerCase()}`));
  return served.length === 1 ? { names: [...list!.matchAll(/`([^`]+)`/g)].map((name) => name[1]!), model: served[0]![0] } : null;
}

export function parseDeepSeek(text: string): ParsedVendor {
  const { headers, rows } = tableUnder(text, "Model Details");
  if (headers.length <= LABEL_COLUMNS || headers.some((h, i) => (h === "MODEL") !== i < LABEL_COLUMNS)) {
    throw new Error(`Model Details: unknown table shape, headers are [${headers.join(" | ")}]`);
  }
  const models = headers.slice(LABEL_COLUMNS).map(readModel);
  if (new Set(models).size !== models.length) throw new Error(`Model Details: a model has two columns: ${models.join(", ")}`);
  const versions = new Map<string, string>();
  const prices: { kind: Key["kind"]; tier: Key["tier"]; amounts: number[] }[] = [];
  for (const row of rows) {
    const [label, asked, time, ...cells] = row.map(plainCell) as [string, string, string, ...string[]];
    const what = asked.replace(" / ", " "); // the markdown page's mark for a new line, which its HTML does not have
    if (label === "MODEL VERSION") models.forEach((model, i) => versions.set(model, cells[i]!));
    if (!/^PRICING(?:\(\d+\))?$/.test(label)) continue;
    const kind = KINDS[what];
    const tier = TIMES[time];
    if (!kind || !tier) throw new Error(`Model Details: unknown price "${what} | ${time}"`);
    prices.push({ kind, tier, amounts: cells.map((cell, i) => parseDollars(cell, `${models[i]} ${what} ${time}`)) });
  }
  for (const kind of Object.values(KINDS)) {
    for (const tier of Object.values(TIMES)) if (!prices.some((p) => p.kind === kind && p.tier === tier)) throw new Error(`Model Details: no ${kind} price for ${tier}`);
  }

  const out = new Collector();
  const legacy = legacyNames(text, versions);
  if (!legacy && /legacy (?:model )?names?/i.test(text)) out.skip("legacy names", "the page does not say in the known form which model's prices they have");
  models.forEach((model, i) => {
    for (const id of [model, ...(legacy?.model === model ? legacy.names : [])]) {
      for (const { kind, tier, amounts } of prices) out.add({ model: id, kind, tier }, [{ from: null, amount: amounts[i]! }]);
    }
  });
  return out.result();
}
