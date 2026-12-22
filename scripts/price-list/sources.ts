// Where each source is read from, and what reading it gives.
import { DEPRECATIONS_URL, PRICING_URL as ANTHROPIC_URL, parseAnthropic } from "./anthropic.ts";
import { ECB_URL, parseEcb } from "./ecb.ts";
import { PRICING_URL as GOOGLE_URL, parseGoogle } from "./google.ts";
import { MODELS_URL, parseOpenRouter } from "./openrouter.ts";
import { PRICING_URL as OPENAI_URL, parseOpenAI } from "./openai.ts";
import type { ParsedVendor, Vendor } from "./types.ts";

export type Fetch = (url: string) => Promise<string>;
export type SourceName = Vendor | "ecb";
export const SOURCE_NAMES: readonly SourceName[] = ["anthropic", "openai", "google", "openrouter", "ecb"];

/** The page a row's source field names. */
export const SOURCE_URL: Record<SourceName, string> = {
  anthropic: ANTHROPIC_URL,
  openai: OPENAI_URL,
  google: GOOGLE_URL,
  openrouter: MODELS_URL,
  ecb: ECB_URL,
};

export async function readVendor(name: Vendor, fetchText: Fetch): Promise<ParsedVendor> {
  switch (name) {
    case "anthropic": {
      const [pricing, deprecations] = await Promise.all([fetchText(ANTHROPIC_URL), fetchText(DEPRECATIONS_URL)]);
      return parseAnthropic(pricing, deprecations);
    }
    case "openai":
      return parseOpenAI(await fetchText(OPENAI_URL));
    case "google":
      return parseGoogle(await fetchText(GOOGLE_URL));
    case "openrouter":
      return parseOpenRouter(await fetchText(MODELS_URL));
  }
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
