// One model's requests, as an adapter reads them from its host's log, summed into the parts of its
// usage: the tokens split by what a price depends on.
import type { UsagePart } from "../../engine/index.ts";

/** One request's tokens under the conditions it ran in; a null time when the log gives none. */
export type RequestUsage = Omit<UsagePart, "firstUsedAt"> & { firstUsedAt: string | null };

/** The range between two neighbouring limits that holds a request's whole prompt; both ends null when its size is not known. */
export function promptRange(promptTokens: number | null, limits: readonly number[]): Pick<UsagePart, "promptOver" | "promptUpTo"> {
  if (promptTokens === null) return { promptOver: null, promptUpTo: null };
  return { promptOver: limits.findLast((limit) => promptTokens > limit) ?? null, promptUpTo: limits.find((limit) => promptTokens <= limit) ?? null };
}

const orderOf = (part: UsagePart): string => JSON.stringify([part.firstUsedAt, part.tier, part.region, part.promptOver, part.promptUpTo]);

/**
 * One part per UTC day, tier, region and prompt range, by time and then the other keys. Undefined when
 * a request with tokens has no time, since the parts would then not add up to the model's totals.
 */
export function usageParts(requests: readonly RequestUsage[]): UsagePart[] | undefined {
  const parts = new Map<string, UsagePart>();
  for (const { firstUsedAt, cacheWrites, ...request } of requests) {
    if (request.inputTokens + request.outputTokens + request.cacheReadTokens + request.cacheWriteTokens === 0) continue;
    if (firstUsedAt === null) return undefined;
    const key = JSON.stringify([firstUsedAt.slice(0, 10), request.tier, request.region, request.promptOver, request.promptUpTo]);
    let part = parts.get(key);
    if (part === undefined) {
      parts.set(key, (part = { firstUsedAt, ...request }));
    } else {
      if (firstUsedAt < part.firstUsedAt) part.firstUsedAt = firstUsedAt;
      part.inputTokens += request.inputTokens;
      part.outputTokens += request.outputTokens;
      part.cacheReadTokens += request.cacheReadTokens;
      part.cacheWriteTokens += request.cacheWriteTokens;
    }
    for (const [lifetime, tokens] of Object.entries(cacheWrites ?? {})) {
      if (tokens > 0) part.cacheWrites = { ...part.cacheWrites, [lifetime]: (part.cacheWrites?.[lifetime] ?? 0) + tokens };
    }
  }
  if (parts.size === 0) return undefined;
  return [...parts.values()].sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1));
}
