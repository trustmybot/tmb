// A skill's draft (trustmybot/tmb#112): its folder in tmb's own folder, which no host reads and git does
// not show, so nothing loads it before the user approves it. A published skill's draft has an origin,
// kept in a file beside the folder so that it is no part of the skill's files or of their hash.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { ValueError } from "../record/index.ts";
import { shellWord } from "./project-skills.ts";
import { type PublishedSkillSource, type SkillOrigin, withPublishedSkill } from "./published-skills.ts";
import { copyFolder, isThere, placeCopies, type ProjectSkillHost } from "./skill-copies.ts";

/** The folder of the drafts from the project, with `/` separators; each is in a folder of its skill's name. */
export const SKILL_DRAFTS_DIR = `${PROJECT_DIR_NAME}/skills`;

export type SkillDraft = {
  name: string;
  /** The draft's folder from the project, with `/` separators. */
  relative: string;
  folder: string;
  /** Where a published skill came from; null for one written in the project. */
  origin: SkillOrigin | null;
};

const draftPath = (name: string) => `${SKILL_DRAFTS_DIR}/${name}`;
/** A skill's name holds no dot, so no draft's folder has this name. */
const originPath = (name: string) => `${draftPath(name)}.origin.json`;

function originOf(projectDir: string, name: string): SkillOrigin | null {
  const file = copyFolder(projectDir, originPath(name));
  if (!isThere(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    parsed = null;
  }
  const { url, path: folder, commit } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof url === "string" && typeof folder === "string" && typeof commit === "string") return { url, path: folder, commit };
  throw new ValueError(`${originPath(name)} does not say where the draft came from; delete it and ${draftPath(name)}, then make the draft again`);
}

/** The draft of the skill `name`; null when there is none. */
export function skillDraftOf(projectDir: string, name: string): SkillDraft | null {
  const relative = draftPath(name);
  const folder = copyFolder(projectDir, relative);
  return isThere(folder) ? { name, relative, folder, origin: originOf(projectDir, name) } : null;
}

/** Deletes a draft with its origin. */
export function deleteSkillDraft(projectDir: string, name: string): void {
  // The folder goes first: an origin left alone is no draft, a folder left alone would be one of the project's own.
  rmSync(copyFolder(projectDir, draftPath(name)), { recursive: true, force: true });
  rmSync(copyFolder(projectDir, originPath(name)), { force: true });
}

/**
 * Makes a draft of the published skill at `from`, in a folder of the skill's own name, with its origin.
 * Records nothing. Refuses a draft that is there already and what a vet refuses, and leaves nothing behind.
 */
export function draftPublishedSkill(hosts: readonly ProjectSkillHost[], projectDir: string, from: PublishedSkillSource): SkillDraft {
  return withPublishedSkill(hosts, from, ({ name, dir }, origin) => {
    const relative = draftPath(name);
    const folder = copyFolder(projectDir, relative);
    if (isThere(folder)) {
      throw new ValueError(`there is a draft of ${name} already in ${relative}; install it, or discard it with \`rm -rf ${shellWord(relative)} ${shellWord(originPath(name))}\`, then make the draft again`);
    }
    const file = copyFolder(projectDir, originPath(name));
    mkdirSync(path.dirname(file), { recursive: true });
    // Written first, so a draft cut short is never taken for a skill written in the project.
    writeFileSync(file, `${JSON.stringify(origin, null, 2)}\n`);
    try {
      placeCopies({ projectDir, from: dir, add: [folder], keepOutOfGit: false }, () => {});
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
    return { name, relative, folder, origin };
  });
}
