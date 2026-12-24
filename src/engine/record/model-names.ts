// A model's vendor and family, read from how its name begins: the one table of model names, read by
// the dashboard's Insights page and by the planner's attribution line.

/** The vendor or family of a model whose name tells none, a group of its own. */
export const UNKNOWN_GROUP = "unknown";
/** How model names begin, a whole part of the name up to a hyphen, by vendor and family; the first that fits names both. The bare ones are the hosts' own short names. */
const MODEL_PREFIXES: ReadonlyArray<{ prefixes: readonly string[]; vendor: string; family: string }> = [
  ...["Opus", "Sonnet", "Haiku", "Fable", "Mythos"].map((family) => ({ prefixes: [`claude-${family.toLowerCase()}`, family.toLowerCase()], vendor: "Anthropic", family: `Claude ${family}` })),
  { prefixes: ["claude"], vendor: "Anthropic", family: UNKNOWN_GROUP },
  { prefixes: ["gpt"], vendor: "OpenAI", family: "GPT" },
  { prefixes: ["o1", "o3", "o4"], vendor: "OpenAI", family: "OpenAI o-series" },
  { prefixes: ["gemini", "flash", "pro"], vendor: "Google", family: "Gemini" },
];

/** Every pair of vendor and family a model can be of. */
export const MODEL_GROUPS: ReadonlyArray<{ vendor: string; family: string }> = [...MODEL_PREFIXES, { vendor: UNKNOWN_GROUP, family: UNKNOWN_GROUP }];

/** A model's vendor and family, read from how its name begins, until the record holds a models table. */
export function vendorAndFamilyOf(model: string | null): { vendor: string; family: string } {
  const name = (model ?? "").toLowerCase();
  const known = MODEL_PREFIXES.find(({ prefixes }) => prefixes.some((prefix) => `${name}-`.startsWith(`${prefix}-`)));
  return { vendor: known?.vendor ?? UNKNOWN_GROUP, family: known?.family ?? UNKNOWN_GROUP };
}
