// What the language tools share about tmb's tools folder and versions, kept inside languages/ so a
// language's tool reads it as a sibling; tool-copy.ts uses it through the folder's door.
import path from "node:path";
import { programStateDir, runningName } from "../../platform/index.ts";

/** The machine's places the order looks in: the PATH it searches, and tmb's machine-wide state folder. */
export type CopyPlaces = { searchPath: string; stateDir: string };

/** tmb's tools folder, inside its machine-wide state folder: one folder per tool, holding `bin/<program>`, or a library's package. */
export const TOOLS_FOLDER = "tools";

/** tmb's tools folder in a state folder. */
export const toolsFolder = (stateDir: string): string => path.join(stateDir, TOOLS_FOLDER);

/** The machine's places now: its PATH and the running program's state folder. */
export function machinePlaces(env: NodeJS.ProcessEnv = process.env): CopyPlaces {
  return { searchPath: env.PATH ?? "", stateDir: programStateDir(runningName(), env) };
}

/** Whether a version, as numbers, is at or above the lowest, as numbers: a part not given is 0. */
export function atLeast(version: readonly number[], lowest: readonly number[]): boolean {
  for (let i = 0; i < Math.max(version.length, lowest.length); i++) {
    const a = version[i] ?? 0;
    const b = lowest[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/** The numbers of a dotted version, such as `1.92.0`. */
export const versionNumbers = (text: string): number[] => text.split(".").map((part) => Number.parseInt(part, 10) || 0);
