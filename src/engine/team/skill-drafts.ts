// A skill's draft (trustmybot/tmb#112): its folder in tmb's own folder, which no host reads and git does
// not show, so nothing loads it before the user approves it. A published skill's draft has an origin,
// kept in a file beside the folder so that it is no part of the skill's files or of their hash.
import { lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME, runningName } from "../platform/index.ts";
import { type Store, ValueError } from "../record/index.ts";
import { heldFolders, sha256Of, shellWord, shownSource, skillInForce, skillNameOf, withFolders } from "./project-skills.ts";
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
/** A skill's name holds no dot, so no draft's folder has this name. */
const originPath = (name: string) => `${draftPath(name)}.origin.json`;

/** Which folder an origin was written for, so that one left behind is not taken for a folder made later under the same name. */
type FolderIdentity = { inode: number; born?: number };

function identityOf(folder: string): FolderIdentity {
  const { ino, birthtimeMs, ctimeMs } = statSync(folder);
  // A file system that keeps no time of birth gives the last change in its place, which an edit moves.
  return { inode: ino, ...(birthtimeMs > 0 && birthtimeMs !== ctimeMs ? { born: birthtimeMs } : {}) };
}

function isSameFolder(folder: string, made: unknown): boolean {
  const { inode, born } = (made ?? {}) as Partial<Record<keyof FolderIdentity, unknown>>;
  const { ino, birthtimeMs } = lstatSync(folder);
  return inode === ino && (born === undefined || born === birthtimeMs);
}

function originOf(projectDir: string, name: string): SkillOrigin | null {
  const file = copyFolder(projectDir, originPath(name));
  if (!isThere(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    parsed = null;
  }
  const { url, path: folder, commit, folder: made } = (parsed ?? {}) as Record<string, unknown>;
  if (made !== undefined && !isSameFolder(copyFolder(projectDir, draftPath(name)), made)) {
    throw new ValueError(`${originPath(name)} is of an earlier draft, not of the folder ${draftPath(name)} that is there now; delete that file when the skill is written in the project, or delete both and make the draft again`);
  }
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

/** Copies the files of `from` into the draft folder of `name`, with its origin. Refuses a draft that is there, and leaves nothing behind when it fails. */
function makeDraft(projectDir: string, name: string, from: string, origin: SkillOrigin | null, hash?: string): SkillDraft {
  const relative = draftPath(name);
  const folder = copyFolder(projectDir, relative);
  if (isThere(folder)) {
    throw new ValueError(`there is a draft of ${name} already in ${relative}; install it, or discard it with \`rm -rf ${shellWord(relative)} ${shellWord(originPath(name))}\`, then make the draft again`);
  }
  const file = copyFolder(projectDir, originPath(name));
  mkdirSync(path.dirname(file), { recursive: true });
  const writeOrigin = (of?: FolderIdentity) => writeFileSync(file, `${JSON.stringify({ ...origin, ...(of === undefined ? {} : { folder: of }) }, null, 2)}\n`);
  // One left behind by a draft whose folder is gone says nothing of this one.
  rmSync(file, { force: true });
  // Written first, so a draft cut short is never taken for a skill written in the project.
  if (origin !== null) writeOrigin();
  try {
    placeCopies({ projectDir, from, add: [folder], keepOutOfGit: false, ...(hash === undefined ? {} : { hash }) }, () => {
      if (origin !== null) writeOrigin(identityOf(folder));
    });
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
