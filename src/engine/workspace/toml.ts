// Writes the project's settings as TOML: the shapes tmb's settings take, and nothing more. Bun's
// built-in parser reads the text back (trustmybot/tmb#305); tmb takes no TOML package.

/** A value the settings hold: a text, a flag, a number, a list of texts, or a table of these. */
export type TomlValue = string | boolean | number | string[] | TomlTable;
export type TomlTable = { [key: string]: TomlValue };

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

// JSON's escapes are all TOML basic-string escapes; TOML alone refuses a raw DEL.
const tomlString = (text: string): string => JSON.stringify(text).replace(/\x7f/g, "\\u007f");

/** A key as TOML writes it: bare when it can be, else quoted, as `apps/web` must be. */
export const tomlKey = (key: string): string => (BARE_KEY.test(key) ? key : tomlString(key));

function isTable(value: TomlValue): value is TomlTable {
  return typeof value === "object" && !Array.isArray(value);
}

function scalarText(key: string, value: Exclude<TomlValue, TomlTable>): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "boolean") return String(value);
  // String() writes an integer as TOML's integer and any other finite number as a TOML float.
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return `[${value.map(tomlString).join(", ")}]`;
  throw new Error(`${key} cannot be written as TOML: a setting holds texts, flags, numbers, lists of texts and tables, got ${JSON.stringify(value)}`);
}

function lines(prefix: string, value: TomlValue): string[] {
  if (value === null || value === undefined) throw new Error(`${prefix} cannot be written as TOML: it has no value`);
  if (!isTable(value)) return [`${prefix} = ${scalarText(prefix, value)}`];
  const keys = Object.keys(value);
  if (keys.length === 0) return [`${prefix} = {}`];
  return keys.flatMap((key) => lines(`${prefix}.${tomlKey(key)}`, value[key]!));
}

/**
 * The table as TOML text, one line per value and in the table's key order: a nested table is
 * written as dotted keys, such as `repos."apps/web".checks = ["bun test"]`, so the order holds
 * wherever a table falls among the keys; an empty table is `{}`. Throws on a value of another shape.
 */
export function emitToml(table: TomlTable): string {
  const text = Object.keys(table).flatMap((key) => lines(tomlKey(key), table[key]!));
  return text.length === 0 ? "" : `${text.join("\n")}\n`;
}
