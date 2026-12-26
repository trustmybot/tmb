// `tmb skill restore`: each installed skill copied into the folders of the project's hosts that lack it,
// as after a host is added. It copies only files the user approved, from a copy that still hashes to
// the recorded hash, so it asks no yes, and it changes no folder that is there.
import { type Actor, type Store, ValueError } from "../record/index.ts";
import { brokenDetail, heldFolders, PROJECT_SKILL_SOURCE, recordInstalled, sha256Of, shownSource, undecidedFolders, withAttachment, withFolders } from "./project-skills.ts";
import { copyFolder, hashOnDisk, isFile, isThere, placeCopies, type ProjectSkillHost, skillTargets } from "./skill-copies.ts";

/** How the detail of a row marked broken for its missing skill file opens, in this build and older ones. */
export const MISSING_DETAIL = "its skill file ";

/** What a restore did; folders are from the project, with `/` separators. */
export type SkillRestoreResult = {
  /** Skills copied, and whether a row broken for its missing file is installed again. */
  restored: { name: string; copied: string[]; reinstalled: boolean }[];
  /** Folders there with other files than the approved ones, or without their skill file, left as they are. */
  left: { name: string; folder: string }[];
  /** Skills not copied: no hash was recorded, no copy has the approved files, nothing tells which of `folders` is the skill's copy, or the copying failed with `error`. */
  unrestorable: { name: string; source: string | null; reason: "no_hash" | "no_intact_copy" | "undecided" | "failed"; folders?: string[]; error?: string }[];
};

/**
 * Copies each installed skill into each folder of `hosts` that lacks it, and records the copy. A skill
 * marked broken only because its file was missing is installed again once a host's folder holds its
 * approved files. One that fails is named and leaves nothing behind; the others go on.
 */
export function restoreSkills(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, actor: Actor): SkillRestoreResult {
  const result: SkillRestoreResult = { restored: [], left: [], unrestorable: [] };
  for (const row of store.listExtensions({ kind: "skill" })) {
    const missing = row.state === "broken" && brokenDetail(store, row.id)?.startsWith(MISSING_DETAIL) === true;
    if (row.state !== "installed" && !missing) continue;
    const { name } = row;
    const approved = sha256Of(row);
    const targets = skillTargets(hosts, projectDir, name);
    const undecided = undecidedFolders(row, targets);
    if (undecided.length > 0) {
      result.unrestorable.push({ name, source: shownSource(row), reason: "undecided", folders: undecided });
      continue;
    }
    const lacking = targets.filter(({ folder }) => !isThere(folder));
    const there = targets.filter(({ folder }) => isThere(folder));
    const intact = there.filter(({ folder }) => approved !== null && hashOnDisk(folder) === approved);
    // With no hash, only a folder without its skill file is known not to hold the skill.
    const left = there.filter((target) => !intact.includes(target) && (approved !== null || !isFile(target.file)));
    result.left.push(...left.map(({ relative }) => ({ name, folder: relative })));
    if (lacking.length === 0 && (!missing || (left.length > 0 && intact.length === 0))) continue;

    const refuse = (reason: "no_hash" | "no_intact_copy" | "failed", error?: string) => result.unrestorable.push({ name, source: shownSource(row), reason, ...(error === undefined ? {} : { error }) });
    if (approved === null) {
      refuse("no_hash");
      continue;
    }
    const holding = heldFolders(row, targets);
    const from = [...intact.map(({ folder }) => folder), ...holding.map((relative) => copyFolder(projectDir, relative))].find((folder) => hashOnDisk(folder) === approved);
    if (from === undefined) {
      refuse("no_intact_copy");
      continue;
    }
    const copied = lacking.map(({ relative }) => relative);
    const attachments = withAttachment(row, { copies: withFolders(holding, copied) });
    try {
      placeCopies({ projectDir, from, hash: approved, add: lacking.map(({ folder }) => folder), joined: holding.map((relative) => copyFolder(projectDir, relative)).filter(isThere), keepOutOfGit: row.source !== PROJECT_SKILL_SOURCE }, () => recordInstalled(store, row, { name, source: row.source, attachments }, actor));
      result.restored.push({ name, copied, reinstalled: missing });
    } catch (error) {
      if (!(error instanceof ValueError)) throw error;
      refuse("failed", error.message);
    }
  }
  return result;
}
