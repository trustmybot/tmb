// The vendors of the price list, one line each: add a vendor here and to the workflow's `accept` options
// (docs/contributing/PRICE_LIST.md, "Add a vendor"). Kept in order of name, so two branches rarely add at one place.
import { DEPRECATIONS_URL, PRICING_URL as ANTHROPIC_URL, parseAnthropic } from "./anthropic.ts";
import { PRICING_URL as DEEPSEEK_URL, parseDeepSeek } from "./deepseek.ts";
import { PRICING_URL as GOOGLE_URL, parseGoogle } from "./google.ts";
import { PRICING_URL as MINIMAX_URL, parseMiniMax } from "./minimax.ts";
import { PRICING_URL as OPENAI_URL, parseOpenAI } from "./openai.ts";
import { MODELS_URL as OPENROUTER_URL, parseOpenRouter } from "./openrouter.ts";
import type { ParsedVendor } from "./types.ts";
import { PRICING_URL as XAI_URL, parseXai } from "./xai.ts";
import { CHAT_URL as ZAI_CHAT_URL, PRICING_URL as ZAI_URL, parseZai } from "./zai.ts";

export type Fetch = (url: string) => Promise<string>;
export type VendorSource = {
  /** The page a row's source field names. */
  url: string;
  /** Reads the vendor's prices, from as many pages as it asks for. */
  read: (fetchText: Fetch) => Promise<ParsedVendor>;
  /** Whether --history-since reads the archived copies of its page. */
  archived: boolean;
};

/** A vendor whose pages are known before any is read: `parse` gets their texts in the order given, and rows name the first. */
function fromPages<const Urls extends readonly [string, ...string[]]>(urls: Urls, parse: (...texts: { [I in keyof Urls]: string }) => ParsedVendor, options: { archived?: boolean } = {}): VendorSource {
  return {
    url: urls[0],
    read: async (fetchText) => parse(...((await Promise.all(urls.map(fetchText))) as { [I in keyof Urls]: string })),
    archived: options.archived ?? false,
  };
}

export const VENDOR_SOURCES = {
  anthropic: fromPages([ANTHROPIC_URL, DEPRECATIONS_URL], parseAnthropic, { archived: true }),
  deepseek: fromPages([DEEPSEEK_URL], parseDeepSeek),
  google: fromPages([GOOGLE_URL], parseGoogle, { archived: true }),
  minimax: fromPages([MINIMAX_URL], parseMiniMax),
  openai: fromPages([OPENAI_URL], parseOpenAI, { archived: true }),
  openrouter: fromPages([OPENROUTER_URL], parseOpenRouter, { archived: true }),
  xai: fromPages([XAI_URL], parseXai),
  zai: fromPages([ZAI_URL, ZAI_CHAT_URL], parseZai),
} satisfies Record<string, VendorSource>;

export type Vendor = keyof typeof VENDOR_SOURCES;
export const VENDORS = Object.keys(VENDOR_SOURCES) as Vendor[];
