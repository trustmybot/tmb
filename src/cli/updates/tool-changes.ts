// What changed in the tools between the engine a session leaves and the one it moves to, of another
// build or with another code-graph, as text for the model. A host may keep the definition
// of a tool a conversation already loaded, also once the session has moved, so the line that
// tells of a move names what is new (docs/flows/1_INSTALL.md, "Hot update").
import { isDeepStrictEqual } from "node:util";
import { isObject } from "../../engine/index.ts";

/** The most characters the text may take: a session many builds behind must still get an answer it can afford. */
export const MAX_TOOL_CHANGES_LENGTH = 4_000;

type Input = { schema: unknown; required: boolean };
type Tool = { description: unknown; inputs: Map<string, Input>; /** The input schema without its inputs. */ rules: Record<string, unknown> };
/** A tool both engines have whose input schema differs. */
type ChangedTool = {
  name: string;
  added: [string, Input][];
  removed: string[];
  /** The inputs whose type or required state changed. */
  retyped: { name: string; before: Input; after: Input }[];
  /** The inputs whose schema changed otherwise, such as in their description or a limit. */
  reworded: string[];
  otherRules: boolean;
  redescribed: boolean;
};
type Changes = { inputs: ChangedTool[]; described: string[]; added: string[]; gone: string[] };

/** The tools of a `tools/list` answer by name, or null when one cannot be read. */
function readTools(list: readonly unknown[]): Map<string, Tool> | null {
  const tools = new Map<string, Tool>();
  for (const tool of list) {
    if (!isObject(tool) || typeof tool.name !== "string" || !isObject(tool.inputSchema)) return null;
    const { properties = {}, required = [], ...rules } = tool.inputSchema;
    if (!isObject(properties) || !Array.isArray(required)) return null;
    const inputs = new Map(Object.entries(properties).map(([name, schema]) => [name, { schema, required: required.includes(name) }]));
    tools.set(tool.name, { description: tool.description, inputs, rules });
  }
  return tools;
}

/** An input's type in short, down to an object's own fields, such as `array of { path: string, line?: number }`. */
function typeOf(schema: unknown): string {
  if (!isObject(schema)) return "any";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  const options = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(options)) return options.map(typeOf).join(" | ");
  if (typeof schema.$ref === "string") return schema.$ref.split("/").at(-1)!;
  const types = [schema.type].flat().filter((type) => typeof type === "string");
  if (types.length === 0) return "any";
  return types.map((type) => (type === "array" ? arrayType(schema) : type === "object" ? objectType(schema) : type)).join(" | ");
}

function arrayType({ items }: Record<string, unknown>): string {
  if (items === undefined) return "array";
  const item = typeOf(items);
  return `array of ${item.includes(" | ") ? `(${item})` : item}`;
}

function objectType({ properties, required }: Record<string, unknown>): string {
  if (!isObject(properties)) return "object";
  const fields = Object.entries(properties).map(([name, schema]) => `${name}${Array.isArray(required) && required.includes(name) ? "" : "?"}: ${typeOf(schema)}`);
  return fields.length === 0 ? "object" : `{ ${fields.join(", ")} }`;
}

const kindOf = ({ schema, required }: Input) => `${typeOf(schema)}, ${required ? "required" : "optional"}`;

function compareTool(name: string, before: Tool, after: Tool): ChangedTool | null {
  const kept = [...after.inputs].flatMap(([input, now]) => {
    const was = before.inputs.get(input);
    return was === undefined || isDeepStrictEqual(was, now) ? [] : [{ name: input, before: was, after: now }];
  });
  const change: ChangedTool = {
    name,
    added: [...after.inputs].filter(([input]) => !before.inputs.has(input)),
    removed: [...before.inputs.keys()].filter((input) => !after.inputs.has(input)),
    retyped: kept.filter((input) => kindOf(input.before) !== kindOf(input.after)),
    reworded: kept.filter((input) => kindOf(input.before) === kindOf(input.after)).map((input) => input.name),
    otherRules: !isDeepStrictEqual(before.rules, after.rules),
    redescribed: before.description !== after.description,
  };
  return change.added.length + change.removed.length + kept.length > 0 || change.otherRules ? change : null;
}

