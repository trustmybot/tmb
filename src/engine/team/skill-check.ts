// The check a skill's folder passes before skill_eval runs its cases and before an install places it:
// a SKILL.md with a valid name and description, within the length limits, and at least one test case.
// It names every fault at once, so one round of edits settles them all.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ValueError } from "../record/index.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { filesOf, isFile } from "./skill-copies.ts";

/** The longest SKILL.md, in lines. */
export const SKILL_MAX_LINES = 500;
/** The longest skill description, in characters. */
export const SKILL_DESCRIPTION_MAX = 1024;
/** The longest skill name, in characters. */
export const SKILL_NAME_MAX = 64;
const FENCE = "---";

export const isFrontmatterEnd = (line: string): boolean => /^---[ \t]*$/u.test(line);

export function frontmatterEnd(lines: readonly string[]): number {
  return lines.findIndex((line, index) => index > 0 && isFrontmatterEnd(line));
}

/** What one check asks beyond the SKILL.md: a test case, and a folder with no link in it, as only files are copied. */
export type SkillCheck = { testCase: boolean; filesOnly: boolean };

const faultOf = (file: string, problem: string, fix: string) => `${file}: ${problem}; ${fix}`;

const isDirectory = (folder: string) => statSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;

/** The faults of a frontmatter's name and description, for the skill folder `folder`. */
function fieldFaults(fields: Record<string, unknown>, folder: string, where: string): string[] {
  const faults: string[] = [];
  const textOf = (key: string) => (typeof fields[key] === "string" ? fields[key].trim() : "");
  const name = textOf("name");
  if (name === "") faults.push(faultOf(where, "the frontmatter has no name", `add \`name: ${folder}\``));
  else {
    if (name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name)) {
      faults.push(faultOf(where, `the name ${JSON.stringify(name)} is not 1-${SKILL_NAME_MAX} characters of a-z, 0-9 and single hyphens, with no hyphen at either end`, "rename it, and its folder to match"));
    }
    if (name !== folder) faults.push(faultOf(where, `the name ${JSON.stringify(name)} differs from its folder's name ${JSON.stringify(folder)}`, "make the name and the folder's name the same"));
  }
  const description = textOf("description");
  if (description === "") faults.push(faultOf(where, "the frontmatter has no description", "add a description of what the skill does and when to use it"));
  if (description.length > SKILL_DESCRIPTION_MAX) {
    faults.push(faultOf(where, `the description is ${description.length} characters, over ${SKILL_DESCRIPTION_MAX}`, `shorten it to ${SKILL_DESCRIPTION_MAX} characters or fewer`));
  }
  return faults;
}

/**
 * The faults of the frontmatter in `lines`, read as strict YAML, the way the Agent Skills reference
 * validator reads it, so an unquoted value holding ": " is refused here as there.
 */
function frontmatterFaults(lines: readonly string[], folder: string, where: string): string[] {
  if (lines[0]?.trim() !== FENCE) return [faultOf(where, "the frontmatter is missing", `open the file with a ${FENCE} line, the name and description, and a closing ${FENCE} line`)];
  const end = frontmatterEnd(lines);
  if (end === -1) return [faultOf(where, "the frontmatter is not closed", `end it with a ${FENCE} line after the description`)];
  const head = lines.slice(1, end);
  const faults: string[] = [];
  if (head.some((line) => line.includes("<") || line.includes(">"))) {
    faults.push(faultOf(where, "the frontmatter holds < or >", "remove every < and > from the frontmatter, such as in the description (use a | block instead of >)"));
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(head.join("\n"));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return [...faults, faultOf(where, `the frontmatter is not valid YAML (${why})`, "quote a value that holds \": \", such as the description, in double quotes, or write it as a | block")];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [...faults, faultOf(where, "the frontmatter is not a set of `key: value` fields", "write it as `name: ...` and `description: ...` lines")];
  }
  return [...faults, ...fieldFaults(parsed as Record<string, unknown>, folder, where)];
}

function skillFileFaults(skillDir: string, shown: string): string[] {
  const file = path.join(skillDir, "SKILL.md");
  const where = `${shown}/SKILL.md`;
  if (!isFile(file)) return [faultOf(where, "there is no SKILL.md", "write the skill's SKILL.md in its folder, then try again")];
  const lines = readFileSync(file, "utf8").split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  const faults = frontmatterFaults(lines, path.basename(skillDir), where);
  if (lines.length > SKILL_MAX_LINES) faults.push(faultOf(where, `it is ${lines.length} lines, over ${SKILL_MAX_LINES}`, "move detail into files under references/ and link them from SKILL.md"));
  return faults;
}

/** The faults of evals/: it holds at least one case folder with a prompt.md and a case.yaml. */
function testCaseFaults(skillDir: string, shown: string): string[] {
  const evals = path.join(skillDir, "evals");
  const fault = (problem: string) => [faultOf(`${shown}/evals/`, problem, "add a case folder under evals/ holding the case's prompt.md and case.yaml")];
  if (!isDirectory(evals)) return fault("there is no evals/ folder");
  const cases = readdirSync(evals, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  if (cases.length === 0) return fault("it holds no case folder");
  const complete = cases.some((entry) => ["prompt.md", "case.yaml"].every((name) => existsSync(path.join(evals, entry.name, name))));
  return complete ? [] : fault("no case folder holds both prompt.md and case.yaml");
}

function linkFaults(skillDir: string, shown: string): string[] {
  try {
    filesOf(skillDir);
    return [];
  } catch (error) {
    if (error instanceof ValueError) return [faultOf(shown, error.message, "put the file itself in the folder")];
    throw error;
  }
}

/** The skill's folder, inside the project, checked; returns its absolute path. Refuses it with every fault, one on each line. */
export function checkSkillFolder(projectDir: string, skillDir: string, { testCase, filesOnly }: SkillCheck): string {
  const root = path.resolve(projectDir);
  const folder = path.resolve(root, skillDir);
  const relative = path.relative(root, folder);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ValueError(faultOf(skillDir, "the folder is not inside the project", `name a skill folder inside ${root}, such as skills/<name>`));
  }
  const shown = relative.split(path.sep).join("/");
  if (!isDirectory(folder)) throw new ValueError(faultOf(shown, "there is no such folder", "name the skill's folder as a path from the project's root"));
  const faults = [...skillFileFaults(folder, shown), ...(testCase ? testCaseFaults(folder, shown) : []), ...(filesOnly ? linkFaults(folder, shown) : [])];
  if (faults.length > 0) throw new ValueError(faults.join("\n"));
  return folder;
}
