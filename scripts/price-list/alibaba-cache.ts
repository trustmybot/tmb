// Alibaba's page on context caching (markdown): which models cache automatically (implicit) or on request (explicit)
// in a scope, and what part of the input price a cache hit costs in each mode. A run does not say which mode it used.
import { parseDollars } from "./amounts.ts";
import { cellText } from "./markdown.ts";
import type { Key } from "./types.ts";

export const CACHE_URL = "https://www.alibabacloud.com/help/en/model-studio/context-cache.md";

/** A part of the input price, or amounts by the time of day. */
export type HitPrice = { share: number } | { peak: number; off_peak: number };
export type CachedInput = { price: HitPrice } | { reason: string };
type Region = Key["region"];
/** `prices`: null where the page says a model has another price than the general one, and not exactly which. */
type Mode = { models: { region: Region; model: string }[]; general: HitPrice; prices: { region: Region; model: string; price: HitPrice | null }[] };

const REGIONS: readonly Region[] = [null, "us"];
const SHARE = String.raw`(\d+(?:\.\d+)?)%`;

/** The lines from a heading to the next one of its level or higher, as plain text without the marks of a list. */
function linesUnder(lines: readonly string[], title: string): string[] {
  const at = lines.findIndex((line) => /^#+ /.test(line) && cellText(line.replace(/^#+/, "")) === title);
  if (at < 0) throw new Error(`the context cache page: the heading "${title}" is gone`);
  const level = /^#+/.exec(lines[at]!)![0].length;
  const length = lines.slice(at + 1).findIndex((line) => (/^(#+) /.exec(line)?.[1]!.length ?? Infinity) <= level);
  return lines.slice(at + 1, length < 0 ? undefined : at + 1 + length);
}

const plain = (line: string): string => cellText(line).replace(/^[->]\s+/, "");
const bullets = (lines: readonly string[]): string[] => lines.filter((line) => /^\s*- /.test(line)).map(plain);

function idsOf(list: string): string[] {
  const ids = list.split(/,? and |, /);
  const bad = ids.find((id) => !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(id));
  if (bad !== undefined) throw new Error(`the context cache page: cannot read a model id from "${bad}"`);
  return ids;
}

/** Null for a percentage with decimals: it is the rounded quotient of two prices (18.57% for $0.26 of $1.4), so it gives no exact price. */
const share = (percent: string): HitPrice | null => (percent.includes(".") ? null : { share: Number(percent) / 100 });

/** The models a mode supports in the two scopes the price list reads: International in Singapore, and United States. */
function supportedModels(lines: readonly string[]): Mode["models"] {
  const found: Mode["models"] = [];
  let tab = "";
  let region: Region | undefined;
  for (const raw of lines) {
    const opened = /<Tab title="([^"]+)"/.exec(raw);
    if (opened) {
      tab = opened[1]!;
      region = undefined;
      continue;
    }
    const line = plain(raw);
    if (line === "" || (tab !== "Singapore" && tab !== "United States (Virginia)")) continue;
    if (/^(?:Different service deployment scopes support different models\.|(?:Full-modal|Text generation) models)$/.test(line)) continue;
    const scope = /^(.+?) (?:service )?deployment scope:$/.exec(line)?.[1];
    if (scope !== undefined) region = scope === "United States" ? "us" : undefined;
    else if (line === "The following models are all within the international deployment scope.") region = null;
    else {
      const list = /^[^:]+: ?(.+)$/.exec(line);
      if (!list) throw new Error(`the context cache page: unknown line in the models of ${tab}: "${line.slice(0, 80)}"`);
      const ids = idsOf(list[1]!);
      if (region !== undefined) for (const model of ids) found.push({ region, model });
    }
  }
  for (const region of REGIONS) if (!found.some((entry) => entry.region === region)) throw new Error(`the context cache page lists no model for the scope ${region === "us" ? "United States" : "International"}`);
  return found;
}

/** What one clause of the sentence on GLM's shares says: they differ by region. */
function glmPrices(clause: string): Mode["prices"] {
  const same = new RegExp(`^For (.+), the ratio is ${SHARE} for the International deployment scope in Singapore and the US deployment scope in US \\(Virginia\\)$`).exec(clause) ?? new RegExp(`^(\\S+) is ${SHARE}$`).exec(clause);
  if (same) return idsOf(same[1]!).flatMap((model) => REGIONS.map((region) => ({ region, model, price: share(same[2]!) })));
  const split = new RegExp(`^(?:For (\\S+), the ratio|(\\S+)) is ${SHARE} in Singapore and ${SHARE} in other regions$`).exec(clause);
  if (split) return idsOf(split[1] ?? split[2]!).flatMap((model) => [{ region: null, model, price: share(split[3]!) }, { region: "us" as const, model, price: share(split[4]!) }]);
  if (new RegExp(`^It is ${SHARE} in all other cases, including the Global deployment scope$`).test(clause)) return [];
  throw new Error(`the context cache page: unknown clause on GLM's prices: "${clause}"`);
}

const everywhere = (ids: string, price: HitPrice | null): Mode["prices"] => idsOf(ids).flatMap((model) => REGIONS.map((region) => ({ region, model, price })));

function implicitMode(lines: readonly string[]): Mode {
  const mode: Pick<Mode, "prices"> & { general?: HitPrice | null } = { prices: [] };
  const isShare = `the unit price of cached_token is ${SHARE} of the unit price of input_token`;
  const billing = linesUnder(lines, "Billing");
  const example = billing.findIndex((line) => line.startsWith("Example:"));
  if (example < 0) throw new Error("the context cache page: cannot tell where the implicit prices end");
  for (const line of bullets(billing.slice(0, example))) {
    const general = new RegExp(`^Models other than (.+): ${isShare}$`).exec(line);
    const stated = new RegExp(`^(.+): ${isShare}$`).exec(line);
    const byHour = /^(.+): cached_token is billed at a fixed unit price, which is (\$[\d.]+) \(off-peak\) and (\$[\d.]+) \(peak\) per million tokens in all regions\.$/.exec(line);
    const glm = /^GLM \(deployed on Alibaba Cloud Model Studio\): the cached_token unit price ratio varies by region; for the specific prices, see the Model Studio console\. (.+)$/.exec(line);
    if (general) {
      mode.general = share(general[2]!);
      mode.prices.push(...everywhere(general[1]!, null));
    } else if (stated) mode.prices.push(...everywhere(stated[1]!, share(stated[2]!)));
    else if (byHour) mode.prices.push(...everywhere(byHour[1]!, { off_peak: parseDollars(byHour[2]!, line), peak: parseDollars(byHour[3]!, line) }));
    else if (glm) mode.prices.push(...glm[1]!.split(/[.;] /).flatMap(glmPrices));
    else if (!new RegExp(`: (?:the unit price of cached_token is not ${SHARE} of the unit price of input_token; for the specific prices, see |cache-hit input tokens are billed at a fixed unit price; for the unit price in each region, see )`).test(line)) {
      throw new Error(`the context cache page: unknown implicit price: "${line.slice(0, 120)}"`);
    }
  }
  if (!mode.general) throw new Error("the context cache page: no general implicit price");
  return { models: supportedModels(linesUnder(lines, "Supported models")), general: mode.general, prices: mode.prices };
}

function explicitMode(lines: readonly string[]): Mode {
  const rules = bullets(linesUnder(lines, "How billing works"));
  const general = rules.map((line) => new RegExp(`^Cache hit: Billed at ${SHARE} of the standard input unit price\\.$`).exec(line)?.[1]).find((percent) => percent !== undefined);
  const exceptions = rules.findIndex((line) => line.startsWith("Exceptions:"));
  const generalPrice = general === undefined ? null : share(general);
  if (!generalPrice || exceptions < 0) throw new Error("the context cache page: no general explicit price, or no exceptions to it");
  const prices = rules.slice(exceptions + 1).flatMap((line) => {
    const stated = new RegExp(`^([^:]+): .*\\. Cache hits are billed at ${SHARE} of the standard input unit price; `).exec(line);
    if (stated) return everywhere(stated[1]!, share(stated[2]!));
    const fixed = /^[^:]+: Cache creation and cache hits for (.+) are all billed at fixed unit prices that do not follow the general ratios above\./.exec(line);
    const other = /^([^:]+): .*(?:creation and hit prices do not follow the general ratios above|the cache hit price is not \d+% of the standard input unit price)\b/.exec(line);
    if (!fixed && !other) throw new Error(`the context cache page: unknown explicit price: "${line.slice(0, 120)}"`);
    return everywhere((fixed ?? other)![1]!, null);
  });
  return { models: supportedModels(linesUnder(lines, "Supported models")), general: generalPrice, prices };
}

/** The price in a mode, null when the page does not state it, undefined when the mode does not serve the model there. */
function priceIn(mode: Mode, model: string, region: Region): HitPrice | null | undefined {
  const isIt = (entry: { region: Region; model: string }): boolean => entry.model === model && entry.region === region;
  if (!mode.models.some(isIt)) return undefined;
  const own = mode.prices.filter(isIt).map(({ price }) => price);
  if (own.length === 0) return mode.general;
  // The general rule names each model with another price; a line of its own may then state it.
  const stated = own.filter((price) => price !== null);
  if (new Set(stated.map((price) => JSON.stringify(price))).size > 1) throw new Error(`the context cache page gives ${model} two prices in one mode`);
  return stated[0] ?? null;
}

const inWords = (price: HitPrice): string => ("share" in price ? `${Number((price.share * 100).toPrecision(12))}% of the input price` : `$${price.off_peak} or $${price.peak}`);

/** Reads the page into a lookup of what a model's cached input costs in a region, or why that is not known. */
export function parseContextCache(text: string): (model: string, region: Region) => CachedInput {
  const lines = text.split("\n");
  const implicit = implicitMode(linesUnder(lines, "Implicit Cache"));
  const explicit = explicitMode(linesUnder(lines, "Explicit Cache"));
  return (model, region) => {
    const automatic = priceIn(implicit, model, region);
    const requested = priceIn(explicit, model, region);
    if (automatic === undefined && requested === undefined) return { reason: "the context cache page does not list the model" };
    if (automatic === null || requested === null) return { reason: "the context cache page does not state the model's exact price" };
    if (automatic && requested && JSON.stringify(automatic) !== JSON.stringify(requested)) {
      return { reason: `it costs ${inWords(automatic)} with the implicit cache and ${inWords(requested)} with the explicit one, and a run does not say which it used` };
    }
    return { price: (automatic ?? requested)! };
  };
}
