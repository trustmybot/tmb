// Usage as an older tmb stored it: totals with no parts.
import type { ModelUsage } from "../../src/engine/index.ts";

/** One model's totals, not split. */
export const totals = (model: string, inputTokens: number, outputTokens = 0): ModelUsage => ({ model, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
