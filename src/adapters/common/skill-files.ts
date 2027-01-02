// A host reads a project's skills from <skills folder>/<name>/SKILL.md, with the skill's reference
// files beside it, as each host tmb writes skills for does. tmb writes one folder per skill of its own and marks its SKILL.md as its own. A
// reference file carries no marker, so the marked SKILL.md names, on a comment line of its frontmatter,
// the reference files tmb wrote beside it: those, and no other file in the folder, are tmb's. tmb never
// touches a file it did not write, and leaves the folder while any other file or folder is in it. A SKILL.md
// the Human edited since tmb wrote it is kept, and so are its reference files, until they delete it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Skill } from "../../engine/index.ts";
import { KEPT_GAP_END, MarkedFiles, type MarkedFilesResult } from "./marked-files.ts";
import { shown } from "./record.ts";
import type { TmbMark } from "./tmb-mark.ts";

/** Where a host reads skills and how it knows tmb's: the skills folder from the project, the skill file's name, and tmb's mark. */
export type SkillFilesSpec = { readonly skillsDir: string; readonly skillFile: string; readonly mark: TmbMark };

/** Opens the frontmatter line that names the reference files tmb wrote beside the SKILL.md, as a JSON list of their paths. */
const REFERENCES_LINE = "# tmb wrote these files beside this one: ";

const FORMER_REVIEWS = ["tmb-code-review", "tmb-doc-review", "tmb-system-review"];

// The retired doc skill recorded paths but no checksums. Only delete known shipped bytes.
const DOC_REVIEW_HASHES = new Map([
  ["references/audit.md", "0a4f3ab438fe36ca6aaf971da74d91918be8a6bc03d8b05174e489cc4b00cdcd"],
  ["references/models.md", "60d507ce0bc0dc675b1b339e4ae9165d002e74c7ec6d64981ec21fa447c3769d"],
  ["references/toolchain.md", "733274618e4af79555d48bab6c3a318ac63a6d8e9fdd7325a639a81776674f82"],
]);

const FORMER_IMPROVEMENT = "tmb-self-improving";
const IMPROVEMENT_HASHES = new Map([
  ["references/code-review.md", "cde29d94e73a6319f9f12eb6f0d70863d154f0c87aa30dbd076a0de2f5d13569"],
  ["references/tests.md", "29b361c8dbf7e796d4bc5b59f5bc269d2f50bfd44274fccb1a79dcc926afca07"],
]);

const RETIRED_CREATOR = "tmb-skill-creator";
const CREATOR_REPLACEMENT = "tmb-prompt-engineering";

// Bytes installed by tmb-dev 0.1.0-dev.757.gh1450 (c51c4ed6), including its program name in commands.
const RELEASED_CREATOR_REFERENCE_HASHES = new Map([
  ["references/checklist.md", "d69b133841f579c6e14d0968f6ff50022cc1a52c46b882160d596e163c584652"],
  ["references/evaluation.md", "7dfb8b23eeff5202c79ec18baa332dfcc959dea2d37d10012e2646502e0a339b"],
  ["references/patterns.md", "52704b4ce05131f47e12197c85e32ff1bd1aafb455056bd43da52e467a871a51"],
  ["references/templates.md", "f5546abe739309329ca04f9dbcb162f3109236bf2b18332b22fde75fd74f1d15"],
]);

const RETIRED_HASHES = new Map([
  [RETIRED_CREATOR, RELEASED_CREATOR_REFERENCE_HASHES],
  ["tmb-doc-review", DOC_REVIEW_HASHES],
  [FORMER_IMPROVEMENT, IMPROVEMENT_HASHES],
]);

/**
 * The skill's frontmatter fields in the Agent Skills spec's order (https://agentskills.io/specification):
 * name, description, then the optional fields it has. Values and metadata keys are JSON strings, which
 * YAML reads as quoted scalars; metadata's entries sit indented under it.
 */
