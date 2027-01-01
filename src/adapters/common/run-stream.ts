// What every host's run-stream reader shares: the events of the machine-readable output of a run tmb started
// itself (trustmybot/tmb#802).
import type { ModelUsage } from "../../engine/index.ts";
import { isObject, type JsonObject } from "./json-file.ts";
import type { ToolCall } from "./tool-counts.ts";
import { usageParts } from "./usage-parts.ts";

/** The JSON object a line of the stream holds; null for any other line. */
export function streamEventOf(line: string): JsonObject | null {
  try {
    const event: unknown = JSON.parse(line);
    return isObject(event) ? event : null;
  } catch {
    return null;
  }
}

/** The calls of a stream in the order they began, each once by its id. */
export class StreamCalls {
  private readonly calls = new Map<unknown, ToolCall>();

  has(id: unknown): boolean {
    return this.calls.has(id);
  }

  begin(id: unknown, name: string): void {
    this.calls.set(id, { ...this.calls.get(id), name });
  }

  answer(id: unknown, result: unknown): void {
    const call = this.calls.get(id);
    if (call !== undefined) this.calls.set(id, { ...call, result });
  }

  all(): ToolCall[] {
    return [...this.calls.values()];
  }

  within(ids: ReadonlySet<unknown>): ToolCall[] {
    return [...this.calls].flatMap(([id, call]) => (ids.has(id) ? [call] : []));
  }
}

export const streamText = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
export const streamNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
export const streamCount = (value: unknown): number => Math.max(0, streamNumber(value) ?? 0);

/** One model's totals over a whole run, as a stream gives them: no size of any one prompt. */
export type RunTotals<Model extends string | null> = Omit<ModelUsage, "model" | "parts" | "firstUsedAt" | "lastUsedAt"> & {
  model: Model;
  tier?: string | null;
  region?: string | null;
  cacheWrites?: Record<string, number>;
};

/** A run's totals as one usage, split for pricing when the whole run was on one UTC day, as the split is by day. */
export function usageOfTotals<Model extends string | null>({ model, tier = null, region = null, cacheWrites, ...tokens }: RunTotals<Model>, first: string, last: string): Omit<ModelUsage, "model"> & { model: Model } {
  const oneDay = first.slice(0, 10) === last.slice(0, 10);
  const parts = oneDay ? usageParts([{ firstUsedAt: first, tier, region, promptOver: null, promptUpTo: null, ...tokens, ...(cacheWrites === undefined ? {} : { cacheWrites }) }]) : undefined;
  return { model, ...tokens, firstUsedAt: first, lastUsedAt: last, ...(parts === undefined ? {} : { parts }) };
}
