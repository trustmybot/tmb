
/** The model name a host writes on an entry no model answered, such as an API error it shows. */
export const SYNTHETIC_MODEL = "<synthetic>";
// The tokens a run or session used, per model, and how a stored cost is read back as them.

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
/** The flat cost the plugin migration wrote, by the ModelUsage count each key holds. */
const FLAT_COUNTS = { tokens_in: "inputTokens", tokens_out: "outputTokens", cache_read_tokens: "cacheReadTokens", cache_creation_tokens: "cacheWriteTokens" } as const;

/** Whether the model used any token: one that used none has nothing to split or to price. */
export const hasTokens = (usage: ModelUsage): boolean => USAGE_COUNTS.some((key) => usage[key] !== 0);
/** Whether some of a cost's tokens are not split into parts. */
export const lacksSplit = (cost: readonly ModelUsage[]): boolean => cost.some((usage) => hasTokens(usage) && usage.parts === undefined);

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
  const parts = lacksSplit([a, b]) ? [] : mergedParts([...(a.parts ?? []), ...(b.parts ?? [])]);
  return {
    model: a.model,
    ...addedCounts(a, b),
    ...(firstUsedAt === undefined ? {} : { firstUsedAt }),
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    ...(parts.length === 0 ? {} : { parts }),
  };
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function usageTimes(value: Record<string, unknown>): { firstUsedAt?: string; lastUsedAt?: string } {
  return {
    ...(typeof value.firstUsedAt === "string" ? { firstUsedAt: value.firstUsedAt } : {}),
    ...(typeof value.lastUsedAt === "string" ? { lastUsedAt: value.lastUsedAt } : {}),
  };
}

const isTokens = (value: unknown): value is number => isCount(value) && value >= 0;
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isLimit = (value: unknown): value is number | null => value === null || isTokens(value);

function cacheWritesOf(value: unknown, written: number): Record<string, number> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const lifetimes = Object.entries(value);
  if (!lifetimes.every(([, tokens]) => isTokens(tokens)) || lifetimes.reduce((sum, [, tokens]) => sum + tokens, 0) > written) return null;
  return Object.fromEntries(lifetimes);
}

function usagePartOf(value: unknown): UsagePart | null {
  if (typeof value !== "object" || value === null) return null;
  const { firstUsedAt, tier, region, promptOver, promptUpTo, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cacheWrites } = value as Record<string, unknown>;
  if (typeof firstUsedAt !== "string" || !Number.isFinite(Date.parse(firstUsedAt)) || !isTextOrNull(tier) || !isTextOrNull(region) || !isLimit(promptOver) || !isLimit(promptUpTo)) return null;
  if (!isTokens(inputTokens) || !isTokens(outputTokens) || !isTokens(cacheReadTokens) || !isTokens(cacheWriteTokens)) return null;
  const part: UsagePart = { firstUsedAt, tier, region, promptOver, promptUpTo, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
  if (cacheWrites === undefined) return part;
  const lifetimes = cacheWritesOf(cacheWrites, cacheWriteTokens);
  return lifetimes === null ? null : { ...part, cacheWrites: lifetimes };
}

/** A stored model's parts, or none when one is malformed or they do not add up to its totals: the usage is then not split. */
function usagePartsOf(entry: Record<string, unknown>): { parts?: UsagePart[] } {
  if (!Array.isArray(entry.parts) || entry.parts.length === 0) return {};
  const parts = entry.parts.map(usagePartOf).filter((part) => part !== null);
  const addUp = USAGE_COUNTS.every((key) => parts.reduce((sum, part) => sum + part[key], 0) === entry[key]);
  return parts.length === entry.parts.length && addUp ? { parts } : {};
}

/**
 * A stored run or session cost, as its JSON text or parsed, read as tokens per model: the v25 shape,
 * one ModelUsage per model, or the flat shape the plugin migration wrote, `{tokens_in, tokens_out,
 * cache_read_tokens, cache_creation_tokens, model?, parts?}`, as one model's usage with a missing count as 0.
 * Null for null, for a flat cost with no token count, and for any other shape.
 */
export function runCostOf(value: unknown): ModelUsage[] | null {
  let cost = value;
  if (typeof cost === "string") {
    try {
      cost = JSON.parse(cost);
    } catch {
      return null;
    }
  }
  if (Array.isArray(cost)) {
    const valid = cost.every((entry) => typeof entry === "object" && entry !== null && typeof entry.model === "string" && USAGE_COUNTS.every((key) => isCount(entry[key])));
    return valid ? cost.map((entry) => ({ model: entry.model, inputTokens: entry.inputTokens, outputTokens: entry.outputTokens, cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheWriteTokens, ...usageTimes(entry), ...usagePartsOf(entry) })) : null;
  }
  if (typeof cost !== "object" || cost === null) return null;
  const flat = cost as Record<string, unknown>;
  if (!Object.keys(FLAT_COUNTS).some((key) => isCount(flat[key]))) return null;
  const usage: ModelUsage = { model: typeof flat.model === "string" && flat.model.trim() !== "" ? flat.model : UNKNOWN_MODEL, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const [key, count] of Object.entries(FLAT_COUNTS)) {
    const held = flat[key];
    if (isCount(held)) usage[count] = held;
  }
  return [{ ...usage, ...usagePartsOf({ ...usage, parts: flat.parts }) }];
}

/**
 * A stored cost's text with the parts of `split` on each model that has none, every other field as it
 * was, the flat shape's own included. Null when some tokens are still not split: `split` leaves a model
 * out, or its parts do not add up to the stored totals.
 */
export function withParts(stored: string, split: readonly ModelUsage[]): ModelUsage[] | Record<string, unknown> | null {
  const models = runCostOf(stored);
  if (models === null) return null;
  const partsOf = ({ model, parts }: ModelUsage): { parts?: UsagePart[] } => {
    const found = parts === undefined ? split.find((usage) => usage.model === model)?.parts : undefined;
    return found === undefined ? {} : { parts: found };
  };
  const held = JSON.parse(stored) as ModelUsage[] | Record<string, unknown>;
  const completed = Array.isArray(held) ? held.map((entry, i) => ({ ...entry, ...partsOf(models[i]!) })) : { ...held, ...partsOf(models[0]!) };
  return lacksSplit(runCostOf(completed) ?? models) ? null : completed;
}
