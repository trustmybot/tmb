
/** The model name a host writes on an entry no model answered, such as an API error it shows. */
export const SYNTHETIC_MODEL = "<synthetic>";
// The tokens a run or session used, per model.

/**
 * The tokens of one model used on one UTC day under one set of conditions a price depends on. `tier`
 * and `region` use the price file's words (docs/contributing/PRICE_LIST.md): a null tier is one the host
 * did not say, a null region the vendor's default. The whole prompt of each request was over
 * `promptOver` and up to `promptUpTo` tokens: null is no bound, and both null is not known.
 * `cacheWrites` holds the written tokens by lifetime, `5m` or `1h`; any it leaves out are of an unknown one.
 */
export type UsagePart = {
  /** The earliest use in the part; its UTC day is the part's. */
  firstUsedAt: string;
  tier: string | null;
  region: string | null;
  promptOver: number | null;
  promptUpTo: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrites?: Record<string, number>;
};
/** Tokens one model used in a run, as the host reported them (trustmybot/tmb#133); what they cost is a run's or session's Amount. Its parts add up to its four totals; none means the usage is not split. */
export type ModelUsage = { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; firstUsedAt?: string; lastUsedAt?: string; parts?: UsagePart[] };

/** One tool's use in a run: how many calls, and the characters its results held in all (trustmybot/tmb#256). */
export type ToolUse = { calls: number; resultChars: number };

/** The model that did most of a cost's work: the one with the most output tokens, the first by name on a tie; null when the cost names none. */
export function mainModelOf(cost: readonly ModelUsage[]): string | null {
  let main: ModelUsage | null = null;
  for (const usage of cost) {
    if (main === null || usage.outputTokens > main.outputTokens || (usage.outputTokens === main.outputTokens && usage.model < main.model)) main = usage;
  }
  return main?.model ?? null;
}

/** The model of a cost that names none. */
export const UNKNOWN_MODEL = "unknown";

const USAGE_COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
/** Whether the model used any token: one that used none has nothing to split or to price. */
export const hasTokens = (usage: ModelUsage): boolean => USAGE_COUNTS.some((key) => usage[key] !== 0);
type TokenCounts = Pick<ModelUsage, (typeof USAGE_COUNTS)[number]>;

const addedCounts = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

function addedPart(a: UsagePart, b: UsagePart): UsagePart {
  const cacheWrites = { ...a.cacheWrites };
  for (const [lifetime, tokens] of Object.entries(b.cacheWrites ?? {})) cacheWrites[lifetime] = (cacheWrites[lifetime] ?? 0) + tokens;
  return {
    ...a,
    ...addedCounts(a, b),
    firstUsedAt: a.firstUsedAt < b.firstUsedAt ? a.firstUsedAt : b.firstUsedAt,
    ...(Object.keys(cacheWrites).length === 0 ? {} : { cacheWrites }),
  };
}

/** One part per UTC day and set of conditions, by time. */
function mergedParts(parts: readonly UsagePart[]): UsagePart[] {
  const merged = new Map<string, UsagePart>();
  for (const part of parts) {
    const key = JSON.stringify([part.firstUsedAt.slice(0, 10), part.tier, part.region, part.promptOver, part.promptUpTo]);
    const held = merged.get(key);
    merged.set(key, held === undefined ? part : addedPart(held, part));
  }
  return [...merged.values()].sort((a, b) => a.firstUsedAt.localeCompare(b.firstUsedAt));
}

/** Two usages as one of the first's model, from the first use to the last; split into parts only when all their tokens are. */
export function addedUsage(a: ModelUsage, b: ModelUsage): ModelUsage {
  const firstUsedAt = [a.firstUsedAt, b.firstUsedAt].filter((time) => time !== undefined).sort()[0];
  const lastUsedAt = [a.lastUsedAt, b.lastUsedAt].filter((time) => time !== undefined).sort().at(-1);
  const isSplit = [a, b].every((usage) => !hasTokens(usage) || usage.parts !== undefined);
  const parts = isSplit ? mergedParts([...(a.parts ?? []), ...(b.parts ?? [])]) : [];
  return {
    model: a.model,
    ...addedCounts(a, b),
    ...(firstUsedAt === undefined ? {} : { firstUsedAt }),
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    ...(parts.length === 0 ? {} : { parts }),
  };
}
