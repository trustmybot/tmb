// What an agent's run ran on, as the pages show it: who made its model, who served it, how it was billed, and whether it is the model requested.
import { type Billing, isClearlyAnotherModel, LOCAL_PROVIDER, makerOf, vendorOf } from "../../engine/index.ts";

/** How a run or a planner's session was billed: a model on a local server is a kind of its own. */
export const BILLED_AS = ["subscription", "api", "local", "not_recorded"] as const;
export type BilledAs = (typeof BILLED_AS)[number];
/** `api` names the API, such as "OpenRouter API", and is null for every other kind. */
export type Billed = { billed_as: BilledAs; api: string | null };
/** What a billing is read from, on a run and on a session. */
export type BillingSource = { billing: Billing | null; provider: string | null };

/** `maker` is the vendor of the model, whoever served it: `unknown` when the model's name tells none, null when the record names no model. */
export type RanOn = { maker: string | null } & Billed;
type RunModels = { model: string | null; requested_model: string | null };
/** The columns of a run it is read from. */
export type RanOnRow = RunModels & BillingSource;
/** What a run ran on, and whether its model is clearly not the one requested. */
export type RunRanOn = RanOn & { ran_another_model: boolean };

export const NOT_RECORDED: RanOn = { maker: null, billed_as: "not_recorded", api: null };

/** A host's word for a server the user pointed it at, whose billing it still reports as the sign-in's. */
const CUSTOM_ENDPOINT = "customEndpoint";
const CUSTOM_ENDPOINT_NAME = "Custom endpoint";
/** The one vendor that sells no subscription, so its provider alone tells the API. */
const API_ONLY = "openrouter";
const VENDOR_NAME: Readonly<Record<string, string>> = {
  alibaba: "Alibaba",
  anthropic: "Anthropic",
  cerebras: "Cerebras",
  deepinfra: "DeepInfra",
  deepseek: "DeepSeek",
  fireworks: "Fireworks",
  google: "Google",
  groq: "Groq",
  minimax: "MiniMax",
  mistral: "Mistral",
  moonshot: "Moonshot",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  together: "Together",
  xai: "xAI",
  zai: "Z.ai",
};

const BILLED_NAME: Readonly<Record<BilledAs, string>> = { subscription: "Subscription", api: "API", local: "Local", not_recorded: "Not recorded" };

const apiNameOf = (vendor: string | null): string => {
  const name = vendor === null ? undefined : VENDOR_NAME[vendor];
  return name === undefined ? "API" : `${name} API`;
};

/** The one rule of how work was billed; the provider goes first, as a local or a custom server says nothing true of its billing. */
export function billedOf({ billing, provider }: BillingSource): Billed {
  if (provider === LOCAL_PROVIDER) return { billed_as: "local", api: null };
  if (provider === CUSTOM_ENDPOINT) return { billed_as: "api", api: CUSTOM_ENDPOINT_NAME };
  const vendor = vendorOf(provider);
  if (billing === "api" || vendor === API_ONLY) return { billed_as: "api", api: apiNameOf(vendor) };
  return { billed_as: billing === "subscription" ? "subscription" : "not_recorded", api: null };
}

/** How a run's amount says it was billed; null when not known. */
export type AmountBilling = "subscription" | "api" | "local" | "custom_endpoint" | null;

/** `billedOf` for an amount's words: `api` only when the record says so, as the figure is computed only then. */
export function amountBillingOf(source: BillingSource): AmountBilling {
  const { billed_as, api } = billedOf(source);
  if (billed_as === "not_recorded") return null;
  if (billed_as !== "api" || source.billing === "api") return billed_as;
  return api === CUSTOM_ENDPOINT_NAME ? "custom_endpoint" : null;
}

/** The vendor whose subscription each host signs in with. */
const SUBSCRIPTION_VENDOR: Readonly<Record<string, string>> = { "claude-code": "anthropic", codex: "openai", antigravity: "google" };

/** What the vendor is read from, on a run and on a session. */
export type VendorSource = BillingSource & { host: string | null };

/** The one rule of who served a run or a main session, whoever made its model: its provider, else the vendor of its host's subscription; null when the record tells neither. */
export function servedBy({ provider, billing, host }: VendorSource): string | null {
  if (provider === LOCAL_PROVIDER) return BILLED_NAME.local;
  if (provider === CUSTOM_ENDPOINT) return CUSTOM_ENDPOINT_NAME;
  if (provider) return VENDOR_NAME[vendorOf(provider)!] ?? provider;
  const vendor = billing === "subscription" && host !== null ? SUBSCRIPTION_VENDOR[host] : undefined;
  return vendor === undefined ? null : VENDOR_NAME[vendor]!;
}

/** The kind of a billing in words, for filters and breakdowns: every API is "API", whichever `api` names. */
export const billedName = ({ billed_as }: Pick<Billed, "billed_as">): string => BILLED_NAME[billed_as];

export function ranOn(run: RanOnRow): RanOn {
  const model = run.model || run.requested_model;
  return { maker: model ? makerOf(model) : null, ...billedOf(run) };
}

export const ranAnotherModel = ({ model, requested_model }: RunModels): boolean => Boolean(model && requested_model && isClearlyAnotherModel(model, requested_model));

export const runRanOn = (run: RanOnRow): RunRanOn => ({ ...ranOn(run), ran_another_model: ranAnotherModel(run) });
