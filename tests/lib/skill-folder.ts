// A skill's folder that passes the skill check: a SKILL.md and one test case.
import { mkdirSync, writeFileSync } from "node:fs";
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
