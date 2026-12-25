// A skill's draft (trustmybot/tmb#112): its folder in tmb's own folder, which no host reads and git does
// not show, so nothing loads it before the user approves it. A published skill's draft has an origin,
// kept in a file beside the folder so that it is no part of the skill's files or of their hash.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME, runningName } from "../platform/index.ts";
import { type Store, ValueError } from "../record/index.ts";
import { heldFolders, moveAwayStep, sha256Of, shellWord, shownSource, skillInForce, skillNameOf, undecidedFolders, withFolders } from "./project-skills.ts";
import { draftCommandOf, type PublishedSkillSource, publishedSourceOf, type SkillOrigin, withPublishedSkill } from "./published-skills.ts";
import { copyFolder, hashOnDisk, isFile, isThere, placeCopies, type ProjectSkillHost, skillTargets } from "./skill-copies.ts";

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
/** The origin file of the draft `name`, from the project. A skill's name holds no dot, so no draft's folder has this name. */
export const originPath = (name: string) => `${draftPath(name)}.origin.json`;

/**
 * What the origin file beside the draft says, whatever the folder's inode or dates, which a copy or a
 * restored backup changes. One left behind counts for a folder written later under the name: the lines
 * before the yes name the origin and the file.
 */
function originOf(projectDir: string, name: string): SkillOrigin | null {
  const file = copyFolder(projectDir, originPath(name));
  if (!isThere(file)) return null;
  const text = readFileSync(file, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const { url, path: folder, commit } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof url === "string" && typeof folder === "string" && typeof commit === "string") return { url, path: folder, commit };
  throw new ValueError(`${originPath(name)} does not say where the draft came from; delete it and move ${draftPath(name)} away, make the draft again, then copy the fitted files back into it`);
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

/** Copies the files of `from` into the draft folder of `name`, with its origin. Refuses a draft or an origin file that is there, and leaves nothing behind when it fails. */
function makeDraft(projectDir: string, name: string, from: string, origin: SkillOrigin | null, hash?: string): SkillDraft {
  const relative = draftPath(name);
  const folder = copyFolder(projectDir, relative);
  if (isThere(folder)) {
    throw new ValueError(`there is a draft of ${name} already in ${relative}; install it, or discard it with \`rm -rf ${shellWord(relative)} ${shellWord(originPath(name))}\`, then make the draft again`);
  }
  const file = copyFolder(projectDir, originPath(name));
  if (isThere(file)) throw new ValueError(`${originPath(name)} is there without its draft folder ${relative}; put the folder back if you moved it, or delete ${originPath(name)}, then make the draft again`);
  mkdirSync(path.dirname(file), { recursive: true });
  // Written first, so a draft cut short is never taken for a skill written in the project.
  if (origin !== null) writeFileSync(file, `${JSON.stringify(origin, null, 2)}\n`);
  try {
    placeCopies({ projectDir, from, add: [folder], keepOutOfGit: false, ...(hash === undefined ? {} : { hash }) }, () => {});
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
  return { name, relative, folder, origin };
}

/**
 * Makes a draft of the published skill at `from`, in a folder of the skill's own name, with its origin.
 * Records nothing. Refuses a draft that is there already and what a vet refuses, and leaves nothing behind.
 */
export function draftPublishedSkill(hosts: readonly ProjectSkillHost[], projectDir: string, from: PublishedSkillSource): SkillDraft {
  return withPublishedSkill(hosts, from, ({ name, dir }, origin) => makeDraft(projectDir, name, dir, origin));
}

/**
 * Makes a draft of the installed skill `name` from a copy that has the approved files, with the origin
 * the record holds for a published one. Records nothing. Refuses a draft that is there already, and a
 * skill with no such copy, naming what settles it.
 */
export function draftInstalledSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string): SkillDraft {
  const skill = skillNameOf(name);
  const row = skillInForce(store, skill);
  if (row === undefined) throw new ValueError(`no project skill ${skill} is installed, so there is nothing to make a draft of; write a new skill in ${draftPath(skill)}, or make a draft of a published one with \`${runningName()} skill draft --from <git url> --commit <sha>\``);
  const approved = sha256Of(row);
  const origin = publishedSourceOf(shownSource(row) ?? "");
  const install = `\`${runningName()} skill install ${skill} --role <role>\``;
  if (approved === null) throw new ValueError(`an older tmb installed ${skill} and recorded no hash of its files, so no copy is known to be the approved one; the user runs ${install} once, which records it, then make the draft`);
  const targets = skillTargets(hosts, projectDir, skill);
  const undecided = undecidedFolders(row, targets);
  if (undecided.length > 0) throw new ValueError(`no copy of ${skill} is known to be the approved one; ${moveAwayStep(undecided)}, then the user runs ${install} to approve it, then make the draft`);
  const holding = heldFolders(row, targets);
  const from = withFolders(holding, targets.map(({ relative }) => relative)).map((relative) => copyFolder(projectDir, relative)).find((folder) => hashOnDisk(folder) === approved);
  if (from === undefined) {
    const edited = row.state === "installed" && targets.some(({ relative, file }) => holding.includes(relative) && isFile(file));
    const approve = edited ? [`the user runs ${install} to approve the edited copy, then make the draft`] : [];
    const again = origin === null ? (edited ? [] : [`write the skill in ${draftPath(skill)}, then the user runs ${install}`]) : [`make it from the source with \`${draftCommandOf(origin)}\`${edited ? " and move the edited copy away before the install" : ""}`];
    throw new ValueError(`no copy of ${skill} has the approved files; ${[...approve, ...again].join(", or ")}`);
  }
  return makeDraft(projectDir, skill, from, origin, approved);
}
