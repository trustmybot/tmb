// The files a skill of prompts/skills/ ships beside its SKILL.md.
import { readdirSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../../lib/paths.ts";

export function referenceFiles(name: string): string[] {
  const folder = path.join(REPO_ROOT, "prompts", "skills", name);
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .filter((file) => file !== "SKILL.md" && !file.startsWith(`evals${path.sep}`));
}
