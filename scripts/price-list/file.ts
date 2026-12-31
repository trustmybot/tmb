// The price file: read, check, write. One row per line, so a diff of the file is readable.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { BASES, KINDS, TIERS, TTLS, type PriceFile, type Row } from "./types.ts";
import { ECB_URL } from "./ecb.ts";
import { VENDORS } from "./vendors.ts";

export function emptyFile(): PriceFile {
  return { schema_version: 1, vendors: {}, prices: [], exchange_rates: { source: ECB_URL, checked_at: null, days: [] } };
}

/** A JSON list with one item per line. */
export function lines(items: unknown[], indent: string): string {
  return items.length === 0 ? "[]" : `[\n${items.map((i) => `${indent}  ${JSON.stringify(i)}`).join(",\n")}\n${indent}]`;
}

/** The file's text: the one form --check accepts and an update writes, so old rows keep their bytes. */
export function serialize(file: PriceFile): string {
  const fx = file.exchange_rates;
  return [
    "{",
    `  "schema_version": ${file.schema_version},`,
    `  "vendors": ${JSON.stringify(file.vendors)},`,
    `  "prices": ${lines(file.prices.map(orderRow), "  ")},`,
    `  "exchange_rates": {`,
    `    "source": ${JSON.stringify(fx.source)},`,
    `    "checked_at": ${JSON.stringify(fx.checked_at)},`,
    `    "days": ${lines(fx.days, "    ")}`,
    "  }",
    "}",
    "",
  ].join("\n");
}

function orderRow(r: Row): Row {
  return {
    vendor: r.vendor, model: r.model, kind: r.kind, cache_ttl: r.cache_ttl, tier: r.tier, prompt_over: r.prompt_over, prompt_up_to: r.prompt_up_to, region: r.region,
    amount: r.amount, currency: r.currency, valid_from: r.valid_from, valid_from_basis: r.valid_from_basis, fetched_at: r.fetched_at, source: r.source,
  };
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const isTime = (v: unknown): boolean => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v));
const limit = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isInteger(v) && v > 0);

/** What is wrong with the fields of a Key in this object, or null. */
export function checkKey(r: Record<string, unknown>, at: string): string | null {
  const bad = (field: string): string => `${at}: ${field} is ${JSON.stringify(r[field])}`;
  if (typeof r.model !== "string" || r.model === "") return bad("model");
  if (!(KINDS as readonly unknown[]).includes(r.kind)) return bad("kind");
  if (r.cache_ttl !== null && !(TTLS as readonly unknown[]).includes(r.cache_ttl)) return bad("cache_ttl");
  if (!(TIERS as readonly unknown[]).includes(r.tier)) return bad("tier");
  if (!limit(r.prompt_over)) return bad("prompt_over");
  if (!limit(r.prompt_up_to)) return bad("prompt_up_to");
  if (r.region !== null && r.region !== "us") return bad("region");
  return null;
}

function checkRow(r: unknown, at: string): string | null {
  if (!isObject(r)) return `${at} is not an object`;
  const bad = (field: string): string => `${at}: ${field} is ${JSON.stringify(r[field])}`;
  if (!(VENDORS as readonly unknown[]).includes(r.vendor)) return bad("vendor");
  const wrongKey = checkKey(r, at);
  if (wrongKey) return wrongKey;
  if (r.amount !== null && !(typeof r.amount === "number" && Number.isFinite(r.amount) && r.amount >= 0)) return bad("amount");
  if (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency)) return bad("currency");
  if (!isTime(r.valid_from)) return bad("valid_from");
  if (!(BASES as readonly unknown[]).includes(r.valid_from_basis)) return bad("valid_from_basis");
  if (!isTime(r.fetched_at)) return bad("fetched_at");
  if (typeof r.source !== "string" || r.source === "") return bad("source");
  return null;
}

function checkDay(d: unknown, at: string): string | null {
  if (!isObject(d) || typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return `${at}: date is not YYYY-MM-DD`;
  if (d.base !== "EUR" || !isObject(d.rates) || !isTime(d.fetched_at)) return `${at}: base, rates or fetched_at is wrong`;
  const rate = Object.entries(d.rates).find(([c, v]) => !/^[A-Z]{3}$/.test(c) || typeof v !== "number" || !(v > 0));
  return rate ? `${at}: the rate of ${rate[0]} is ${JSON.stringify(rate[1])}` : null;
}

/** The problems of a file object, none when it is whole. */
export function problems(file: unknown): string[] {
  if (!isObject(file) || file.schema_version !== 1) return ["schema_version is not 1"];
  const found: string[] = [];
  const vendors = file.vendors;
  if (!isObject(vendors)) found.push("vendors is not an object");
  else {
    for (const [v, stamp] of Object.entries(vendors)) {
      if (!(VENDORS as readonly string[]).includes(v) || !isObject(stamp) || typeof stamp.source !== "string" || !isTime(stamp.checked_at)) found.push(`vendors.${v} is wrong`);
    }
  }
  if (!Array.isArray(file.prices)) found.push("prices is not a list");
  else file.prices.forEach((r, i) => void ((m) => m && found.push(m))(checkRow(r, `prices[${i}]`)));
  const fx = file.exchange_rates;
  if (!isObject(fx) || typeof fx.source !== "string" || !(fx.checked_at === null || isTime(fx.checked_at)) || !Array.isArray(fx.days)) found.push("exchange_rates is wrong");
  else {
    fx.days.forEach((d, i) => void ((m) => m && found.push(m))(checkDay(d, `exchange_rates.days[${i}]`)));
    const dates = fx.days.map((d) => (isObject(d) ? d.date : null));
    if (new Set(dates).size !== dates.length || dates.some((d, i) => i > 0 && String(d) < String(dates[i - 1]))) found.push("exchange_rates.days is not one entry per date in date order");
  }
  return found.slice(0, 20);
}

/** The file in this text; text that is not JSON, not whole, or not in the written form throws. */
export function parseFile(text: string, name: string): PriceFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`${name} is not JSON: ${(e as Error).message}`);
  }
  const found = problems(json);
  if (found.length > 0) throw new Error(`${name} is not a price file:\n${found.join("\n")}`);
  if (serialize(json as PriceFile) !== text) throw new Error(`${name} is not in the form this script writes (one row per line); a hand edit? run --check`);
  return json as PriceFile;
}

/** The file at this path, an empty one when there is none. */
export function readFile(path: string): PriceFile {
  return existsSync(path) ? parseFile(readFileSync(path, "utf8"), path) : emptyFile();
}

/** Writes beside the file and renames over it, so a reader sees the old file or the new one. */
export function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}