function headerLines(skill: Skill): string[] {
  const field = (key: string, value: string | undefined) => (value === undefined ? [] : [`${key}: ${JSON.stringify(value)}`]);
  const metadata = skill.metadata === undefined ? [] : ["metadata:", ...Object.entries(skill.metadata).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`)];
  return [
    ...field("name", skill.name),
    ...field("description", skill.description),
    ...field("license", skill.license),
    ...field("compatibility", skill.compatibility),
    ...metadata,
    ...field("allowed-tools", skill.allowedTools),
  ];
}

/**
 * The skill as a skill file under `mark`, whose opening must be the frontmatter's `---`, its header fields as
 * `headerLines` writes them. `references` are the reference files tmb writes beside it, by default all the
 * skill's; a skill with none has no line for them.
 */
export function markedSkillFileText(mark: TmbMark, skill: Skill, references: readonly string[] = (skill.references ?? []).map((reference) => reference.path)): string {
  const recorded = references.length > 0 ? [`${REFERENCES_LINE}${JSON.stringify([...references].sort())}`] : [];
  return mark.withChecksum([...mark.head, ...recorded, ...headerLines(skill), "---", "", skill.prompt.trimEnd(), ""].join("\n"));
}

/**
 * Whether `ref` is a plain relative path inside a skill's folder: `/`-separated, with no backslash, colon,
 * empty part, `.` or `..`, and no part that is SKILL.md in any case, which on a case-insensitive disk
 * is the skill file itself (trustmybot/tmb#559).
 */
function isPlainReference(ref: unknown, skillFileName: string): ref is string {
  const skillFile = skillFileName.toLowerCase();
  return (
    typeof ref === "string" &&
    !/[\\:]/.test(ref) &&
    !path.isAbsolute(ref) &&
    ref.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== skillFile)
  );
}

/**
 * What is at `ref` in the skill's `folder`, found without following a symlink: "file" for a plain file,
 * "missing" when some part is absent, and "unsafe" when the folder or any part is a symlink, a part
 * above the last is not a folder, or the last is not a plain file. tmb writes or deletes a reference
 * file only where this is not "unsafe", so no path reaches outside the folder.
 */
function referenceState(folder: string, ref: string, skillFile: string): "file" | "missing" | "unsafe" {
  if (!isPlainReference(ref, skillFile)) return "unsafe";
  const top = lstatSync(folder, { throwIfNoEntry: false });
  if (top === undefined) return "missing";
  if (!top.isDirectory()) return "unsafe";
  const parts = ref.split("/");
  let current = folder;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat === undefined) return "missing";
    if (stat.isSymbolicLink()) return "unsafe";
    if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) return "unsafe";
  }
  return "file";
}

/** The reference files a SKILL.md tmb marked says tmb wrote beside it; none when the file is missing or not tmb's. A path that is not plain inside the folder is never tmb's. */
function recordedReferences(main: string, mark: TmbMark): string[] {
  if (!existsSync(main) || !mark.isOurs(main)) return [];
  const lines = readFileSync(main, "utf8").replace(/\r\n/g, "\n").split("\n");
  const end = lines.indexOf("---", 1);
  const line = lines.slice(1, end === -1 ? 0 : end).find((candidate) => candidate.startsWith(REFERENCES_LINE));
  if (line === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(line.slice(REFERENCES_LINE.length));
    const skillFile = path.basename(main);
    return Array.isArray(parsed) ? parsed.filter((ref): ref is string => isPlainReference(ref, skillFile)) : [];
  } catch {
    return [];
  }
}

function matchesRelease(file: string, hash: string | undefined): boolean {
  return hash !== undefined && createHash("sha256").update(readFileSync(file)).digest("hex") === hash;
}

/** Deletes `ref` in the skill's `folder` when it is a plain file reached through no symlink, and each folder above it that it leaves empty, up to `folder`, which stays; whether it deleted it. */
function deleteReference(folder: string, ref: string, skillFile: string, knownHashes?: ReadonlyMap<string, string>): boolean {
  if (referenceState(folder, ref, skillFile) !== "file") return false;
  const file = path.join(folder, ref);
  if (knownHashes !== undefined && !matchesRelease(file, knownHashes.get(ref))) return false;
  rmSync(file);
  for (let dir = path.dirname(file); dir !== folder && dir.startsWith(folder + path.sep); dir = path.dirname(dir)) {
    if (readdirSync(dir).length > 0) break;
    rmdirSync(dir);
  }
  return true;
}

/** tmb's skill files in the host's skills folder of the project. */
export class SkillFiles extends MarkedFiles<Skill> {
  constructor(private readonly spec: SkillFilesSpec) {
    super("skill");
  }

  dir(projectDir: string): string {
    return path.join(projectDir, this.spec.skillsDir);
  }

  filePath(projectDir: string, skillName: string): string {
    return path.join(this.dir(projectDir), skillName, this.spec.skillFile);
  }

  /** Whether tmb wrote the file: its frontmatter opens with tmb's marker. */
  isTmbFile(file: string): boolean {
    return this.spec.mark.isOurs(file);
  }

  /** The skill as this host's skill file, with the reference files tmb writes beside it, by default all the skill's. */
  fileText(skill: Skill, references?: readonly string[]): string {
    return markedSkillFileText(this.spec.mark, skill, references);
  }

  private recorded(main: string): string[] {
    return recordedReferences(main, this.spec.mark);
  }

  private stateOf(folder: string, ref: string): "file" | "missing" | "unsafe" {
    return referenceState(folder, ref, this.spec.skillFile);
  }

  /**
   * Writes each skill's SKILL.md, then the reference files tmb owns in each folder that is tmb's, and
   * removes the reference files tmb wrote earlier that the skill no longer has; a skill whose reference
   * files changed counts as written. A skill whose SKILL.md was kept as edited keeps its reference files as they are.
   */
  override write(projectDir: string, skills: readonly Skill[]): MarkedFilesResult {
    const before = new Map(skills.map((skill) => [skill.name, { recorded: this.recorded(this.filePath(projectDir, skill.name)), owned: this.ownedReferences(projectDir, skill) }]));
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

  /** Each SKILL.md tmb marked as its own, then the reference files it records that are there. Reads only. */
  override owned(projectDir: string): string[] {
    return super.owned(projectDir).flatMap((main) => {
      const folder = path.dirname(main);
      return [main, ...this.recorded(main).filter((ref) => this.stateOf(folder, ref) === "file").map((ref) => path.join(folder, ref))];
    });
  }

  /** Deletes each SKILL.md tmb marked, or those `only` keeps, with the reference files it names; a folder goes once it is empty, and the skills folder too. */
  override remove(projectDir: string, only: (file: string) => boolean = () => true): string[] {
    return this.removeSkills(projectDir, only, false);
  }

  override setUp(projectDir: string, skills: readonly Skill[]): string[] {
    const former = this.filePath(projectDir, FORMER_IMPROVEMENT);
    const migrating = skills.some(({ name }) => name === "tmb-self-improvement") && existsSync(former);
    const lines = super.setUp(projectDir, skills);
    if (migrating && !existsSync(former)) {
      for (const ref of this.keptReferences(projectDir, FORMER_IMPROVEMENT)) {
        lines.push(`${shown(projectDir, path.join(path.dirname(former), ref))} was kept during the self-improvement upgrade.`);
      }
    }
    return lines;
  }

  formerCreatorFile(projectDir: string): string | undefined {
    const former = this.filePath(projectDir, RETIRED_CREATOR);
    if (!lstatSync(path.dirname(former), { throwIfNoEntry: false })?.isDirectory()) return undefined;
    if (!lstatSync(former, { throwIfNoEntry: false })?.isFile()) return undefined;
    const replacement = this.filePath(projectDir, CREATOR_REPLACEMENT);
    if (existsSync(replacement) && !this.isOurs(replacement) && this.isOurs(former)) return former;
    return undefined;
  }

  /** A customized reference can outlive its retired SKILL.md. Predict deletion only for recorded, shipped bytes. */
  keptReferences(projectDir: string, name: string): string[] {
    const hashes = RETIRED_HASHES.get(name);
    if (!hashes) return [];
    const main = this.filePath(projectDir, name);
    const folder = path.dirname(main);
    const refs = [...hashes.keys()].filter((ref) => this.stateOf(folder, ref) !== "missing");
    if (!refs.length || !lstatSync(main, { throwIfNoEntry: false })?.isFile()) return refs;
    const recorded = this.recorded(main);
    return refs.filter((ref) => this.stateOf(folder, ref) === "unsafe" || !recorded.includes(ref) || !matchesRelease(path.join(folder, ref), hashes.get(ref)));
  }

  private replacementBlocked(projectDir: string, skill: Skill): boolean {
    const replacement = this.filePath(projectDir, skill.name);
    try {
      const folder = lstatSync(path.dirname(replacement), { throwIfNoEntry: false });
      if (!folder) return false;
      if (folder.isDirectory()) {
        const main = lstatSync(replacement, { throwIfNoEntry: false });
        if ((!main || (main.isFile() && this.isOurs(replacement) && !this.isEdited(replacement))) &&
            this.ownedReferences(projectDir, skill).length === (skill.references?.length ?? 0)) return false;
      }
    } catch {
      // An unreadable replacement is a collision.
    }
    return true;
  }

  /** Undefined for a normal install. On a collision only unedited shipped procedures can stand in for the Reviewer. */
  reviewFallback(projectDir: string, review: Skill): string[] | undefined {
    if (!this.replacementBlocked(projectDir, review)) return undefined;
    return FORMER_REVIEWS.filter((name) => {
      const file = this.filePath(projectDir, name);
      try {
        return lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory() &&
          lstatSync(file, { throwIfNoEntry: false })?.isFile() && this.isOurs(file) && !this.isEdited(file);
      } catch {
        return false;
      }
    });
  }

  /** Before setup, predict a retained path, null to preserve the name without a usable path, or undefined to migrate. */
  formerSkillFile(projectDir: string, name: string, skill: Skill): string | null | undefined {
    if (name !== FORMER_IMPROVEMENT && !FORMER_REVIEWS.includes(name)) return undefined;
    const former = this.filePath(projectDir, name);
    const folder = lstatSync(path.dirname(former), { throwIfNoEntry: false });
    const main = folder?.isDirectory() && lstatSync(former, { throwIfNoEntry: false });
    if (!main || !main.isFile()) {
      if (name === FORMER_IMPROVEMENT && (main || folder?.isSymbolicLink() || this.replacementBlocked(projectDir, skill))) return null;
      return undefined;
    }
    if (!this.isOurs(former) || this.isEdited(former)) return former;
    return this.replacementBlocked(projectDir, skill) ? former : undefined;
  }

  protected override keptRetiredFiles(projectDir: string, skills: readonly Skill[]): readonly string[] {
    const kept: string[] = [];
    if (skills.some(({ name }) => name === CREATOR_REPLACEMENT)) {
      const former = this.formerCreatorFile(projectDir);
      if (former !== undefined) kept.push(former);
    }
    for (const skill of skills) {
      const names = skill.name === "tmb-review" ? FORMER_REVIEWS : skill.name === "tmb-self-improvement" ? [FORMER_IMPROVEMENT] : [];
      for (const name of names) {
        const file = this.formerSkillFile(projectDir, name, skill);
        // Let MarkedFiles report edited files through editedGone.
        if (file && this.isOurs(file) && !this.isEdited(file)) kept.push(file);
      }
    }
    return kept;
  }

  protected override removeRetired(projectDir: string, only: (file: string) => boolean): string[] {
    return this.removeSkills(projectDir, only, true);
  }

  private removeSkills(projectDir: string, only: (file: string) => boolean, retiring: boolean): string[] {
    const references = new Map(this.ownedFiles(projectDir, only).map((main) => [main, this.recorded(main)]));
    const removed = super.remove(projectDir, only);
    for (const main of removed) {
      const folder = path.dirname(main);
      const name = path.basename(folder);
      const knownHashes = retiring ? RETIRED_HASHES.get(name) : undefined;
      for (const ref of references.get(main) ?? []) deleteReference(folder, ref, this.spec.skillFile, knownHashes);
      if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
    }
    const dir = this.dir(projectDir);
    if (removed.length > 0 && existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
    return removed;
  }

  /** The gaps of the SKILL.md files, then of tmb's reference files in each folder that is tmb's and not kept as edited: missing, different, in the way, or no longer the skill's. */
  override gaps(projectDir: string, skills: readonly Skill[]): string[] {
    const gaps = super.gaps(projectDir, skills);
    for (const skill of skills) {
      const main = this.filePath(projectDir, skill.name);
      if (!existsSync(main) || !this.isOurs(main) || this.isEdited(main)) continue;
      const folder = path.dirname(main);
      const owned = new Set(this.ownedReferences(projectDir, skill));
      for (const reference of skill.references ?? []) {
        const file = path.join(folder, reference.path);
        const relative = path.relative(projectDir, file);
        if (!owned.has(reference.path)) gaps.push(`${relative} is not tmb's, so the ${skill.name} skill's reference file is not written${KEPT_GAP_END}`);
        else if (!existsSync(file)) gaps.push(`${relative} is missing: the ${skill.name} skill's reference file is not written`);
        else if (readFileSync(file, "utf8") !== reference.text) gaps.push(`${relative} is not this version's reference file of the ${skill.name} skill`);
      }
      const shipped = new Set((skill.references ?? []).map((reference) => reference.path));
      for (const ref of this.recorded(main)) {
        const file = path.join(folder, ref);
        if (!shipped.has(ref) && this.stateOf(folder, ref) === "file") gaps.push(`${path.relative(projectDir, file)} is tmb's reference file of the ${skill.name} skill, which this version no longer has`);
      }
    }
    return gaps;
  }

  protected override textOf(projectDir: string): (skill: Skill) => string {
    return (skill) => this.fileText(skill, this.ownedReferences(projectDir, skill));
  }

  protected override isOurs(file: string): boolean {
    return this.spec.mark.isOurs(file);
  }

  protected override isEdited(file: string): boolean {
    return this.spec.mark.isEdited(file);
  }

  /** The name of each folder under the skills folder, whoever wrote it, sorted; none when there is no skills folder. */
  folderNames(projectDir: string): string[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  /** The skill file in each folder under the skills folder that tmb marked as its own. */
  protected override ownedFiles(projectDir: string, only: (file: string) => boolean): string[] {
    const dir = this.dir(projectDir);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name, this.spec.skillFile))
      .filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() && this.isOurs(file))
      .sort()
      .filter(only);
  }

  /** The skill's reference files tmb owns: each one its SKILL.md says tmb wrote, or that nothing is in the way of yet; never one reached through a symlink, dangling or not. */
  private ownedReferences(projectDir: string, skill: Skill): string[] {
    const main = this.filePath(projectDir, skill.name);
    const folder = path.dirname(main);
    const recorded = new Set(this.recorded(main));
    return (skill.references ?? [])
      .map((reference) => reference.path)
      .filter((ref) => {
        const state = this.stateOf(folder, ref);
        return state === "missing" || (state === "file" && recorded.has(ref));
      });
  }

  /** Writes the reference files tmb owns beside the SKILL.md and deletes those tmb wrote that the skill no longer has; whether anything changed. */
  private writeReferences(projectDir: string, skill: Skill, recorded: readonly string[], owned: readonly string[]): boolean {
    const folder = path.dirname(this.filePath(projectDir, skill.name));
    const shipped = new Map((skill.references ?? []).map((reference) => [reference.path, reference.text]));
    let changed = false;
    for (const ref of owned) {
      const state = this.stateOf(folder, ref);
      if (state === "unsafe") continue;
      const file = path.join(folder, ref);
      const text = shipped.get(ref)!;
      if (state === "file" && readFileSync(file, "utf8") === text) continue;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      changed = true;
    }
    for (const ref of recorded) {
      if (!shipped.has(ref) && deleteReference(folder, ref, this.spec.skillFile)) changed = true;
    }
    return changed;
  }
}
