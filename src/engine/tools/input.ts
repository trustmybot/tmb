// Each operation's input is described once, as the JSON Schema the tool server publishes,
// and checked here against that same schema, so the published shape and the enforced one
// cannot drift apart.
import { HandlerError } from "./errors.ts";

/** Schema pattern: text with a non-space character. */
export const NOT_BLANK = "\\S";
/** The most phrasings one search takes in `queries`. */
export const SEARCH_PHRASINGS_MAX = 8;
/** Schema pattern: a record id. Ids are Crockford base32, which reads lower case as upper case. */
export const RECORD_ID = "^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$";
/**
 * Schema pattern: an issue's record id, or the reference of an issue on GitHub, owner/repo#N or #N, which
 * the operation resolves to the id. The id's own form is checked by the lookup, which keeps the
 * pattern short: every agent's tool listing carries it.
 */
export const ISSUE_REF = "^(\\w{26}|([\\w.-]+/[\\w.-]+)?#\\d+)$";

type TextSchema = { type: "string"; description: string; enum?: readonly string[]; pattern?: string };
type ItemFieldSchema = Omit<TextSchema, "description"> | { type: "integer"; minimum: number } | { type: "boolean" } | { type: "array"; items: ItemObjectSchema };
/** A list item that is a small object, such as an issue link's kind and target. */
type ItemObjectSchema = { type: "object"; properties: Record<string, ItemFieldSchema>; required: readonly string[]; additionalProperties: false };

export type FieldSchema =
  | TextSchema
  | { type: "integer"; description: string; minimum: number; maximum: number }
  | { type: "boolean"; description: string }
  | { type: "array"; description: string; items: Omit<TextSchema, "description"> | ItemObjectSchema; minItems?: number; maxItems?: number }
  /** A map the operation checks itself; here only its shape, an object, is checked. */
  | { type: "object"; description: string; additionalProperties: Record<string, unknown> }
  /** Such a map, or a word the operation checks. */
  | { type: readonly ["object", "string"]; description: string; additionalProperties: Record<string, unknown> }
  /** One text, or a list of them. */
  | { type: readonly ["string", "array"]; description: string; pattern: string; items: Omit<TextSchema, "description">; minItems: number };

export type InputSchema = {
  type: "object";
  properties: Record<string, FieldSchema>;
  required: readonly string[];
  additionalProperties: false;
};

function describeText(field: Omit<TextSchema, "description">): string {
  if (field.enum) return `one of ${field.enum.join(", ")}`;
  if (field.pattern === RECORD_ID) return "a 26-character record id, such as 01KA0000000000000000000000";
  if (field.pattern === ISSUE_REF) return "an issue's 26-character record id, or a GitHub issue's reference such as owner/repo#12 or #12";
  if (field.pattern === NOT_BLANK) return "text that is not blank";
  if (field.pattern !== undefined) return `text matching /${field.pattern}/`;
  return "text";
}

function describeItem(item: Omit<TextSchema, "description"> | ItemObjectSchema): string {
  if (item.type === "string") return describeText(item);
  const fields = Object.entries(item.properties).map(([name, field]) => `${name} (${describeItemField(field)})`);
  return `an object with ${fields.join(" and ")}`;
}

function describeItemField(field: ItemFieldSchema): string {
  if (field.type === "integer") return `an integer from ${field.minimum}`;
  if (field.type === "array") return `a list, each item ${describeItem(field.items)}`;
  return field.type === "boolean" ? "true or false" : describeText(field);
}

type TextOrListSchema = Extract<FieldSchema, { type: readonly ["string", "array"] }>;
const isTextOrList = (field: FieldSchema): field is TextOrListSchema => Array.isArray(field.type) && field.type.includes("array");

function describeField(name: string, field: FieldSchema): string {
  if (isTextOrList(field)) return `${name} must be ${describeText({ type: "string", pattern: field.pattern })}, or a list of at least ${field.minItems}, each item ${describeText(field.items)}`;
  if (field.type === "object") return `${name} must be an object`;
  if (Array.isArray(field.type)) return `${name} must be an object or a word`;
  if (field.type === "boolean") return `${name} must be true or false`;
  if (field.type === "integer") return `${name} must be an integer from ${field.minimum} to ${field.maximum}`;
  if (field.type === "array") {
    const least = field.minItems === undefined || field.minItems === 0 ? "" : ` of at least ${field.minItems}`;
    const most = field.maxItems === undefined ? "" : ` and at most ${field.maxItems}`;
    return `${name} must be a list${least}${most}, each item ${describeItem(field.items)}`;
  }
  return `${name} must be ${describeText(field as TextSchema)}`;
}

