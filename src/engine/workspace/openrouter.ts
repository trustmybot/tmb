// What a role's start on OpenRouter takes, checked alike in `role_models` and in the options of `tmb role start`.
import { hostNameOf, modelRulesOf } from "./host-models.ts";

/** The company and the weights a start on OpenRouter is pinned to, each by OpenRouter's own word. */
export type OpenRouterPin = { readonly servedBy?: string; readonly quantization?: string };

const FULL_ID = /^[^\s/]+\/[^\s/]+$/u;
const SLUG = /^[\w.-]+(?:\/[\w.-]+)*$/u;

/** Why `model` is no model of OpenRouter's, or null when it has the form of one. */
export function openRouterModelRefusal(model: string): string | null {
  return FULL_ID.test(model) ? null : `OpenRouter takes a model by its own full ID, maker/model, such as z-ai/glm-5`;
}

/** Why a start on `host` cannot be pinned so, or null when it can or `pin` is empty. */
export function openRouterPinRefusal(host: string, { servedBy, quantization }: OpenRouterPin): string | null {
  const named = [servedBy, quantization].filter((word) => word !== undefined);
  if (named.length === 0) return null;
  const why = modelRulesOf(host).noOpenRouterPin;
  if (why !== undefined) return `a serving company or quantization cannot be chosen on ${hostNameOf(host)}: ${why}`;
  return named.every((word) => SLUG.test(word)) ? null : `a serving company or quantization is named by OpenRouter's own word, such as coreweave or fp8`;
}
