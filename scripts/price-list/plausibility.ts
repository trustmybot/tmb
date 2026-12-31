// What a read may change before it needs a person's yes (--accept): a page that lost its models or repriced
// them wholesale is more likely a page we misread than a market that moved. OpenRouter lists its cheapest provider's
// price, so a few of its prices jump whenever another provider becomes the cheapest: those are held back by model, and
// the rest of its page is written.
import { fileAmountAt, lastAmountAt, pageAmountAt, rowsByKey } from "./merge.ts";
import { keyId, type Day, type Key, type Listed, type ParsedVendor, type Row, type Vendor } from "./types.ts";

export const MAX_GONE = 0.2;
export const MAX_CHANGED = 0.5;
export const MAX_FACTOR = 10;
/** The largest share of OpenRouter's prices in force that may jump past MAX_FACTOR with only their models held back. */
export const MAX_HELD = 0.01;

/** A price that moves past MAX_FACTOR, or to or from 0; `from` is the date of an announced one. */
export type Jump = { key: Key; was: number; is: number; from?: string };

const isWild = (was: number, is: number): boolean => was === 0 || is === 0 || is / was > MAX_FACTOR || was / is > MAX_FACTOR;

/** A reason to refuse the page, the jumps whose models to hold back, or null when all of it can be written. Nothing to compare on a first read: a vendor without rows is let through. */
export function vendorImplausible(prices: readonly Row[], vendor: Vendor, parsed: ParsedVendor, now: string): string | Jump[] | null {
  const existing = rowsByKey(prices, vendor, "USD");
  if (existing.size === 0) return null;
  const listed = new Map(parsed.listed.map((l) => [keyId(l.key), l]));
  const lost = firstLostPrice(existing, listed, parsed.present, now);
  if (lost) return `${lost} is on the page but this read gives it no price; it has a price in the file`;
  let before = 0;
  let gone = 0;
  let changed = 0;
  const wild: Jump[] = [];
  for (const [id, rows] of existing) {
    const was = fileAmountAt(rows, now);
    const page = listed.get(id);
    const is = page ? pageAmountAt(page.steps, now) : undefined;
    if (was === null || was === undefined) {
      // A price that ended and returns: compared like one that stayed, but in neither share, whose base is the prices in force.
      const last = lastAmountAt(rows, now);
      if (last !== undefined && is !== undefined && is !== last && isWild(last, is)) wild.push({ key: rows[0]!, was: last, is });
      continue;
    }
    before++;
    if (is === undefined) gone++;
    else if (is !== was) {
      changed++;
      if (isWild(was, is)) wild.push({ key: rows[0]!, was, is });
    }
  }
  for (const l of listed.values()) {
    const rows = existing.get(keyId(l.key)) ?? [];
    const dated = l.steps.filter((s) => s.from !== null && `${s.from}T00:00:00.000Z` > now);
    for (const step of dated) {
      const start = `${step.from}T00:00:00.000Z`;
      if (fileAmountAt(rows, start) === step.amount) continue; // the file already gives it: this read changes nothing there
      // the amount in force just before this step, or the last known one when the page lists none until then
      const just = pageAmountAt(l.steps.filter((s) => s !== step), start) ?? lastAmountAt(rows, now);
      if (just !== undefined && just !== step.amount && isWild(just, step.amount)) wild.push({ key: l.key, was: just, is: step.amount, from: step.from! });
    }
  }
  if (before === 0 && wild.length === 0) return null;
  if (before > 0 && gone / before > MAX_GONE) return `${gone} of ${before} listed prices are gone from the page (more than ${MAX_GONE * 100}%)`;
  if (before > 0 && changed / before > MAX_CHANGED) return `${changed} of ${before} listed prices change (more than ${MAX_CHANGED * 100}%)`;
  if (wild.length === 0) return null;
  // With no price in force there is no share to stay within, so any jump refuses the page.
  if (vendor === "openrouter" && before > 0 && wild.length / before <= MAX_HELD) return wild;
  const { key, was, is, from } = wild[0]!;
  return `${wild.length} prices change by more than ${MAX_FACTOR}x or to or from 0, e.g. ${key.model} ${key.kind} ${was} -> ${is}${from ? ` from ${from}` : ""}`;
}

/** The first model + tier + kind + cache_ttl of a model with a section on the page that the file prices now or from a future date and this read gives no price. */
function firstLostPrice(existing: Map<string, Row[]>, listed: Map<string, Listed>, present: readonly string[] | undefined, now: string): string | null {
  if (!present) return null;
  const shown = new Set(present);
  const read = new Set([...listed.values()].map((l) => [l.key.model, l.key.tier, l.key.kind, l.key.cache_ttl].join("\u0000")));
  for (const rows of existing.values()) {
    const r = rows[0]!;
    if (!shown.has(r.model) || read.has([r.model, r.tier, r.kind, r.cache_ttl].join("\u0000"))) continue;
    const dates = [now, ...new Set(rows.filter((x) => x.valid_from > now).map((x) => x.valid_from))];
    if (dates.some((t) => fileAmountAt(rows, t) != null)) return `${r.model} ${r.kind}${r.cache_ttl ? ` ${r.cache_ttl}` : ""} (${r.tier})`;
  }
  return null;
}

/** A reason to refuse the feed's day against the file's last day, or null. */
export function ecbImplausible(last: Day | undefined, feed: { date: string; rates: Record<string, number> }): string | null {
  if (!last) return null;
  const was = Object.keys(last.rates);
  const gone = was.filter((c) => feed.rates[c] === undefined);
  if (gone.length / was.length > MAX_GONE) return `${gone.length} of ${was.length} currencies are gone from the feed (more than ${MAX_GONE * 100}%)`;
  const wild = was.filter((c) => feed.rates[c] !== undefined && (feed.rates[c]! / last.rates[c]! > MAX_FACTOR || last.rates[c]! / feed.rates[c]! > MAX_FACTOR));
  if (wild.length > 0) return `the rate of ${wild.join(", ")} changes by more than ${MAX_FACTOR}x`;
  return null;
}
