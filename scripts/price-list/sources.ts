// Where each source is read from, and what reading it gives: the vendors of vendors.ts, and the ECB.
import { ECB_URL, parseEcb } from "./ecb.ts";
import type { ParsedVendor } from "./types.ts";
import { VENDORS, VENDOR_SOURCES, type Fetch, type Vendor } from "./vendors.ts";

export type { Fetch };
export type SourceName = Vendor | "ecb";
export const SOURCE_NAMES: readonly SourceName[] = [...VENDORS, "ecb"];

/** The page a row's source field names. */
export const sourceUrl = (name: SourceName): string => (name === "ecb" ? ECB_URL : VENDOR_SOURCES[name].url);

export async function readVendor(name: Vendor, fetchText: Fetch): Promise<ParsedVendor> {
  return VENDOR_SOURCES[name].read(fetchText);
}

export async function readEcb(fetchText: Fetch): Promise<ReturnType<typeof parseEcb>> {
  return parseEcb(await fetchText(ECB_URL));
}

/** Fetches a page as text; a status other than 2xx throws. */
export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000), headers: { "user-agent": "tmb-price-list" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}
