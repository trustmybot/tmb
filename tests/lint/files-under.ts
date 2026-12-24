// The files a lint test scans.
import { readdirSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";

/** Every file under `dir`, at any depth, as paths from the repo's root with forward slashes. */
export function filesUnder(dir: string): string[] {
  return readdirSync(path.join(REPO_ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(REPO_ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
}
