import { type TomlTable, tomlLines } from "../../../../src/engine/workspace/toml.ts";

/** The table as a whole TOML text: its dotted-key lines, as at the top of a config file. */
export const emitToml = (table: TomlTable): string => tomlLines(table).map((line) => `${line}\n`).join("");
