// The vendors of the price list, one line each: add a vendor here and to the workflow's `accept` options
// (docs/contributing/PRICE_LIST.md, "Add a vendor"). Kept in order of name, so two branches rarely add at one place.
import { CACHE_URL as ALIBABA_CACHE_URL } from "./alibaba-cache.ts";
import { PRICING_URL as ALIBABA_URL, parseAlibaba } from "./alibaba.ts";
import { DEPRECATIONS_URL, PRICING_URL as ANTHROPIC_URL, parseAnthropic } from "./anthropic.ts";
import { CATALOG_URL as CEREBRAS_URL, readCerebras } from "./cerebras.ts";
import { MODELS_URL as DEEPINFRA_URL, parseDeepInfra } from "./deepinfra.ts";
import { PRICING_URL as DEEPSEEK_URL, parseDeepSeek } from "./deepseek.ts";
import { MODES_URL as FIREWORKS_MODES_URL, PRICING_URL as FIREWORKS_URL, SPOT_URL as FIREWORKS_SPOT_URL, US_URL as FIREWORKS_US_URL, parseFireworks } from "./fireworks.ts";
import { PRICING_URL as GOOGLE_URL, parseGoogle } from "./google.ts";
import { CACHING_URL as GROQ_CACHING_URL, MODELS_URL as GROQ_URL, parseGroq } from "./groq.ts";
import { PRICING_URL as MINIMAX_URL, parseMiniMax } from "./minimax.ts";
import { MODELS_URL as MISTRAL_URL, readMistral } from "./mistral.ts";
import { PRICING_URL as MOONSHOT_URL, parseMoonshot } from "./moonshot.ts";
import { PRICING_URL as OPENAI_URL, parseOpenAI } from "./openai.ts";
import { MODELS_URL as OPENROUTER_URL, parseOpenRouter } from "./openrouter.ts";
import { MODELS_URL as TOGETHER_URL, parseTogether } from "./together.ts";
import type { ParsedVendor } from "./types.ts";
import { PRICING_URL as XAI_URL, parseXai } from "./xai.ts";
import { CHAT_URL as ZAI_CHAT_URL, LAYOUT_URL as ZAI_LAYOUT_URL, PRICING_URL as ZAI_URL, parseZai } from "./zai.ts";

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
  alibaba: fromPages([ALIBABA_URL, ALIBABA_CACHE_URL], parseAlibaba),
  anthropic: fromPages([ANTHROPIC_URL, DEPRECATIONS_URL], parseAnthropic, { archived: true }),
  cerebras: { url: CEREBRAS_URL, read: readCerebras, archived: false },
  deepinfra: fromPages([DEEPINFRA_URL], (text) => parseDeepInfra(text)),
  deepseek: fromPages([DEEPSEEK_URL], parseDeepSeek, { archived: true }),
  fireworks: fromPages([FIREWORKS_URL, FIREWORKS_MODES_URL, FIREWORKS_US_URL, FIREWORKS_SPOT_URL], parseFireworks, { archived: true }),
  google: fromPages([GOOGLE_URL], parseGoogle, { archived: true }),
  groq: fromPages([GROQ_URL, GROQ_CACHING_URL], parseGroq, { archived: true }),
  minimax: fromPages([MINIMAX_URL], parseMiniMax, { archived: true }),
  mistral: { url: MISTRAL_URL, read: readMistral, archived: false },
  moonshot: fromPages([MOONSHOT_URL], parseMoonshot, { archived: true }),
  openai: fromPages([OPENAI_URL], parseOpenAI, { archived: true }),
  openrouter: fromPages([OPENROUTER_URL], parseOpenRouter, { archived: true }),
  together: fromPages([TOGETHER_URL], parseTogether, { archived: true }),
  xai: fromPages([XAI_URL], parseXai, { archived: true }),
  zai: fromPages([ZAI_URL, ZAI_CHAT_URL, ZAI_LAYOUT_URL], parseZai, { archived: true }),
} satisfies Record<string, VendorSource>;

export type Vendor = keyof typeof VENDOR_SOURCES;
export const VENDORS = Object.keys(VENDOR_SOURCES) as Vendor[];
