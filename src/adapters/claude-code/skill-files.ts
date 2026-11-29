// Claude Code reads a project's skills from .claude/skills/<name>/SKILL.md, with the skill's reference
// files beside it. tmb writes one folder per skill of its own and marks its SKILL.md as its own. A
// reference file carries no marker, so the marked SKILL.md names, on a comment line of its frontmatter,
// the reference files tmb wrote beside it: those, and no other file in the folder, are tmb's. tmb never
// touches a file it did not write, and leaves the folder while any other file or folder is in it.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Skill } from "../../engine/index.ts";
import { MarkedFiles, type MarkedFilesResult } from "../common/marked-files.ts";
import { FILES, MARKERS } from "./host.ts";
import { isTmbFile } from "./role-files.ts";

/** Opens the frontmatter line that names the reference files tmb wrote beside the SKILL.md, as a JSON list of their paths. */
const REFERENCES_LINE = "# tmb wrote these files beside this one: ";

/**
 * The skill as a Claude Code skill file: frontmatter values as JSON strings, which YAML reads as quoted
 * scalars. `references` are the reference files tmb writes beside it, by default all the skill's; a
 * skill with none has no line for them.
 */
export function skillFileText(skill: Skill, references: readonly string[] = (skill.references ?? []).map((reference) => reference.path)): string {
  const recorded = references.length > 0 ? [`${REFERENCES_LINE}${JSON.stringify([...references].sort())}`] : [];
  return ["---", MARKERS.current, ...recorded, `name: ${JSON.stringify(skill.name)}`, `description: ${JSON.stringify(skill.description)}`, "---", "", skill.prompt.trimEnd(), ""].join("\n");
}