function fieldValue(name: string, field: FieldSchema, value: unknown, unrepeated?: string): unknown {
  const refuse = () => new HandlerError("invalid_input", unrepeated ?? `${describeField(name, field)}, got ${JSON.stringify(value)}`);
  if (field.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value) || value < field.minimum || value > field.maximum) throw refuse();
    return value;
  }
  if (field.type === "boolean") {
    if (typeof value !== "boolean") throw refuse();
    return value;
  }
  if (field.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw refuse();
    return value;
  }
  if (isTextOrList(field)) {
    const texts = Array.isArray(value) ? value : [value];
    if (texts.length < field.minItems || !texts.every((text) => textMatches(field.items, text))) throw refuse();
    return value;
  }
  if (Array.isArray(field.type)) {
    if (typeof value !== "string" && (typeof value !== "object" || value === null || Array.isArray(value))) throw refuse();
    return value;
  }
  if (field.type === "array") {
    if (!Array.isArray(value) || value.length < (field.minItems ?? 0) || value.length > (field.maxItems ?? Infinity)) throw refuse();
    const items = field.items;
    return value.map((item) => {
      if (items.type === "string") {
        if (!textMatches(items, item)) throw refuse();
        return item;
      }
      return objectItem(items, item, refuse);
    });
  }
  const text = field as TextSchema;
  if (!textMatches(text, value)) throw refuse();
  return text.pattern === RECORD_ID ? (value as string).toUpperCase() : value;
}

/** An object item with exactly its schema's fields, each matching, and ids in upper case. */
function objectItem(schema: ItemObjectSchema, item: unknown, refuse: () => HandlerError): Record<string, unknown> {
  if (typeof item !== "object" || item === null || Array.isArray(item)) throw refuse();
  const given = item as Record<string, unknown>;
  if (Object.keys(given).some((key) => !Object.hasOwn(schema.properties, key))) throw refuse();
  if (schema.required.some((key) => given[key] === undefined)) throw refuse();
  const checked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    const field = schema.properties[key]!;
    if (field.type === "array") {
      if (!Array.isArray(value)) throw refuse();
      checked[key] = value.map((inner) => objectItem(field.items, inner, refuse));
      continue;
    }
    if (field.type === "integer" || field.type === "boolean") {
      const fits = field.type === "boolean" ? typeof value === "boolean" : typeof value === "number" && Number.isInteger(value) && value >= field.minimum;
      if (!fits) throw refuse();
      checked[key] = value;
      continue;
    }
    if (!textMatches(field, value)) throw refuse();
    checked[key] = field.pattern === RECORD_ID ? value.toUpperCase() : value;
  }
  return checked;
}

function textMatches(field: Omit<TextSchema, "description">, value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (field.enum !== undefined && !field.enum.includes(value)) return false;
  return field.pattern === undefined || new RegExp(field.pattern, "u").test(value);
}

/**
 * Checks `input` against `schema` and returns it with ids in upper case; throws a HandlerError naming what is allowed.
 * `unrepeated` holds, by name, the whole refusal of a field whose value a refusal must not repeat, as it may be a key pasted by mistake.
 */
export function validateInput<T>(operation: string, schema: InputSchema, input: unknown, unrepeated: Readonly<Record<string, string>> = {}): T {
  const fields = Object.keys(schema.properties);
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new HandlerError("invalid_input", `${operation} takes an object with ${fields.join(", ")}`);
  }
  const given = input as Record<string, unknown>;
  const unknownFields = Object.keys(given).filter((key) => !Object.hasOwn(schema.properties, key));
  if (unknownFields.length > 0) {
    throw new HandlerError("invalid_input", `${operation} does not take ${unknownFields.join(", ")}; allowed: ${fields.join(", ")}`);
  }
  const missing = schema.required.filter((key) => given[key] === undefined);
  if (missing.length > 0) throw new HandlerError("invalid_input", `${operation} needs ${missing.join(", ")}`);

  const checked: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(given)) {
    if (value !== undefined) checked[name] = fieldValue(name, schema.properties[name]!, value, unrepeated[name]);
  }
  return checked as T;
}
