// One model's requests summed into the parts of its usage: the tokens split by what a price depends on. The adapters sum what they read
// from a host's log by this rule, and model-requests.ts what the record holds, so both give the same usage for the same requests.
import type { ModelUsage, UsagePart } from "./usage.ts";

/** One request's tokens under the conditions it ran in; a null time when the log gives none. */
export type RequestUsage = Omit<UsagePart, "firstUsedAt"> & { firstUsedAt: string | null };

/** One request a model answered: its id in its log, its tokens, and the time of its last line; null when the log gives none. */
export type ModelRequest = { id: string; model: string; request: RequestUsage; last: string | null };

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
  if (parts.size < 2) return parts.size === 0 ? undefined : [...parts.values()];
  return [...parts.values()].sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1));
}

/** The tokens per model of these requests; null when there are none. One that is `isUnsplit` is a total nobody could split, so its model's usage has no parts. */
export function usageOf(answered: readonly (Omit<ModelRequest, "id"> & { isUnsplit?: boolean })[]): ModelUsage[] | null {
  if (answered.length === 0) return null;
  const perModel = new Map<string, ModelUsage>();
  const requests = new Map<string, RequestUsage[]>();
  const unsplit = new Set<string>();
  for (const { model, request, last, isUnsplit } of answered) {
    if (isUnsplit === true && request.inputTokens + request.outputTokens + request.cacheReadTokens + request.cacheWriteTokens > 0) unsplit.add(model);
    const first = request.firstUsedAt;
    const sum = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    sum.inputTokens += request.inputTokens;
    sum.outputTokens += request.outputTokens;
    sum.cacheReadTokens += request.cacheReadTokens;
    sum.cacheWriteTokens += request.cacheWriteTokens;
    if (first !== null && (sum.firstUsedAt === undefined || first < sum.firstUsedAt)) sum.firstUsedAt = first;
    if (last !== null && (sum.lastUsedAt === undefined || last > sum.lastUsedAt)) sum.lastUsedAt = last;
    perModel.set(model, sum);
    const held = requests.get(model);
    if (held === undefined) requests.set(model, [request]);
    else held.push(request);
  }
  for (const [model, sum] of perModel) {
    const parts = unsplit.has(model) ? undefined : usageParts(requests.get(model) ?? []);
    if (parts !== undefined) sum.parts = parts;
  }
  return [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model));
}
