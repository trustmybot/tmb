// Whether a build's tools still take every call the release before it took, judged from the two
// builds' input schemas, for tool-input-compatibility.test.ts. It knows the keywords type, enum, items,
// properties and required; any other keyword that differs counts as a break, also when it only got looser.
import { isDeepStrictEqual } from "node:util";
import { type JsonSchema, TOOL_INPUTS_COMMAND, type ToolInputs } from "../../../../scripts/tool-inputs.ts";

/**
 * One difference between two builds' inputs. `input` is the input's path, such as `links[].kind`, or
 * null for the whole tool. `breaks` is true when a call the old build took may be refused.
 */
export type Change = { tool: string; input: string | null; what: string; breaks: boolean };

/** A break that is meant: its tool, input and `what` as the test names them, why, and the day it was listed. */
export type MeantBreak = { tool: string; input: string | null; what: string; reason: string; date: string };

type Keywords = Record<string, unknown>;
type Report = (input: string | null, what: string, breaks: boolean) => void;

const KNOWN = ["type", "enum", "items", "properties", "required"];
const isKeywords = (schema: unknown): schema is Keywords => typeof schema === "object" && schema !== null && !Array.isArray(schema);
const show = (value: unknown): string => (value === undefined ? "nothing" : JSON.stringify(value));

/** The types a schema names; null when it names none, so takes any. */
function typesOf(schema: Keywords): string[] | null {
  return schema.type === undefined ? null : ([schema.type].flat() as string[]);
}

function compareTypes(before: Keywords, after: Keywords, path: string | null, report: Report): void {
  const old = typesOf(before);
  const now = typesOf(after);
  if (isDeepStrictEqual(old && [...old].sort(), now && [...now].sort())) return;
  const takes = (type: string) => now === null || now.includes(type) || (type === "integer" && now.includes("number"));
  const narrowed = old === null ? now !== null : !old.every(takes);
  report(path, `its type went from ${show(before.type)} to ${show(after.type)}`, narrowed);
}

function compareEnums(before: Keywords, after: Keywords, path: string | null, report: Report): void {
  if (isDeepStrictEqual(before.enum, after.enum)) return;
  const old = before.enum as unknown[] | undefined;
  const now = after.enum as unknown[] | undefined;
  if (now === undefined) return report(path, "it takes any value now, not only a list", false);
  if (old === undefined) return report(path, `it takes only ${show(now)} now`, true);
  const gone = old.filter((value) => !now.some((each) => isDeepStrictEqual(each, value)));
  if (gone.length > 0) report(path, `it no longer takes ${gone.map(show).join(", ")}`, true);
  else report(path, `its allowed values are ${show(now)} now`, false);
}

function compareItems(before: Keywords, after: Keywords, path: string | null, report: Report): void {
  const items = `${path ?? ""}[]`;
  if (before.items === undefined && after.items === undefined) return;
  if (after.items === undefined) return report(items, "a list's items may be anything now", false);
  compareSchemas((before.items ?? {}) as JsonSchema, after.items as JsonSchema, items, report);
}

function compareProperties(before: Keywords, after: Keywords, path: string | null, report: Report): void {
  const old = (before.properties ?? {}) as Record<string, JsonSchema>;
  const now = (after.properties ?? {}) as Record<string, JsonSchema>;
  const oldRequired = (before.required ?? []) as string[];
  const nowRequired = (after.required ?? []) as string[];
  const at = (name: string) => (path === null ? name : `${path}.${name}`);
  for (const [name, schema] of Object.entries(old)) {
    if (Object.hasOwn(now, name)) compareSchemas(schema, now[name]!, at(name), report);
    else report(at(name), "the input is gone", true);
  }
  for (const [name, schema] of Object.entries(now)) {
    if (Object.hasOwn(old, name) || nowRequired.includes(name)) continue;
    report(at(name), "a new optional input", false);
    // A map took this key before, under the schema it gives its values.
    const others = before.additionalProperties;
    if (others === true || isKeywords(others)) compareSchemas(others === true ? {} : others, schema, at(name), report);
  }
  for (const name of nowRequired.filter((each) => !oldRequired.includes(each))) {
    report(at(name), Object.hasOwn(old, name) ? "it was optional and is required now" : "a new required input", true);
  }
  for (const name of oldRequired.filter((each) => !nowRequired.includes(each) && Object.hasOwn(now, each))) {
    report(at(name), "it was required and is optional now", false);
  }
}

