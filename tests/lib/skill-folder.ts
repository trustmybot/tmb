// A skill's folder that passes the skill check: a SKILL.md and one test case.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export const skillText = (name: string, body = "Do it well."): string => `---\nname: ${name}\ndescription: Does one thing.\n---\n\n${body}\n`;

/** Adds the one test case a skill new to the record needs to the skill folder `folder`. */
export function addTestCase(folder: string): void {
  const dir = path.join(folder, "evals", "first");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "prompt.md"), "Do it.\n");
  writeFileSync(path.join(dir, "case.yaml"), "name: first\n");
}

/** Writes the skill at `folder`, named as the folder is, with its test case. */
export function writeSkillFolder(folder: string, body?: string): void {
  addTestCase(folder);
  writeFileSync(path.join(folder, "SKILL.md"), skillText(path.basename(folder), body));
}

/** The hash tmb keeps of a skill's files: over the files sorted by path, each path, a NUL, its bytes, a NUL. */
export function filesHashOf(folder: string): string {
  const hash = createHash("sha256");
  const files = readdirSync(folder, { recursive: true }).map(String).filter((file) => statSync(path.join(folder, file)).isFile());
  for (const file of files.sort()) hash.update(`${file}\0`).update(readFileSync(path.join(folder, file))).update("\0");
  return hash.digest("hex");
}
