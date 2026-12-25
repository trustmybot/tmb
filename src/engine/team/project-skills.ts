// A project skill (trustmybot/tmb#437): a skill the project writes in the folder its host reads
// project skills from, without tmb's mark, which the Human installs and attaches to roles with
// `tmb skill install` and removes with `tmb skill remove`. The record holds one `extensions` row
// per skill, kind skill and source `project`, whose attachments name its roles, approved file hash
// and copies. Where each folder is and what tmb's mark is are the hosts': the adapters answer both,
// so nothing here names a host.
// A published skill (published-skills.ts) shares these rows' rules: it is listed, attached to roles,
// restored, removed and held by name the same way, under its own source.
import { rmSync, statSync } from "node:fs";
import path from "node:path";
import { withoutCredentials } from "../platform/index.ts";
import { type Actor, type Extension, ROLES, type Store, ValueError } from "../record/index.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { copyFolder, dropExcludeLine, filesHash, hashOnDisk, isLink, isThere, placeCopies, type ProjectSkillHost, type SkillTarget, skillTargets } from "./skill-copies.ts";

/** The source an installed project skill is recorded under: written in the project, not published. */
export const PROJECT_SKILL_SOURCE = "project";

/**
 * A skill the project installed, as the record holds it: its name, its source (`project` for one
 * written in the project, `<url>#<path>@<sha>` for a published one), its state and its roles.
 */
export type ProjectSkill = { id: string; name: string; source: string | null; state: Extension["state"]; roles: string[] };

/** A copy `remove` left on disk: edited since it was approved, or in a folder the record does not hold. */
export type KeptSkillCopy = {
  /** The folder from the project, with `/` separators. */
  folder: string;
  reason: "edited" | "not_held";
  /** The command that deletes it. */
  delete: string;
};

/**
 * The outcome of a remove, `folders` being the copies it deleted, from the project: the row is
 * removed, or deleting `folder` failed and the row is broken.
 */
export type ProjectSkillRemoval =
  | { removed: true; folders: string[]; kept: KeptSkillCopy[] }
  | { removed: false; folder: string; folders: string[]; kept: KeptSkillCopy[]; error: string };

