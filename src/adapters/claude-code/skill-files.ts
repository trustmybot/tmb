// Claude Code reads a project's skills from .claude/skills/<name>/SKILL.md, with the skill's reference
// files beside it. tmb writes one folder per skill of its own and marks its SKILL.md as its own; a
// folder whose SKILL.md tmb marked is tmb's whole, so its reference files go with it. tmb never
// touches a skill file it did not write.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Skill } from "../../engine/index.ts";
import { MarkedFiles, type MarkedFilesResult } from "../common/marked-files.ts";
import { FILES, MARKERS } from "./host.ts";
import { isTmbFile } from "./role-files.ts";

/** The skill as a Claude Code skill file: frontmatter values as JSON strings, which YAML reads as quoted scalars. */
export function skillFileText(skill: Skill): string {
  return ["---", MARKERS.current, `name: ${JSON.stringify(skill.name)}`, `description: ${JSON.stringify(skill.description)}`, "---", "", skill.prompt.trimEnd(), ""].join("\n");
}

/** Every file under `dir`, by its path from `dir` with `/` between parts. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

/** Removes each empty folder under `dir`, deepest first; `dir` itself stays. */
function removeEmptyFolders(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(dir, entry.name);
    removeEmptyFolders(sub);
    if (readdirSync(sub).length === 0) rmdirSync(sub);
  }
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

  /** Writes each skill's SKILL.md, then the reference files of each skill whose folder is tmb's; a skill whose reference files changed counts as written. */
  override write(projectDir: string, skills: readonly Skill[]): MarkedFilesResult {
    const result = super.write(projectDir, skills);
    const changed = new Set(result.written);
    for (const skill of skills) {
      if (result.current.includes(skill.name) && this.writeReferences(projectDir, skill)) changed.add(skill.name);
      else if (result.written.includes(skill.name)) this.writeReferences(projectDir, skill);
    }
    return {
      ...result,
      written: skills.map((skill) => skill.name).filter((name) => changed.has(name)),
      current: result.current.filter((name) => !changed.has(name)),
    };
  }

  /** The gaps of the SKILL.md files, then of the reference files in each folder that is tmb's: missing, different or no longer the skill's. */
  override gaps(projectDir: string, skills: readonly Skill[]): string[] {
    const gaps = super.gaps(projectDir, skills);
    for (const skill of skills) {
      const main = this.filePath(projectDir, skill.name);
      if (!existsSync(main) || !isTmbFile(main)) continue;
      const folder = path.dirname(main);
      const wanted = new Map((skill.references ?? []).map((reference) => [reference.path, reference.text]));
      for (const [ref, text] of wanted) {
        const file = path.join(folder, ref);
        const relative = path.relative(projectDir, file);
        if (!existsSync(file)) gaps.push(`${relative} is missing: the ${skill.name} skill's reference file is not written`);
        else if (readFileSync(file, "utf8") !== text) gaps.push(`${relative} is not this version's reference file of the ${skill.name} skill`);
      }
      for (const ref of filesUnder(folder)) {
        if (ref !== FILES.skillFile && !wanted.has(ref)) gaps.push(`${path.relative(projectDir, path.join(folder, ref))} is in tmb's ${skill.name} skill folder but is no file of that skill`);
      }
    }
    return gaps;
  }

  protected override textOf(): (skill: Skill) => string {
    return skillFileText;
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

  /** Each removed skill's folder is tmb's, so what is left in it goes too; the skills folder goes when it is left empty. */
  protected override afterRemove(projectDir: string, removed: readonly string[]): void {
    for (const file of removed) rmSync(path.dirname(file), { recursive: true, force: true });
    const dir = this.dir(projectDir);
    if (removed.length > 0 && existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  }

  /** Writes the skill's reference files beside its SKILL.md and removes any other file in its folder; whether anything changed. */
  private writeReferences(projectDir: string, skill: Skill): boolean {
    const folder = path.dirname(this.filePath(projectDir, skill.name));
    const wanted = new Map((skill.references ?? []).map((reference) => [reference.path, reference.text]));
    let changed = false;
    for (const [ref, text] of wanted) {
      const file = path.join(folder, ref);
      if (existsSync(file) && readFileSync(file, "utf8") === text) continue;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      changed = true;
    }
    for (const ref of filesUnder(folder)) {
      if (ref === FILES.skillFile || wanted.has(ref)) continue;
      rmSync(path.join(folder, ref));
      changed = true;
    }
    removeEmptyFolders(folder);
    return changed;
  }
}
