// The skills the main session of a role on another host is told to load (trustmybot/tmb#802): a subagent's host
// loads its role's skills, and nothing loads them for a main session.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { isFrontmatterEnd, SKILL_DESCRIPTION_MAX, SKILL_MAX_LINES } from "./skill-check.ts";
import { FORMER_SKILLS, type Skill, SKILLS } from "./skills.ts";

const HEADER_READ_BYTES = 8192;

function readFrontmatter(fd: number): string[] | undefined {
  const buffer = Buffer.alloc(HEADER_READ_BYTES);
  const decoder = new StringDecoder("utf8");
  const header: string[] = [];
  let pending = "";
  while (true) {
    const bytes = readSync(fd, buffer);
    const lines = bytes === 0 ? [decoder.end(), ""] : decoder.write(buffer.subarray(0, bytes)).split("\n");
    lines[0] = pending + lines[0];
    pending = lines.pop()!;
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (header.length === 0 && line.trim() !== "---") return undefined;
      header.push(line);
      if (header.length > 1 && isFrontmatterEnd(line)) return header;
      if (header.length === SKILL_MAX_LINES) return undefined;
    }
    if (bytes === 0) return undefined;
  }
}

export function skillHeader(root: string, file: string, name: string): { description: string; text: string } | undefined {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  let fd: number | undefined;
  try {
    if (realpathSync(file) !== file || !lstatSync(file).isFile()) return undefined;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile() || realpathSync(file) !== file) return undefined;
    const header = readFrontmatter(fd);
    if (header === undefined) return undefined;
    const parsed: unknown = Bun.YAML.parse(header.slice(1, -1).join("\n"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const fields = parsed as Record<string, unknown>;
    if (typeof fields.name !== "string" || fields.name.trim() !== name || typeof fields.description !== "string") return undefined;
    const description = fields.description.trim();
    if (description === "" || description.length > SKILL_DESCRIPTION_MAX) return undefined;
    return { description, text: header.join("\n") };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The file of the skill `name` in the project whose main folder is `projectDir`. */
type SkillFileOf = (projectDir: string, name: string) => string;

type ProjectSkillFiles = {
  file: SkillFileOf;
  hasMark: (text: string) => boolean;
  keptReferences?: (dir: string, name: string) => string[];
  reviewFallback?: (dir: string, review: Skill) => string[] | undefined;
  formerSkillFile?: (dir: string, name: string, skill: Skill) => string | null | undefined;
};

const skillFiles = new Map<string, { file?: SkillFileOf; formerCreatorFile?: (projectDir: string) => string | undefined; projectFiles?: ProjectSkillFiles }>();

export const FORMER_CREATOR = "tmb-skill-creator";
const FORMER_CREATOR_WORD = /(?<![A-Za-z0-9_-])tmb-skill-creator(?![A-Za-z0-9_-])/u;

export function unescapeMarkdown(value: string): string {
  return value.replace(/\\([!-/:-@[-\x60{-~])/gu, "$1");
}

/** Whole skill names mentioned in a role's prompt. */
function promptWords(prompt: string): Set<string> {
  return new Set(prompt.match(/[a-z0-9]+(?:-[a-z0-9]+)*/gu));
}

/**
 * Records where host `id` keeps a project's skills, for a host that looks for them in the folder it runs in alone,
 * so a session in a worktree has none of them. A host can also report the creator kept on a name collision.
 */
export function registerSkillFile(id: string, file: SkillFileOf | undefined, formerCreatorFile?: (projectDir: string) => string | undefined, projectFiles?: ProjectSkillFiles): void {
  skillFiles.set(id, { file, formerCreatorFile, projectFiles });
}

export function projectSkillFilesOf(): ReadonlyMap<string, ProjectSkillFiles> {
  const hosts = new Map<string, ProjectSkillFiles>();
  for (const [id, { projectFiles }] of skillFiles) {
    if (projectFiles !== undefined) hosts.set(id, projectFiles);
  }
  return hosts;
}

export function keptFormerCreatorFile(projectDir: string, host: string, prompt: string): string | undefined {
  if (!FORMER_CREATOR_WORD.test(prompt)) return undefined;
  return skillFiles.get(host)?.formerCreatorFile?.(projectDir);
}

const REVIEW = SKILLS.find((skill) => skill.name === "tmb-review")!;
const REVIEWER_SKILLS = ["tmb-code-review", "tmb-doc-review"];
export const REVIEW_CONFLICT = "Review skill conflict. Stop before reviewing or recording a verdict. Ask the planner to resolve the personal skill collision and rerun setup.";

export function reviewFallback(projectDir: string, host: string): string[] | undefined {
  return skillFiles.get(host)?.projectFiles?.reviewFallback?.(projectDir, REVIEW);
}

export function plannerReviewRoutes(projectDir: string, host: string, prompt: string): string {
  const shipped = reviewFallback(projectDir, host);
  if (!shipped) return prompt;
  return prompt.replace(/tmb-review \(references\/(doc|system)-review\.md\)/gu, (_, kind: string) => {
    const name = `tmb-${kind}-review`;
    return shipped.includes(name) ? name : "Review skill conflict. Stop and fix setup";
  });
}

/** A claimed session gets the original role body after its load instructions, so override its reference names explicitly. */
export function reviewerFallback(projectDir: string, host: string, role: { name?: string; prompt: string; skills?: readonly string[] }) {
  if (role.name !== "reviewer" || !role.skills?.includes(REVIEW.name)) return undefined;
  const shipped = reviewFallback(projectDir, host);
  if (!shipped) return undefined;
  const skills = REVIEWER_SKILLS.filter((name) => shipped.includes(name));
  const complete = skills.length === REVIEWER_SKILLS.length;
  const prompt = complete ? role.prompt
    .replace("tmb-review and read references/code-review.md", "tmb-code-review")
    .replaceAll("references/doc-review.md", "tmb-doc-review") : REVIEW_CONFLICT;
  const instruction = complete ? " Use tmb-code-review and tmb-doc-review in place of the unified skill and its code and doc references below." : " " + REVIEW_CONFLICT;
  return { skills, prompt, instruction };
}

export function keptReferences(projectDir: string, host: string, name: string): string[] {
  return skillFiles.get(host)?.projectFiles?.keptReferences?.(projectDir, name) ?? [];
}

export function keptSkillFiles(projectDir: string, host: string, prompt: string): Map<string, string | null> {
  const kept = new Map<string, string | null>();
  const files = skillFiles.get(host)?.projectFiles;
  if (!files?.formerSkillFile) return kept;
  for (const name of promptWords(prompt)) {
    const replacement = FORMER_SKILLS[name];
    if (replacement !== "tmb-review" && replacement !== "tmb-self-improvement") continue;
    const root = realpathSync(projectDir);
    const file = files.formerSkillFile(root, name, SKILLS.find((skill) => skill.name === replacement)!);
    // Setup can migrate a pristine copy, but a live role needs a file that exists today.
    if (file === undefined && (replacement !== "tmb-self-improvement" || existsSync(files.file(root, replacement)))) continue;
    const former = files.file(root, name);
    const header = skillHeader(root, former, name);
    if (file !== null && header && files.hasMark(header.text)) kept.set(name, former);
    // Preserve personal destinations without granting permission to load them.
    else if (file !== undefined) kept.set(name, null);
  }
  return kept;
}

/** Every skill the role is to have: those it starts with, then tmb's own that its prompt names. */
function skillsNamed({ prompt, skills = [] }: { prompt: string; skills?: readonly string[] }): string[] {
  const words = promptWords(prompt);
  return [...new Set([...skills, ...SKILLS.map(({ name }) => name).filter((name) => words.has(name))])];
}

/** What a main session of `role` on `host` is told of its skills: which to load first, and each one's file where the host cannot find it itself; empty for a role with none. */
export function roleSkillsText(projectDir: string, host: string, original: { name?: string; prompt: string; skills?: readonly string[] }): string {
  const fallback = reviewerFallback(projectDir, host, original);
  const role = fallback ?? original;
  const first = role.skills ?? [];
  const load = (fallback?.instruction ?? "") + (first.length === 0 ? "" : ` Load ${first.length === 1 ? "the skill" : "the skills"} ${first.join(", ")} before you start.`);
  const fileOf = skillFiles.get(host)?.file;
  const files = fileOf === undefined ? [] : skillsNamed(role).map((name) => ({ name, file: fileOf(projectDir, name) })).filter(({ file }) => existsSync(file));
  const former = keptFormerCreatorFile(projectDir, host, role.prompt);
  if (former !== undefined && !files.some(({ name }) => name === FORMER_CREATOR)) files.push({ name: FORMER_CREATOR, file: former });
  for (const [name, file] of keptSkillFiles(projectDir, host, unescapeMarkdown(role.prompt))) {
    if (file && !files.some((entry) => entry.name === name)) files.push({ name, file });
  }
  if (files.length === 0) return load;
  const list = files.map(({ name, file }) => `- ${name}: ${file}`).join("\n");
  return `${load} Your list of skills may leave them out, as they are in the project's main folder. To load one, read its whole file with a shell command and follow it; reading it is allowed, and a link in it starts from that file's folder:\n${list}`;
}
