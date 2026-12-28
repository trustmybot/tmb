// What an agent's run ran on, as the pages show it: who made its model, and the API that billed it.
import { type Billing, makerOf, vendorOf } from "../../engine/index.ts";

/**
 * `maker` is the vendor of the model, whoever served it: `unknown` when the model's name tells none, null when the record names no model.
 * `api` names the API that billed the run, such as "OpenRouter API"; null for a subscription and for a billing not known.
 */
export type RanOn = { maker: string | null; api: string | null };
/** The columns of a run it is read from. */
export type RanOnRow = { model: string | null; requested_model: string | null; billing: Billing | null; provider: string | null };

export const NOT_RECORDED: RanOn = { maker: null, api: null };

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

function apiOf({ billing, provider }: Pick<RanOnRow, "billing" | "provider">): string | null {
  const vendor = vendorOf(provider);
  if (billing !== "api" && vendor !== API_ONLY) return null;
  const name = vendor === null ? undefined : VENDOR_NAME[vendor];
  return name === undefined ? "API" : `${name} API`;
}

export function ranOn(run: RanOnRow): RanOn {
  const model = run.model || run.requested_model;
  return { maker: model ? makerOf(model) : null, api: apiOf(run) };
}
