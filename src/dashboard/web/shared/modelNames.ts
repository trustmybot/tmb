// Whether two names of a model clearly mean two models. The families and the marks a name may carry are those of the
// engine's record/model-names.ts, which the web code may not import (tests/integration/dashboard/insights-quality.test.ts keeps the two equal).

/** How the models of each known family are named, a whole part of the name up to a hyphen; the first that fits names it. */
export const FAMILY_PREFIXES: ReadonlyArray<{ family: string; prefixes: readonly string[] }> = [
  ...['Opus', 'Sonnet', 'Haiku', 'Fable', 'Mythos'].map((family) => ({ family: `Claude ${family}`, prefixes: [`claude-${family.toLowerCase()}`, family.toLowerCase()] })),
  { family: 'GPT', prefixes: ['gpt'] },
  { family: 'OpenAI o-series', prefixes: ['o1', 'o3', 'o4'] },
  { family: 'Gemini', prefixes: ['gemini', 'flash', 'pro'] },
];

const RESELLER_PREFIX = /^(?:.*\/|(?:[a-z-]{1,12}\.)?anthropic\.)/i;
const BRACKETED_SUFFIX = /\[[^\]]*\]$/;

/** A model's name without a reseller's prefix or a variant's bracketed suffix. */
export const bareModelName = (model: string): string => model.replace(RESELLER_PREFIX, '').replace(BRACKETED_SUFFIX, '');

const familyOf = (name: string): string | undefined => FAMILY_PREFIXES.find(({ prefixes }) => prefixes.some((prefix) => `${name}-`.startsWith(`${prefix}-`)))?.family;

/** Whether the model that ran is clearly not the one requested: of another known family, or not of the version requested. */
export function isClearlyAnotherModel(ran: string, requested: string): boolean {
  const [ranName, requestedName] = [ran, requested].map((name) => bareModelName(name).toLowerCase()) as [string, string];
  const [ranFamily, requestedFamily] = [familyOf(ranName), familyOf(requestedName)];
  if (ranFamily !== undefined && requestedFamily !== undefined && ranFamily !== requestedFamily) return true;
  return /\d/.test(requestedName) && !ranName.startsWith(requestedName);
}
