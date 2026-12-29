// A model's vendor and family, read from how its name begins: the one table of model names, read by
// the dashboard and by the planner's attribution line. The names in the record's `models` table are read from it too.

/** The vendor or family of a model whose name tells none, a group of its own. */
export const UNKNOWN_GROUP = "unknown";
/**
 * `brand` is the family a `models` row holds, where it is not `family`. `models` names the model a prefix itself stands for, such as `codestral`.
 */
type ModelNames = { brand?: string; models?: Readonly<Record<string, string>>; prefixes: readonly string[]; vendor: string; family: string; isOpen?: boolean };
const NAMES = [
  ...["Opus", "Sonnet", "Haiku", "Fable", "Mythos"].map((family) => ({ prefixes: [`claude-${family.toLowerCase()}`, family.toLowerCase()], vendor: "Anthropic" as const, family: `Claude ${family}`, brand: "Claude", models: { [`claude-${family.toLowerCase()}`]: family, [family.toLowerCase()]: family } })),
  { prefixes: ["claude"], vendor: "Anthropic", family: UNKNOWN_GROUP, brand: "Claude" },
  { prefixes: ["gpt"], vendor: "OpenAI", family: "GPT" },
  { prefixes: ["o1", "o3", "o4"], vendor: "OpenAI", family: "OpenAI o-series" },
  { prefixes: ["gemini", "flash", "pro"], vendor: "Google", family: "Gemini", models: { flash: "Flash", pro: "Pro" } },
  { prefixes: ["qwen", "qwq"], vendor: "Alibaba", family: "Qwen", isOpen: true, models: { qwq: "QwQ" } },
  { prefixes: ["deepseek"], vendor: "DeepSeek", family: "DeepSeek", isOpen: true },
  { prefixes: ["llama", "meta-llama", "codellama"], vendor: "Meta", family: "Llama", isOpen: true, models: { codellama: "Code Llama" } },
  { prefixes: ["glm", "chatglm"], vendor: "Z.ai", family: "GLM", isOpen: true },
  { prefixes: ["kimi", "moonshot"], vendor: "Moonshot AI", family: "Kimi", isOpen: true },
  { prefixes: ["mistral", "mixtral", "ministral", "magistral", "codestral", "devstral", "pixtral"], vendor: "Mistral AI", family: "Mistral", isOpen: true, models: { mixtral: "Mixtral", ministral: "Ministral", magistral: "Magistral", codestral: "Codestral", devstral: "Devstral", pixtral: "Pixtral" } },
  { prefixes: ["gemma"], vendor: "Google", family: "Gemma", isOpen: true },
  { prefixes: ["minimax"], vendor: "MiniMax", family: "MiniMax", isOpen: true },
  { prefixes: ["nemotron"], vendor: "NVIDIA", family: "Nemotron", isOpen: true },
  { prefixes: ["mimo"], vendor: "Xiaomi", family: "MiMo", isOpen: true },
  { prefixes: ["phi"], vendor: "Microsoft", family: "Phi", isOpen: true },
  { prefixes: ["granite"], vendor: "IBM", family: "Granite", isOpen: true },
  { prefixes: ["grok"], vendor: "xAI", family: "Grok", isOpen: true },
  { prefixes: ["command", "c4ai-command", "aya"], vendor: "Cohere", family: "Command", isOpen: true, models: { aya: "Aya" } },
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

/** The first entry of the table that a bare name in lower case fits, with the prefix it begins with. */
function knownNamesOf(name: string): (ModelNames & { prefix: string }) | null {
  for (const names of MODEL_PREFIXES) {
    const prefix = names.prefixes.find((each) => fits(name, each, names.isOpen ?? false));
    if (prefix !== undefined) return { ...names, prefix };
  }
  return null;
}

/** A model's vendor and family, whoever served it, read from how its bare name begins. */
export function vendorAndFamilyOf(model: string | null): { vendor: string; family: string } {
  const known = knownNamesOf(bareModelName(model ?? "").toLowerCase());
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

/** What a model's ID tells of its name; null for each part it does not tell. */
export type ModelParts = {
  /** The brand, such as Claude. */
  family: string | null;
  /** The tier, such as Opus. */
  model: string | null;
  version: string | null;
};

/** A size or a revision after the name, such as the `:20b` of `gpt-oss:20b`. */
const TAG = /[:@].*$/;
/** The effort a host ends a name with. `max` is not among them: it also names tiers, such as `qwen3-max`. */
const EFFORT_SUFFIX = /-(?:minimal|low|medium|high|xhigh)$/;
/** A release date or a build number, such as `-20251001`, `-2026-08-07`, `-08-2024` or `-001`, and all after it. */
const DATE_SUFFIX = /-(?:\d{3,}|\d{2}-\d{4}|0\d)(?:-.*)?$/;
const VERSION_NUMBER = /^v?((?:0(?=\.)|[1-9])\d*(?:\.\d+)*)$/;
/** Words that say how a model was tuned, packed or released, not which it is. */
const PACKAGING_WORDS: ReadonlySet<string> = new Set(["awq", "base", "beta", "chat", "distill", "exp", "experimental", "gguf", "gptq", "instruct", "it", "latest", "mlx", "preview"]);
const UPPERCASE_WORDS: ReadonlySet<string> = new Set(["oss", "vl"]);
const asName = (word: string): string => (UPPERCASE_WORDS.has(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1));

/** The model and version the words after a brand name, read up to the first that is neither, such as a size: past it nothing is sure. */
function tierAndVersionOf(rest: string, brand: string): { model: string | null; version: string | null } {
  const words: string[] = [];
  let version: string | null = null;
  let last: "word" | "major" | "version" | null = null;
  for (const token of rest.split("-").filter((each) => each !== "" && each !== brand.toLowerCase())) {
    const number = VERSION_NUMBER.exec(token)?.[1];
    if (number !== undefined && version === null) {
      version = number;
      last = /^\d+$/.test(number) ? "major" : "version";
    } else if (last === "major" && /^\d+$/.test(token)) {
      version = `${version}.${token}`;
      last = "version";
    } else if (/^[a-z]+$/.test(token) && !PACKAGING_WORDS.has(token) && (words.length === 0 || last === "word")) {
      words.push(asName(token));
      last = "word";
    } else break;
  }
  return { model: words.length === 0 ? null : words.join(" "), version };
}

/** The family, model and version a model's ID names, for its row in `models`. */
export function modelPartsOf(id: string): ModelParts {
  const name = bareModelName(id).toLowerCase();
  const known = knownNamesOf(name);
  if (known === null) return { family: null, model: null, version: null };
  const family = known.brand ?? known.family;
  // The digit of `o3` is part of the prefix and the version too.
  const versionInPrefix = /\d+$/.exec(known.prefix)?.[0] ?? "";
  const rest = versionInPrefix + name.slice(known.prefix.length).replace(TAG, "").replace(EFFORT_SUFFIX, "").replace(DATE_SUFFIX, "");
  const { model, version } = tierAndVersionOf(rest, family);
  return { family, model: known.models?.[known.prefix] ?? model, version };
}