/** Whether `ref` is a plain path inside a skill's folder, other than SKILL.md. */
function isPlainReference(ref: unknown): ref is string {
  return typeof ref === "string" && ref !== FILES.skillFile && ref.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** The reference files a SKILL.md tmb marked says tmb wrote beside it; none when the file is missing or not tmb's. A path that is not plain inside the folder is never tmb's. */
function recordedReferences(main: string): string[] {
  if (!existsSync(main) || !isTmbFile(main)) return [];
  const lines = readFileSync(main, "utf8").replace(/\r\n/g, "\n").split("\n");
  const end = lines.indexOf("---", 1);
  const line = lines.slice(1, end === -1 ? 0 : end).find((candidate) => candidate.startsWith(REFERENCES_LINE));
  if (line === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(line.slice(REFERENCES_LINE.length));
    return Array.isArray(parsed) ? parsed.filter(isPlainReference) : [];
  } catch {
    return [];
  }
}

/** Deletes `file` when it is a file, and each folder above it that it leaves empty, up to `folder`, which stays; whether it deleted it. */
function deleteReference(file: string, folder: string): boolean {
  if (!existsSync(file) || !lstatSync(file).isFile()) return false;
  rmSync(file);
  for (let dir = path.dirname(file); dir !== folder && dir.startsWith(folder + path.sep); dir = path.dirname(dir)) {
    if (readdirSync(dir).length > 0) break;
    rmdirSync(dir);
  }
  return true;
}

/** tmb's skill files in the project's .claude/skills. */
export class SkillFiles extends MarkedFiles<Skill> {
  constructor() {
    super("skill");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, FILES.skillsDir);
  }

  filePath(projectDir: string, skillName: string): string {
    return path.join(this.dir(projectDir), skillName, FILES.skillFile);
  }

  /**
   * Writes each skill's SKILL.md, then the reference files tmb owns in each folder that is tmb's, and
   * removes the reference files tmb wrote earlier that the skill no longer has; a skill whose reference
   * files changed counts as written.
   */
  override write(projectDir: string, skills: readonly Skill[]): MarkedFilesResult {
    const before = new Map(skills.map((skill) => [skill.name, { recorded: recordedReferences(this.filePath(projectDir, skill.name)), owned: this.ownedReferences(projectDir, skill) }]));
    const result = super.write(projectDir, skills);
    const changed = new Set(result.written);
    for (const skill of skills) {
      if (!result.written.includes(skill.name) && !result.current.includes(skill.name)) continue;
      const { recorded, owned } = before.get(skill.name)!;
      if (this.writeReferences(projectDir, skill, recorded, owned)) changed.add(skill.name);
    }
    return {
      ...result,
      written: skills.map((skill) => skill.name).filter((name) => changed.has(name)),
      current: result.current.filter((name) => !changed.has(name)),
    };
  }

  /** Deletes each SKILL.md tmb marked, or those `only` keeps, with the reference files it names; a folder goes once it is empty, and the skills folder too. */
  override remove(projectDir: string, only: (file: string) => boolean = () => true): string[] {
    const references = new Map(this.ownedFiles(projectDir, only).map((main) => [main, recordedReferences(main)]));
    const removed = super.remove(projectDir, only);
    for (const main of removed) {
      const folder = path.dirname(main);
      for (const ref of references.get(main) ?? []) deleteReference(path.join(folder, ref), folder);
      if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
    }
    const dir = this.dir(projectDir);
    if (removed.length > 0 && existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
    return removed;
  }

  /** The gaps of the SKILL.md files, then of tmb's reference files in each folder that is tmb's: missing, different, in the way, or no longer the skill's. */
  override gaps(projectDir: string, skills: readonly Skill[]): string[] {
    const gaps = super.gaps(projectDir, skills);
    for (const skill of skills) {
      const main = this.filePath(projectDir, skill.name);
      if (!existsSync(main) || !isTmbFile(main)) continue;
      const folder = path.dirname(main);
      const owned = new Set(this.ownedReferences(projectDir, skill));
      for (const reference of skill.references ?? []) {
        const file = path.join(folder, reference.path);
        const relative = path.relative(projectDir, file);
        if (!owned.has(reference.path)) gaps.push(`${relative} is not tmb's, so the ${skill.name} skill's reference file is not written; tmb leaves it alone`);
        else if (!existsSync(file)) gaps.push(`${relative} is missing: the ${skill.name} skill's reference file is not written`);
        else if (readFileSync(file, "utf8") !== reference.text) gaps.push(`${relative} is not this version's reference file of the ${skill.name} skill`);
      }
      const shipped = new Set((skill.references ?? []).map((reference) => reference.path));
      for (const ref of recordedReferences(main)) {
        const file = path.join(folder, ref);
        if (!shipped.has(ref) && existsSync(file)) gaps.push(`${path.relative(projectDir, file)} is tmb's reference file of the ${skill.name} skill, which this version no longer has`);
      }
    }
    return gaps;
  }

  protected override textOf(projectDir: string): (skill: Skill) => string {
    return (skill) => skillFileText(skill, this.ownedReferences(projectDir, skill));
  }

  protected override isOurs(file: string): boolean {
    return isTmbFile(file);
  }

  /** The skill file in each folder under the skills folder that tmb marked as its own. */
  protected override ownedFiles(projectDir: string, only: (file: string) => boolean): string[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name, FILES.skillFile))
      .filter((file) => existsSync(file) && isTmbFile(file))
      .sort()
      .filter(only);
  }

  /** The skill's reference files tmb owns: each one its SKILL.md says tmb wrote, or that no file is in the way of yet. */
  private ownedReferences(projectDir: string, skill: Skill): string[] {
    const main = this.filePath(projectDir, skill.name);
    const recorded = new Set(recordedReferences(main));
    return (skill.references ?? []).map((reference) => reference.path).filter((ref) => recorded.has(ref) || !existsSync(path.join(path.dirname(main), ref)));
  }

  /** Writes the reference files tmb owns beside the SKILL.md and deletes those tmb wrote that the skill no longer has; whether anything changed. */
  private writeReferences(projectDir: string, skill: Skill, recorded: readonly string[], owned: readonly string[]): boolean {
    const folder = path.dirname(this.filePath(projectDir, skill.name));
    const shipped = new Map((skill.references ?? []).map((reference) => [reference.path, reference.text]));
    let changed = false;
    for (const ref of owned) {
      const file = path.join(folder, ref);
      const text = shipped.get(ref)!;
      if (existsSync(file) && readFileSync(file, "utf8") === text) continue;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      changed = true;
    }
    for (const ref of recorded) {
      if (!shipped.has(ref) && deleteReference(path.join(folder, ref), folder)) changed = true;
    }
    return changed;
  }
}