function compare(before: Map<string, Tool>, after: Map<string, Tool>): Changes {
  const changes: Changes = { inputs: [], described: [], added: [], gone: [...before.keys()].filter((name) => !after.has(name)) };
  for (const [name, now] of after) {
    const was = before.get(name);
    if (was === undefined) {
      changes.added.push(name);
      continue;
    }
    const changed = compareTool(name, was, now);
    if (changed !== null) changes.inputs.push(changed);
    else if (was.description !== now.description) changes.described.push(name);
  }
  return changes;
}

/** The lines on one tool's inputs, with each new input's description when `described`. */
function inputLines(tool: ChangedTool, described: boolean): string[] {
  const describe = ({ schema }: Input) => (described && isObject(schema) && typeof schema.description === "string" ? `: ${schema.description.replace(/\s+/g, " ").trim()}` : "");
  return [
    `- ${tool.name}:`,
    ...tool.added.map(([name, input]) => `  - new input ${name} (${kindOf(input)})${describe(input)}`),
    ...tool.retyped.map(({ name, before, after }) => `  - input ${name} is now (${kindOf(after)}), was (${kindOf(before)})`),
    ...tool.removed.map((name) => `  - removed input ${name}`),
    ...(tool.reworded.length === 0 ? [] : [`  - changed description or limits of input ${tool.reworded.join(", ")}`]),
    ...(tool.otherRules ? ["  - changed rules for its inputs together"] : []),
    ...(tool.redescribed ? ["  - changed tool description"] : []),
  ];
}

const nameLine = (label: string, names: string[]) => (names.length === 0 ? [] : [`- ${label}: ${names.join(", ")}`]);
const toolLines = ({ described, added, gone }: Omit<Changes, "inputs">) => [...nameLine("Changed description", described), ...nameLine("New tools", added), ...nameLine("Tools that are gone", gone)];

/** The changed tools by name only: the first `shown` of them, then how many more there are. */
function namesOnly(changes: Changes, shown: number): string[] {
  let left = shown;
  const take = (names: string[]) => {
    const taken = names.slice(0, left);
    left -= taken.length;
    return taken;
  };
  const inputs = take(changes.inputs.map(({ name }) => name));
  const lines = [...nameLine("Changed inputs", inputs), ...toolLines({ described: take(changes.described), added: take(changes.added), gone: take(changes.gone) })];
  const more = countOf(changes) - shown;
  return more === 0 ? lines : [...lines, `- ${more} more changed`];
}

const countOf = ({ inputs, described, added, gone }: Changes) => inputs.length + described.length + added.length + gone.length;

/**
 * Says how the tools of `after` differ from those of `before`, both the tools of a `tools/list` answer,
 * in at most MAX_TOOL_CHANGES_LENGTH characters; empty when they do not. A list that is null, or that
 * cannot be read, makes it say that the definitions may have changed. `reloadTools` is what loads the
 * full new definitions in this host, in the host's words.
 */
export function describeToolChanges(before: readonly unknown[] | null, after: readonly unknown[] | null, reloadTools: string, directSkillPath?: string): string {
  const stale = "The host may still show the old definition of a tool this conversation already loaded";
  const reload = `${reloadTools} loads the full new definitions.`;
  const directSkill = directSkillPath === undefined ? "" : `If skill_search is missing and you know the skill name, read \`${directSkillPath}\` directly. `;
  const was = before && readTools(before);
  const now = after && readTools(after);
  if (was === null || now === null) return `The tool definitions may have changed: the tools before and after the move could not be compared. ${stale}. ${directSkill}${reload}`;
  const changes = compare(was, now);
  const count = countOf(changes);
  if (count === 0) return "";
  const recovery = changes.added.includes("skill_search") ? directSkill + reload : reload;
  const text = (lines: string[]) => ["The tool definitions changed:", ...lines, `${stale}; a call may use the inputs named here all the same. ${recovery}`].join("\n");
  for (const described of [true, false]) {
    const whole = text([...changes.inputs.flatMap((tool) => inputLines(tool, described)), ...toolLines(changes)]);
    if (whole.length <= MAX_TOOL_CHANGES_LENGTH) return whole;
  }
  let shown = count;
  while (shown > 0 && text(namesOnly(changes, shown)).length > MAX_TOOL_CHANGES_LENGTH) shown--;
  return text(namesOnly(changes, shown));
}
