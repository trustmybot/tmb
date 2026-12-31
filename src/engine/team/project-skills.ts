// A project skill (trustmybot/tmb#437): a skill the project writes, without tmb's mark, which the user
// installs and attaches to roles with `tmb skill install` (skill-install.ts) and removes with `tmb
// skill remove`. The record holds one `extensions` row
// per skill, kind skill and source `project`, whose attachments name its roles, approved file hash
// and copies. Where each folder is and what tmb's mark is are the hosts': the adapters answer both,
// so nothing here names a host.
// A published skill (published-skills.ts) shares these rows' rules: it is listed, attached to roles,
// restored, removed and held by name the same way, under its own source.
import { rmSync } from "node:fs";
import { withoutCredentials } from "../platform/index.ts";
import { type Actor, type Extension, ROLES, type Store, ValueError } from "../record/index.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { contentsHash, copyFolder, dropExcludeLine, hashOnDisk, isThere, type ProjectSkillHost, resolvedPlace, type SkillTarget, skillTargets } from "./skill-copies.ts";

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
export function rolesOf(extension: Extension): string[] {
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
export function copiesOf(extension: Extension): string[] | null {
  const value = attachmentOf(extension).copies;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;
}

type SkillLocation = Pick<SkillTarget, "relative" | "folder" | "file">;
type SkillHashReader = (folder: string, file: string) => string | null;

/**
 * The folders of `targets` among which nothing tells an older build's one copy from a folder of the
 * user's own, as its row names no folder: several are there, and none has the approved files or, with
 * no hash recorded, they differ. Empty when the copy is known.
 */
export function undecidedFolders(extension: Extension, targets: readonly SkillLocation[], readHash: SkillHashReader = hashOnDisk): string[] {
  if (copiesOf(extension) !== null) return [];
  const there = targets.filter((target) => isThere(target.folder));
  if (there.length < 2) return [];
  const approved = sha256Of(extension);
  if (approved !== null) {
    return there.some(({ folder, file }) => readHash(folder, file) === approved) ? [] : there.map(({ relative }) => relative);
  }
  const hashes = there.map(({ folder, file }) => readHash(folder, file));
  return !hashes.includes(null) && new Set(hashes).size === 1 ? [] : there.map(({ relative }) => relative);
}

/** What settles the undecided `folders`: with one left, it is the skill's copy. */
export const moveAwayStep = (folders: readonly string[]): string => `move away each of ${folders.join(" and ")} that is not the skill`;

/**
 * The folders the record holds copies of `extension` in. An older build's row names none: it placed
 * one, for the first host set up. A host added since can come first, so a target with the approved
 * files is taken before one that is only there. While that copy is undecided, none is held.
 */
export function heldFolders(extension: Extension, targets: readonly SkillLocation[], readHash: SkillHashReader = hashOnDisk): string[] {
  const copies = copiesOf(extension);
  if (copies !== null) return copies;
  const there = targets.filter((target) => isThere(target.folder));
  if (there.length > 1) {
    const approved = sha256Of(extension);
    if (approved !== null) {
      const intact = there.find(({ folder, file }) => readHash(folder, file) === approved);
      return intact === undefined ? [] : [intact.relative];
    }
    if (undecidedFolders(extension, targets, readHash).length > 0) return [];
  }
  const placed = there[0] ?? targets[0];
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

/** What a remove would do, from one reading of the record and the disk: the lines before the user's yes are made from it. */
export type SkillRemovalReading = {
  action: "remove";
  name: string;
  /** The row removed. */
  id: string;
  published: boolean;
  /** Whether the record holds the approved hash; with none, nothing tells whether a copy was edited, so it is deleted as it is. */
  hashed: boolean;
  /** The folders deleted, each with the path it resolves to and the hash of all it holds; null for one that is not there. */
  deletes: { folder: string; place: string; contents: string | null }[];
  /** The folders kept. */
  keeps: KeptSkillCopy[];
};

/**
 * Reads what a remove of `name` deletes and keeps: a copy the record holds is deleted when its files are
 * still the approved ones, or when no hash was recorded; an edited copy, and a folder of `hosts` the
 * record does not hold, are kept. Refuses a name no skill in force holds.
 */
export function readSkillRemoval(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string): SkillRemovalReading {
  const skill = skillNameOf(name);
  const held = skillInForce(store, skill);
  if (held === undefined) throw new ValueError(`no project skill ${skill} is installed; \`skill list\` lists the installed ones`);
  const targets = skillTargets(hosts, projectDir, skill);
  const holding = heldFolders(held, targets);
  const approved = sha256Of(held);
  const deletes: SkillRemovalReading["deletes"] = [];
  const keeps: KeptSkillCopy[] = [];
  for (const relative of withFolders(holding, targets.map((target) => target.relative))) {
    const folder = copyFolder(projectDir, relative);
    const reason = !holding.includes(relative) ? "not_held" : approved !== null && hashOnDisk(folder) !== approved ? "edited" : null;
    if (reason !== null && isThere(folder)) keeps.push({ folder: relative, reason, delete: `rm -rf ${shellWord(relative)}` });
    else if (reason !== "not_held") deletes.push({ folder: relative, place: resolvedPlace(folder), contents: contentsHash(folder) });
  }
  return { action: "remove", name: skill, id: held.id, published: held.source !== PROJECT_SKILL_SOURCE, hashed: approved !== null, deletes, keeps };
}

/** The refusal of a yes given to something else than what is there now, or to nothing shown. */
export function notAsShown(name: string, what: string | null): ValueError {
  const why = what === null ? `${name}: what would be done was not shown before the yes` : `${name}: ${what} changed after you were shown what the yes covers`;
  return new ValueError(`${why}, so nothing was changed; run the command again, which shows it as it is now`);
}

/**
 * Removes the installed skill `name`, written in the project or published, as `shown` said before the
 * user's yes: deletes each folder it names, with a published one's exclude line, then marks its row
 * removed. Refuses, with nothing changed, when anything differs from `shown` by now, or when nothing
 * was shown. A failed delete marks the row broken.
 */
export function removeSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, shown: SkillRemovalReading | null, actor: Actor): ProjectSkillRemoval {
  // Every folder is judged before the first is deleted: one may be a link to another.
  const now = readSkillRemoval(store, hosts, projectDir, name);
  if (shown === null) throw notAsShown(now.name, null);
  if (JSON.stringify(now) !== JSON.stringify(shown)) throw notAsShown(now.name, now.id === shown.id ? "a folder" : "the record");
  const kept = () => now.keeps.filter((copy) => isThere(copyFolder(projectDir, copy.folder)));
  const folders: string[] = [];
  for (const { folder: relative, contents } of now.deletes) {
    const folder = copyFolder(projectDir, relative);
    try {
      rmSync(folder, { recursive: true, force: true });
      if (contents !== null) folders.push(relative);
      if (now.published) dropExcludeLine(projectDir, folder);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.markExtensionBroken(now.id, `deleting ${folder} failed: ${message}`, actor);
      return { removed: false, folder, folders, kept: kept(), error: message };
    }
  }
  store.markExtensionRemoved(now.id, actor);
  return { removed: true, folders, kept: kept() };
}
