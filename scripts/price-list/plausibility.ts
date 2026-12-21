// What a read may change before it needs a person's yes (--accept): a page that lost its models or repriced
// them wholesale is more likely a page we misread than a market that moved.
import { fileAmountAt, pageAmountAt, rowsByKey } from "./merge.ts";
import { keyId, type Day, type ParsedVendor, type Row, type Vendor } from "./types.ts";

export const MAX_GONE = 0.2;
export const MAX_CHANGED = 0.5;
export const MAX_FACTOR = 10;

/** A reason to refuse, or null. Nothing to compare on a first read: a vendor without rows is let through. */
export function vendorImplausible(prices: readonly Row[], vendor: Vendor, parsed: ParsedVendor, now: string): string | null {
  const existing = rowsByKey(prices, vendor, "USD");
  if (existing.size === 0) return null;
  const listed = new Map(parsed.listed.map((l) => [keyId(l.key), l]));
  for (const u of parsed.unread ?? []) {
    const priced = [...existing.values()].some((rows) => rows[0]!.model === u.model && rows[0]!.tier === u.tier && fileAmountAt(rows, now) != null);
    if (priced) return `${u.model} (${u.tier}) is on the page but its price could not be read; it has a price in the file`;
  }
  let before = 0;
  let gone = 0;
  let changed = 0;
  const wild: string[] = [];
  for (const [id, rows] of existing) {
    const was = fileAmountAt(rows, now);
    if (was === null || was === undefined) continue;
    before++;
    const page = listed.get(id);
    const is = page ? pageAmountAt(page.steps, now) : undefined;
    if (is === undefined) gone++;
    else if (is !== was) {
      changed++;
      if (was === 0 || is === 0 || is / was > MAX_FACTOR || was / is > MAX_FACTOR) wild.push(`${rows[0]!.model} ${rows[0]!.kind} ${was} -> ${is}`);
    }
  }
  if (before === 0) return null;
  if (gone / before > MAX_GONE) return `${gone} of ${before} listed prices are gone from the page (more than ${MAX_GONE * 100}%)`;
  if (changed / before > MAX_CHANGED) return `${changed} of ${before} listed prices change (more than ${MAX_CHANGED * 100}%)`;
  if (wild.length > 0) return `${wild.length} prices change by more than ${MAX_FACTOR}x or to or from 0, e.g. ${wild[0]}`;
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