function compareSchemas(before: JsonSchema, after: JsonSchema, path: string | null, report: Report): void {
  if (isDeepStrictEqual(before, after)) return;
  if (!isKeywords(before) || !isKeywords(after)) return report(path, `its schema went from ${show(before)} to ${show(after)}`, true);
  compareTypes(before, after, path, report);
  compareEnums(before, after, path, report);
  // What a type the input did not take before allows can refuse no old call.
  const took = (type: string) => typesOf(before)?.includes(type) ?? true;
  if (took("array")) compareItems(before, after, path, report);
  if (took("object")) compareProperties(before, after, path, report);
  for (const keyword of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (KNOWN.includes(keyword) || isDeepStrictEqual(before[keyword], after[keyword])) continue;
    report(path, `its ${keyword} went from ${show(before[keyword])} to ${show(after[keyword])}`, true);
  }
}

/** Every difference between two builds' tools, a break or not. */
export function compareToolInputs(before: ToolInputs, after: ToolInputs): Change[] {
  const changes: Change[] = [];
  for (const [tool, schema] of Object.entries(before)) {
    if (!Object.hasOwn(after, tool)) changes.push({ tool, input: null, what: "the tool is gone", breaks: true });
    else compareSchemas(schema, after[tool]!, null, (input, what, breaks) => changes.push({ tool, input, what, breaks }));
  }
  for (const tool of Object.keys(after)) {
    if (!Object.hasOwn(before, tool)) changes.push({ tool, input: null, what: "a new tool", breaks: false });
  }
  return changes;
}

const nameOf = ({ tool, input, what }: Pick<Change, "tool" | "input" | "what">): string => `${tool}${input === null ? "" : `, ${input}`}: ${what}`;

/**
 * The variable that, set to 1, has the test fail on a break only. The job that tests the newest code-graph
 * sets it (.github/workflows/newest-code-graph.yml): that release's own tools may have gained a tool or an
 * input since tool-inputs.json was written, which breaks nothing.
 */
export const BREAKS_ONLY_VARIABLE = "TMB_TOOL_INPUTS_BREAKS_ONLY";
export const isBreaksOnly = (env: Readonly<Record<string, string | undefined>>): boolean => env[BREAKS_ONLY_VARIABLE] === "1";

/** What is wrong with `after` as the build that follows `before`, one line each; none when it may ship. With `breaksOnly`, only the breaks not listed in `meant`. */
export function problemsOf(before: ToolInputs, after: ToolInputs, meant: readonly MeantBreak[], breaksOnly = false): string[] {
  const changes = compareToolInputs(before, after);
  const broken = changes.filter((change) => change.breaks).map(nameOf);
  const listed = meant.map(nameOf);
  const unlisted = broken.filter((name) => !listed.includes(name)).map((name) => `breaks open sessions: ${name}. Keep taking the old form, or list the break in MEANT_BREAKS`);
  if (breaksOnly) return unlisted;
  const stale = changes.filter((change) => !change.breaks).map(nameOf);
  // A difference that is neither, such as the order of a type's names, still leaves the file out of date.
  if (changes.length === 0 && !isDeepStrictEqual(before, after)) stale.push("the schemas are written in another way");
  const byHand = broken.length > 0 ? ", or by hand while a break is open, as the command also drops the old form it is judged by" : "";
  return [
    ...unlisted,
    ...listed.filter((name) => !broken.includes(name)).map((name) => `matches no break, so remove it from MEANT_BREAKS: ${name}`),
    ...stale.map((name) => `tool-inputs.json is out of date: ${name}. Update it with \`${TOOL_INPUTS_COMMAND}\`${byHand}`),
  ];
}
