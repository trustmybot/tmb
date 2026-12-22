// The published price file (docs/contributing/PRICE_LIST.md): one read of it, checked by type and form.
import type { PriceRow } from "../engine/index.ts";

export const PRICE_FILE_URL = "https://raw.githubusercontent.com/trustmybot/tmb/prices/prices.json";
const TIMEOUT_MS = 20_000;
const MAX_MB = 20;
const MAX_BYTES = MAX_MB * 1024 * 1024;

/** A row of the file; its place in the list is its place in the file. */
export type PublishedPrice = Omit<PriceRow, "id"> & { validFromBasis: string; fetchedAt: string; source: string };
/** One day's rates: units of each currency for one of `base`. */
export type ExchangeDay = { date: string; base: string; rates: Record<string, number>; fetchedAt: string };
export type PublishedPrices = { prices: PublishedPrice[]; days: ExchangeDay[] };
export type PriceFileAnswer = { ok: true; file: PublishedPrices } | { ok: false; why: string };
export type ReadPriceFileOptions = { url?: string; fetch?: typeof fetch; timeoutMs?: number };

/** What makes the file unusable. Its text names the place in the file and never quotes the file, which is public data. */
class Unreadable extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);
const isLimit = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isInteger(value) && value > 0);
const isAmount = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);
const isRate = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const isCurrency = (value: unknown): value is string => typeof value === "string" && /^[A-Z]{3}$/.test(value);

const KINDS: Record<PriceRow["kind"], true> = { input: true, output: true, cache_read: true, cache_write: true };
const isKind = (value: unknown): value is PriceRow["kind"] => typeof value === "string" && Object.hasOwn(KINDS, value);

/** The round trip refuses a day no calendar has, such as February 30, which Date.parse may roll over. */
function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}
const isTime = (value: unknown): value is string => typeof value === "string" && /^[\d-]{10}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && isDate(value.slice(0, 10)) && !Number.isNaN(Date.parse(value));

function field<T>(entry: Record<string, unknown>, name: string, is: (value: unknown) => value is T, at: string): T {
  const value = entry[name];
  if (!is(value)) throw new Unreadable(`${at} has no valid ${name}`);
  return value;
}

function priceOf(entry: unknown, index: number): PublishedPrice {
  const at = `prices[${index}]`;
  if (!isObject(entry)) throw new Unreadable(`${at} is not an object`);
  return {
    vendor: field(entry, "vendor", isText, at),
    model: field(entry, "model", isText, at),
    kind: field(entry, "kind", isKind, at),
    cacheTtl: field(entry, "cache_ttl", isTextOrNull, at),
    tier: field(entry, "tier", isText, at),
    promptOver: field(entry, "prompt_over", isLimit, at),
    promptUpTo: field(entry, "prompt_up_to", isLimit, at),
    region: field(entry, "region", isTextOrNull, at),
    amount: field(entry, "amount", isAmount, at),
    currency: field(entry, "currency", isCurrency, at),
    validFrom: field(entry, "valid_from", isTime, at),
    validFromBasis: field(entry, "valid_from_basis", isText, at),
    fetchedAt: field(entry, "fetched_at", isTime, at),
    source: field(entry, "source", isText, at),
  };
}

const isRates = (value: unknown): value is Record<string, number> => isObject(value) && Object.entries(value).every(([currency, rate]) => isCurrency(currency) && isRate(rate));

function dayOf(entry: unknown, index: number): ExchangeDay {
  const at = `exchange_rates.days[${index}]`;
  if (!isObject(entry)) throw new Unreadable(`${at} is not an object`);
  return { date: field(entry, "date", isDate, at), base: field(entry, "base", isCurrency, at), rates: field(entry, "rates", isRates, at), fetchedAt: field(entry, "fetched_at", isTime, at) };
}

function parsePriceFile(text: string): PublishedPrices {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Unreadable("it is not JSON");
  }
  if (!isObject(file) || file.schema_version !== 1) throw new Unreadable("its schema_version is not 1, the one this tmb reads");
  if (!Array.isArray(file.prices)) throw new Unreadable("prices is not a list");
  if (!isObject(file.exchange_rates) || !Array.isArray(file.exchange_rates.days)) throw new Unreadable("exchange_rates.days is not a list");
  return { prices: file.prices.map(priceOf), days: file.exchange_rates.days.map(dayOf) };
}

/** The body's text, given up as soon as it passes the cap: a stated length may be absent or wrong. */
async function textOf(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Unreadable(`it is over ${MAX_MB} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Reads the published price file with one GET, whole or not at all. Never throws: `why` is one line that says what stopped it. */
export async function readPriceFile(options: ReadPriceFileOptions = {}): Promise<PriceFileAnswer> {
  const { url = PRICE_FILE_URL, fetch: get = fetch, timeoutMs = TIMEOUT_MS } = options;
  try {
    const response = await get(url, { headers: { "user-agent": "tmb" }, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Unreadable(`the answer was ${response.status}`);
    }
    return { ok: true, file: parsePriceFile(await textOf(response)) };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const cause = timedOut ? `no whole answer within ${timeoutMs / 1000} s` : error instanceof Error ? error.message : String(error);
    return { ok: false, why: `could not read the price file at ${url}: ${cause.replace(/\s+/g, " ")}` };
  }
}
