// The skills the main session of a role on another host is told to load (trustmybot/tmb#802): a subagent's host
// loads its role's skills, and nothing loads them for a main session.
import { existsSync } from "node:fs";
import { SKILLS } from "./skills.ts";

/** The file of the skill `name` in the project whose main folder is `projectDir`. */
type SkillFileOf = (projectDir: string, name: string) => string;

type ProjectSkillFiles = { file: SkillFileOf; hasMark: (text: string) => boolean };

const skillFiles = new Map<string, { file?: SkillFileOf; formerCreatorFile?: (projectDir: string) => string | undefined; projectFiles?: ProjectSkillFiles }>();

export const FORMER_CREATOR = "tmb-skill-creator";
const FORMER_CREATOR_WORD = /(?<![A-Za-z0-9_-])tmb-skill-creator(?![A-Za-z0-9_-])/u;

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

/** Every skill the role is to have: those it starts with, then tmb's own that its prompt names. */
function skillsNamed({ prompt, skills = [] }: { prompt: string; skills?: readonly string[] }): string[] {
  const words = promptWords(prompt);
  return [...new Set([...skills, ...SKILLS.map(({ name }) => name).filter((name) => words.has(name))])];
}

/** What a main session of `role` on `host` is told of its skills: which to load first, and each one's file where the host cannot find it itself; empty for a role with none. */
export function roleSkillsText(projectDir: string, host: string, role: { prompt: string; skills?: readonly string[] }): string {
  const first = role.skills ?? [];
  const load = first.length === 0 ? "" : ` Load ${first.length === 1 ? "the skill" : "the skills"} ${first.join(", ")} before you start.`;
  const fileOf = skillFiles.get(host)?.file;
  const files = fileOf === undefined ? [] : skillsNamed(role).map((name) => ({ name, file: fileOf(projectDir, name) })).filter(({ file }) => existsSync(file));
  const former = keptFormerCreatorFile(projectDir, host, role.prompt);
  if (former !== undefined && !files.some(({ name }) => name === FORMER_CREATOR)) files.push({ name: FORMER_CREATOR, file: former });
  if (files.length === 0) return load;
  const list = files.map(({ name, file }) => `- ${name}: ${file}`).join("\n");
  return `${load} Your list of skills may leave them out, as they are in the project's main folder. To load one, read its whole file with a shell command and follow it; reading it is allowed, and a link in it starts from that file's folder:\n${list}`;
}