/** A word as a shell reads it back: quoted when it holds anything but plain characters. */
export function shellWord(word: string): string {
  return /^[\w./:@%+=,~-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** True when `name` is a valid skill name. */
export function isSkillName(name: string): boolean {
  return SKILL_NAME.test(name);
}

export function skillNameOf(name: string): string {
  if (!SKILL_NAME.test(name)) throw new ValueError(`a skill is named in lowercase letters, digits and single hyphens, as its folder is, got ${JSON.stringify(name)}`);
  return name;
}

/** The first attachment object of `extension`, or `{}` when it has none. */
function attachmentOf(extension: Extension): Record<string, unknown> {
  const [first] = extension.attachments;
  return typeof first === "object" && first !== null && !Array.isArray(first) ? (first as Record<string, unknown>) : {};
}

/** The roles an attachment list names; none for a row written some other way. */
function rolesOf(extension: Extension): string[] {
  const roles = attachmentOf(extension).roles;
  if (!Array.isArray(roles)) return [];
  return roles.filter((role): role is string => typeof role === "string");
}

/** The approved files' sha256 held on `extension`, or null for an older build's project skill. */
export function sha256Of(extension: Extension): string | null {
  const value = attachmentOf(extension).sha256;
  return typeof value === "string" && value !== "" ? value : null;
}

/** The folders tmb holds copies in, from the project, or null for an older build's row, which names none. */
function copiesOf(extension: Extension): string[] | null {
  const value = attachmentOf(extension).copies;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;
}

/**
 * The folders the record holds copies of `extension` in. An older build's row names none: it placed
 * one, for the first host set up. A host added since can come first, so a target with the approved
 * files, then one that is there at all, is taken before the first.
 */
export function heldFolders(extension: Extension, targets: readonly SkillTarget[]): string[] {
  const copies = copiesOf(extension);
  if (copies !== null) return copies;
  const there = targets.filter((target) => isThere(target.folder));
  const approved = sha256Of(extension);
  const placed = there.find((target) => approved !== null && hashOnDisk(target.folder) === approved) ?? there[0] ?? targets[0];
  return placed === undefined ? [] : [placed.relative];
}

/** `copies` with the folders of `more` added, each once. */
export const withFolders = (copies: readonly string[], more: readonly string[]): string[] => [...new Set([...copies, ...more])];

/** An extension's source with no credentials: a row an older tmb wrote may hold the address as it was typed. */
export const shownSource = ({ source }: Pick<Extension, "source">): string | null => (source === null ? null : withoutCredentials(source));

export function viewOf(extension: Extension): ProjectSkill {
  return { id: extension.id, name: extension.name, source: shownSource(extension), state: extension.state, roles: rolesOf(extension) };
}

/**
 * The attachments of `extension` with `patch` merged into its first attachment, keeping what else
 * its first attachment holds, such as a published skill's commit, hash and copies.
 */
export function withAttachment(extension: Extension, patch: Record<string, unknown>): unknown[] {
  return [{ ...attachmentOf(extension), ...patch }];
}

/**
 * The attachments of `extension` with its roles replaced by `roles`, keeping what else its first
 * attachment holds, such as a published skill's commit, hash and copies.
 */
export function withRoles(extension: Extension, roles: string[]): unknown[] {
  return withAttachment(extension, { roles });
}

/** The detail the newest marking as broken gave, from the row's history; null when it gave none. */
export function brokenDetail(store: Store, id: string): string | null {
  const marked = store
    .history(id)
    .filter((event) => event.data.state === "broken")
    .at(-1);
  const detail = marked?.data.detail;
  return typeof detail === "string" ? detail : null;
}

/** The skills the record holds that are not removed, written in the project or published, oldest first. */
export function listProjectSkills(store: Store): ProjectSkill[] {
  return store
    .listExtensions({ kind: "skill" })
    .filter((extension) => extension.state !== "removed")
    .map(viewOf);
}

/**
 * Refuses when a skill row in force from a source other than `source` holds `name`: a name is one
 * folder, so a second source would overwrite the first. The message names the holder.
 */
export function refuseHeldName(store: Store, name: string, source: string): void {
  const holder = store.listExtensions({ kind: "skill" }).find((extension) => extension.name === name && extension.state !== "removed" && extension.source !== source);
  if (holder === undefined) return;
  const held = holder.source === PROJECT_SKILL_SOURCE ? "a project skill" : `the published skill from ${shownSource(holder) ?? "(no source)"}`;
  throw new ValueError(`${name} is held already by ${held}; a name is one folder, so remove it first with \`skill remove ${name}\``);
}

/**
 * The names of the installed project skills attached to `role`, oldest first: the skills its agent
 * file lists besides its own. A skill removed, or broken by a failed remove, is on no role.
 */
export function projectSkillsOf(store: Store, role: string): string[] {
  return listProjectSkills(store)
    .filter((skill) => skill.state === "installed" && skill.roles.includes(role))
    .map((skill) => skill.name);
}

/**
 * Takes the deleted role `role` off every project skill attached to it, in the caller's transaction
 * when it runs in one. A skill left on no role stays installed, so the Human decides whether to
 * attach it again or remove it (docs/flows/4_EXTENDING.md, "Created agents").
 */
export function detachRoleFromProjectSkills(store: Store, role: string, actor: Actor): void {
  for (const skill of listProjectSkills(store)) {
    if (!skill.roles.includes(role)) continue;
    store.setExtensionAttachments(skill.id, withRoles(store.getExtension(skill.id)!, skill.roles.filter((each) => each !== role)), actor);
  }
}

/**
 * The roles a skill may be attached to, each once, in the order given: one tmb ships (planner,
 * worker, reviewer) or one the project created that is active. Refuses none, and any other name.
 */
export function attachableRoles(store: Store, roles: readonly string[]): string[] {
  if (roles.length === 0) throw new ValueError("a project skill is attached to one role or more, so none is left unused; name each with --role <role>");
  const known = [...ROLES, ...store.listRoles().map((role) => role.name)];
  const unknown = roles.filter((role) => !known.includes(role));
  if (unknown.length > 0) {
    throw new ValueError(`${unknown.map((role) => JSON.stringify(role)).join(", ")} ${unknown.length === 1 ? "is" : "are"} no role of this project; the roles are ${known.join(", ")}`);
  }
  return [...new Set(roles)];
}

/**
 * Installs the project skill `name` in each folder `hosts` read it from, attaches it to `roles`, and
 * returns its row; installed already, its roles are replaced. The approved files are those of the one
 * folder that holds the skill, of several that hold the same files, or of the one that differs from
 * the hash approved before, whose unedited copies then make way. Any other disagreement, a folder with
 * other files that the record does not hold, tmb's mark and an unknown role are refused, with nothing
 * recorded and every folder made here taken back.
 */
export function installProjectSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[], actor: Actor): ProjectSkill {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  const targets = skillTargets(hosts, projectDir, skill);
  const row = store.findExtension("skill", skill, PROJECT_SKILL_SOURCE);
  const held = row === null || row.state === "removed" ? null : row;
  const approved = held === null ? null : sha256Of(held);
  const holding = held === null ? [] : heldFolders(held, targets);

  const holders: { relative: string; folder: string; hash: string }[] = [];
  for (const { relative, folder, file } of targets) {
    if (!existsFile(file)) continue;
    if (hosts.some((host) => host.isTmbSkill(file))) throw new ValueError(`${path.relative(projectDir, file)} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself; a project skill is written without the mark under another name`);
    holders.push({ relative, folder, hash: filesHash(folder) });
  }
  if (holders.length === 0) throw new ValueError(`there is no ${targets.map(({ file }) => path.relative(projectDir, file)).join(" or ")}; write the skill there first, then install it`);
  refuseHeldName(store, skill, PROJECT_SKILL_SOURCE);

  const edited = approved === null ? [] : holders.filter(({ hash }) => hash !== approved);
  const source = new Set(holders.map(({ hash }) => hash)).size === 1 ? holders[0]! : edited.length === 1 ? edited[0]! : null;
  if (source === null) throw new ValueError(`${holders.map(({ relative }) => relative).join(" and ")} hold different files, so tmb cannot tell which to install; keep the files you want in one of them, delete the others, then install again`);

  const replace: string[] = [];
  const others = withFolders(targets.map(({ relative }) => relative), holding).filter((relative) => isThere(copyFolder(projectDir, relative)));
  for (const relative of others) {
    const folder = copyFolder(projectDir, relative);
    const hash = hashOnDisk(folder);
    if (hash === source.hash) continue;
    if (holding.includes(relative) && hash !== null && hash === approved && !isLink(folder)) replace.push(folder);
    else if (targets.some((target) => target.relative === relative)) throw new ValueError(`${relative} is there already with other files, and is no unedited copy of tmb's; move it away, then install again`);
  }

  const add = targets.filter(({ folder }) => !isThere(folder)).map(({ folder }) => folder);
  const copies = withFolders(targets.map(({ relative }) => relative), others);
  return placeCopies({ projectDir, from: source.folder, add, replace, keepOutOfGit: false }, () => recordInstalled(store, held, { name: skill, source: PROJECT_SKILL_SOURCE, attachments: [{ roles: attached, sha256: source.hash, copies }] }, actor));
}

/** Writes the attachments of an install to the row `held` when it is installed, or records the skill as installed; returns its row. */
export function recordInstalled(store: Store, held: Extension | null, install: { name: string; source: string | null; attachments: unknown[] }, actor: Actor): ProjectSkill {
  if (held?.state !== "installed") return viewOf(store.recordExtensionInstall({ kind: "skill", ...install }, actor));
  store.setExtensionAttachments(held.id, install.attachments, actor);
  return viewOf(store.getExtension(held.id)!);
}

/** The row in force of the skill `name`, whatever its source. */
export function skillInForce(store: Store, name: string): Extension | undefined {
  return store.listExtensions({ kind: "skill" }).find((extension) => extension.name === name && extension.state !== "removed");
}

/**
 * Removes the installed skill `name`, written in the project or published: deletes each copy the
 * record holds whose files are still the approved ones, with a published one's exclude line, then
 * marks its row removed. A copy edited since, and a folder of `hosts` the record does not hold, are
 * kept and named. An older build's row, which names no copies, loses its one folder as it is. A failed
 * delete marks the row broken. Refuses a name no skill in force holds.
 */
export function removeSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, actor: Actor): ProjectSkillRemoval {
  const skill = skillNameOf(name);
  const held = skillInForce(store, skill);
  if (held === undefined) throw new ValueError(`no project skill ${skill} is installed; \`skill list\` lists the installed ones`);
  const targets = skillTargets(hosts, projectDir, skill);
  const holding = heldFolders(held, targets);
  const approved = sha256Of(held);
  const hashed = copiesOf(held) !== null;
  // Every folder is judged before the first is deleted: one may be a link to another.
  const there = withFolders(holding, targets.map(({ relative }) => relative)).filter((relative) => isThere(copyFolder(projectDir, relative)));
  const stays = there.flatMap((relative): KeptSkillCopy[] => {
    const reason = !holding.includes(relative) ? "not_held" : hashed && (approved === null || hashOnDisk(copyFolder(projectDir, relative)) !== approved) ? "edited" : null;
    return reason === null ? [] : [{ folder: relative, reason, delete: `rm -rf ${shellWord(relative)}` }];
  });
  const kept = () => stays.filter((copy) => isThere(copyFolder(projectDir, copy.folder)));
  const folders: string[] = [];
  for (const relative of holding.filter((each) => !stays.some((copy) => copy.folder === each))) {
    const folder = copyFolder(projectDir, relative);
    try {
      rmSync(folder, { recursive: true, force: true });
      if (there.includes(relative)) folders.push(relative);
      if (held.source !== PROJECT_SKILL_SOURCE) dropExcludeLine(projectDir, folder);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.markExtensionBroken(held.id, `deleting ${folder} failed: ${message}`, actor);
      return { removed: false, folder, folders, kept: kept(), error: message };
    }
  }
  store.markExtensionRemoved(held.id, actor);
  return { removed: true, folders, kept: kept() };
}

function existsFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
