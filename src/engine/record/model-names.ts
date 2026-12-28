// A model's vendor and family, read from how its name begins: the one table of model names, read by
// the dashboard and by the planner's attribution line.

/** The vendor or family of a model whose name tells none, a group of its own. */
export const UNKNOWN_GROUP = "unknown";
/** How model names begin, a whole part of the name up to a hyphen, by vendor and family; the first that fits names both. The bare ones are the hosts' own short names. */
export const MODEL_PREFIXES: ReadonlyArray<{ prefixes: readonly string[]; vendor: string; family: string }> = [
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

/** A reseller's prefix on a model's name: a path such as `anthropic/`, or Bedrock's `us.anthropic.`. */
const RESELLER_PREFIX = /^(?:.*\/|(?:[a-z-]{1,12}\.)?anthropic\.)/i;

/** A variant's suffix on a model's name, such as the `[1m]` of `opus[1m]`. */
const BRACKETED_SUFFIX = /\[[^\]]*\]$/;

/** A model's name without a reseller's prefix or a variant's bracketed suffix. */
export const bareModelName = (model: string): string => model.replace(RESELLER_PREFIX, "").replace(BRACKETED_SUFFIX, "");

const VERSION_DOT = /(?<=\d)\.(?=\d)/g;
/** A model's name as every spelling of it shares it: bare, in lower case, `5.6` as `5-6`. */
const comparableName = (model: string): string => bareModelName(model).toLowerCase().replace(VERSION_DOT, "-");

/** Whether the model that ran is clearly not the one requested: of another known family, or not of the version requested. */
export function isClearlyAnotherModel(ran: string, requested: string): boolean {
  const [ranName, requestedName] = [comparableName(ran), comparableName(requested)];
  const [ranFamily, requestedFamily] = [vendorAndFamilyOf(ranName).family, vendorAndFamilyOf(requestedName).family];
  if (ranFamily !== UNKNOWN_GROUP && requestedFamily !== UNKNOWN_GROUP && ranFamily !== requestedFamily) return true;
  return /\d/.test(requestedName) && !ranName.startsWith(requestedName);
}

/** The vendor that made a model, whoever served it; `UNKNOWN_GROUP` when its name tells none. */
export const makerOf = (model: string | null): string => vendorAndFamilyOf(model === null ? null : bareModelName(model)).vendor;
