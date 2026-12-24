// What an update leaves behind in a folder, for the update tests.
import { readdirSync } from "node:fs";

/** The unfinished downloads under `dir`. */
export function partFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".part") || name.endsWith(".tmp"));
}
