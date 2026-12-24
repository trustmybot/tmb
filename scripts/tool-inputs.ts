// The input schema of every tool tmb's tool server lists, kept in a data file so a test can compare a
// build with the release before it (tests/unit/engine/tools/tool-input-compatibility.test.ts).
//
//   bun scripts/tool-inputs.ts   rewrite the file from the current schemas
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { listTools } from "../src/engine/tools/server.ts";

/** A JSON Schema as parsed JSON: an object of keywords, or `true` or `false`. */
export type JsonSchema = Record<string, unknown> | boolean;
/** Each tool's input schema, by the tool's name. */
export type ToolInputs = Record<string, JsonSchema>;

export const TOOL_INPUTS_FILE = join(import.meta.dir, "..", "tests", "unit", "engine", "tools", "tool-inputs.json");
export const TOOL_INPUTS_COMMAND = "bun run write:tool-inputs";

/** Keywords that say what an input is for and refuse no call, so they may change freely. */
const PROSE = ["description", "title"];
const HOLDS_ONE_SCHEMA = ["items", "additionalProperties"];
const HOLDS_SCHEMAS = ["anyOf", "oneOf", "allOf"];

/** `schema` without its prose, at every depth; an input that is itself named `title` or `description` stays. */
export function withoutProse(schema: unknown): JsonSchema {
  if (typeof schema !== "object" || schema === null) return schema as JsonSchema;
  const kept = Object.entries(schema).filter(([keyword, value]) => !PROSE.includes(keyword) && value !== undefined);
  return Object.fromEntries(
    kept.map(([keyword, value]) => {
      if (keyword === "properties") return [keyword, Object.fromEntries(Object.entries(value).map(([name, field]) => [name, withoutProse(field)]))];
      if (HOLDS_ONE_SCHEMA.includes(keyword)) return [keyword, withoutProse(value)];
      if (HOLDS_SCHEMAS.includes(keyword)) return [keyword, (value as unknown[]).map(withoutProse)];
      return [keyword, value];
    }),
  );
}

/** The input schemas of the tools this source lists. The server lists the same tools to every role. */
export function currentToolInputs(): ToolInputs {
  return Object.fromEntries(listTools().map((tool) => [tool.name, withoutProse(tool.inputSchema)]));
}

if (import.meta.main) {
  const inputs = currentToolInputs();
  writeFileSync(TOOL_INPUTS_FILE, `${JSON.stringify(inputs, null, 2)}\n`);
  console.log(`Wrote the input schemas of ${Object.keys(inputs).length} tools to ${TOOL_INPUTS_FILE}`);
}
