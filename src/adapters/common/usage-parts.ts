// A request as an adapter reads it from its host's log. How requests are summed into a model's usage is the engine's rule.
import type { UsagePart } from "../../engine/index.ts";

export { type ModelRequest, type RequestUsage, usageOf, usageParts } from "../../engine/index.ts";

/** The range between two neighbouring limits that holds a request's whole prompt; both ends null when its size is not known. */
export function promptRange(promptTokens: number | null, limits: readonly number[]): Pick<UsagePart, "promptOver" | "promptUpTo"> {
  if (promptTokens === null) return { promptOver: null, promptUpTo: null };
  return { promptOver: limits.findLast((limit) => promptTokens > limit) ?? null, promptUpTo: limits.find((limit) => promptTokens <= limit) ?? null };
}
