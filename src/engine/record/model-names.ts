// A model's vendor and family, read from how its name begins: the one table of model names, read by
// the dashboard and by the planner's attribution line.

/** The vendor or family of a model whose name tells none, a group of its own. */
export const UNKNOWN_GROUP = "unknown";
type ModelNames = { prefixes: readonly string[]; vendor: string; family: string; isOpen?: boolean };
const NAMES = [
  ...["Opus", "Sonnet", "Haiku", "Fable", "Mythos"].map((family) => ({ prefixes: [`claude-${family.toLowerCase()}`, family.toLowerCase()], vendor: "Anthropic" as const, family: `Claude ${family}` })),
  { prefixes: ["claude"], vendor: "Anthropic", family: UNKNOWN_GROUP },
  { prefixes: ["gpt"], vendor: "OpenAI", family: "GPT" },
  { prefixes: ["o1", "o3", "o4"], vendor: "OpenAI", family: "OpenAI o-series" },
  { prefixes: ["gemini", "flash", "pro"], vendor: "Google", family: "Gemini" },
  { prefixes: ["qwen", "qwq"], vendor: "Alibaba", family: "Qwen", isOpen: true },
  { prefixes: ["deepseek"], vendor: "DeepSeek", family: "DeepSeek", isOpen: true },
  { prefixes: ["llama", "meta-llama", "codellama"], vendor: "Meta", family: "Llama", isOpen: true },
  { prefixes: ["glm", "chatglm"], vendor: "Z.ai", family: "GLM", isOpen: true },
  { prefixes: ["kimi", "moonshot"], vendor: "Moonshot AI", family: "Kimi", isOpen: true },
  { prefixes: ["mistral", "mixtral", "ministral", "magistral", "codestral", "devstral", "pixtral"], vendor: "Mistral AI", family: "Mistral", isOpen: true },
  { prefixes: ["gemma"], vendor: "Google", family: "Gemma", isOpen: true },
  { prefixes: ["minimax"], vendor: "MiniMax", family: "MiniMax", isOpen: true },
  { prefixes: ["nemotron"], vendor: "NVIDIA", family: "Nemotron", isOpen: true },
  { prefixes: ["mimo"], vendor: "Xiaomi", family: "MiMo", isOpen: true },
  { prefixes: ["phi"], vendor: "Microsoft", family: "Phi", isOpen: true },
  { prefixes: ["granite"], vendor: "IBM", family: "Granite", isOpen: true },
  { prefixes: ["grok"], vendor: "xAI", family: "Grok", isOpen: true },
  { prefixes: ["command", "c4ai-command", "aya"], vendor: "Cohere", family: "Command", isOpen: true },
  { prefixes: ["olmo"], vendor: "Ai2", family: "OLMo", isOpen: true },
  { prefixes: ["hunyuan"], vendor: "Tencent", family: "Hunyuan", isOpen: true },
  { prefixes: ["step"], vendor: "StepFun", family: "Step", isOpen: true },
  { prefixes: ["seed", "doubao"], vendor: "ByteDance", family: "Seed", isOpen: true },
] as const satisfies readonly ModelNames[];
/** A vendor that made a model the table knows. */
export type ModelVendor = (typeof NAMES)[number]["vendor"];

/**
 * How model names begin, a whole part of the name up to a hyphen, by vendor and family; the first that fits names both. The bare ones are the hosts' own short names.
 * An open family's prefix may also end at a digit or a colon, as local servers write `llama3.2:3b` and `command-r:35b`.
 */
export const MODEL_PREFIXES: readonly ModelNames[] = NAMES;

const fits = (name: string, prefix: string, isOpen: boolean): boolean => name.startsWith(prefix) && (isOpen ? /^(?:$|[-:\d])/ : /^(?:$|-)/).test(name.slice(prefix.length));

/** Every pair of vendor and family a model can be of. */
export const MODEL_GROUPS: ReadonlyArray<{ vendor: string; family: string }> = [...MODEL_PREFIXES, { vendor: UNKNOWN_GROUP, family: UNKNOWN_GROUP }];

/** A model's vendor and family, whoever served it, read from how its bare name begins, until the record holds a models table. */
export function vendorAndFamilyOf(model: string | null): { vendor: string; family: string } {
  const name = bareModelName(model ?? "").toLowerCase();
  const known = MODEL_PREFIXES.find(({ prefixes, isOpen = false }) => prefixes.some((prefix) => fits(name, prefix, isOpen)));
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
export const makerOf = (model: string | null): string => vendorAndFamilyOf(model).vendor;
