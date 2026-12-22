// The ECB's daily euro foreign exchange reference rates (XML).
import type { Day } from "./types.ts";

export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

/** The feed's date and its rates, one per currency; a feed without a date or with an unreadable rate throws. */
export function parseEcb(xml: string): { date: string; rates: Record<string, number> } {
  const date = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']/.exec(xml)?.[1];
  if (!date) throw new Error("the feed has no dated <Cube time=...>");
  const rates: Record<string, number> = {};
  for (const m of xml.matchAll(/<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([^"']*)["']\s*\/?>/g)) {
    const rate = Number(m[2]);
    if (!/^\d+(\.\d+)?$/.test(m[2]!) || !(rate > 0)) throw new Error(`the rate of ${m[1]} is "${m[2]}", not a positive number`);
    rates[m[1]!] = rate;
  }
  if (Object.keys(rates).length === 0) throw new Error("the feed has no rates");
  return { date, rates };
}

/** The feed as a day of the file. */
export function dayOf(feed: { date: string; rates: Record<string, number> }, fetchedAt: string): Day {
  return { date: feed.date, base: "EUR", rates: feed.rates, fetched_at: fetchedAt };
}
