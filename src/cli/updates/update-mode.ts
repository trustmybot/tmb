// What this program does by itself about a newer build. Like the explanation style, the mode belongs
// to the machine, not to a project: it is kept in the program's state folder, and a read never fails.
import path from "node:path";
import { readJson, writeJson } from "./update-state.ts";

export const UPDATE_MODES = ["auto", "notify", "off"] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];

const DEFAULT_UPDATE_MODE: UpdateMode = "auto";
const UPDATE_MODE_FILE = "update-mode.json";

function isUpdateMode(value: unknown): value is UpdateMode {
  return (UPDATE_MODES as readonly unknown[]).includes(value);
}

/** The stored mode, and whether it is the default because none was set; a missing, unreadable or unknown one is the default. */
export function readUpdateMode(stateDir: string): { mode: UpdateMode; isDefault: boolean } {
  const mode = readJson<{ mode?: unknown }>(path.join(stateDir, UPDATE_MODE_FILE))?.mode;
  return isUpdateMode(mode) ? { mode, isDefault: false } : { mode: DEFAULT_UPDATE_MODE, isDefault: true };
}

/** Stores the mode; throws, naming the allowed values, on any other. */
export function setUpdateMode(stateDir: string, mode: string): void {
  if (!isUpdateMode(mode)) throw new Error(`update mode takes one of ${UPDATE_MODES.join(", ")}, got '${mode}'`);
  writeJson(path.join(stateDir, UPDATE_MODE_FILE), { mode });
}

/** The mode as a person reads it: `auto (the default)`. */
export function updateModeText(stateDir: string): string {
  const { mode, isDefault } = readUpdateMode(stateDir);
  return `${mode} (${isDefault ? "the default" : "as you set it"})`;
}
