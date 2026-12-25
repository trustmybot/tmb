// A project skill (trustmybot/tmb#437): a skill the project writes in the folder its host reads
// project skills from, without tmb's mark, which the Human installs and attaches to roles with
// `tmb skill install` and removes with `tmb skill remove`. The record holds one `extensions` row
// per skill, kind skill and source `project`, whose attachments name its roles. Where the folder
// is and what tmb's mark is are the host's: the adapter answers both, so nothing here names a host.
// A published skill (published-skills.ts) shares these rows' rules: it is listed, attached to roles
// and held by name the same way, under its own source.
import { rmSync, statSync } from "node:fs";
import path from "node:path";
import { type Actor, type Extension, ROLES, type Store, ValueError } from "../record/index.ts";
import { withoutCredentials } from "../platform/index.ts";
import { SKILL_NAME } from "./prompt-headers.ts";

/** What the host knows of its project skills: where each one's skill file is, and which carry tmb's mark. */
export type ProjectSkillHost = {
  /** The skill file of the skill `name` in the project, in the folder the host reads project skills from. */
  skillFile(projectDir: string, name: string): string;
  /** True when the file carries tmb's mark, so it is one of tmb's own skills. */
  isTmbSkill(file: string): boolean;
};

/** The source an installed project skill is recorded under: written in the project, not published. */
export const PROJECT_SKILL_SOURCE = "project";

/**
 * A skill the project installed, as the record holds it: its name, its source (`project` for one
 * written in the project, `<url>#<path>@<sha>` for a published one), its state and its roles.
 */
export type ProjectSkill = { id: string; name: string; source: string | null; state: Extension["state"]; roles: string[] };

/** The outcome of a remove: the folder is gone and the row removed, or the delete failed and the row is broken. */
export type ProjectSkillRemoval = { removed: true; folder: string } | { removed: false; folder: string; error: string };

/** A skill's name in the Agent Skills spec: lowercase letters, digits and single hyphens, as its folder is named. */

/** True when `name` is a valid skill name. */
export function isSkillName(name: string): boolean {
  return SKILL_NAME.test(name);
}

export function skillNameOf(name: string): string {
  if (!SKILL_NAME.test(name)) throw new ValueError(`a skill is named in lowercase letters, digits and single hyphens, as its folder is, got ${JSON.stringify(name)}`);
  return name;
}

/** The roles an attachment list names; none for a row written some other way. */
function rolesOf(extension: Extension): string[] {
  const [first] = extension.attachments;
  if (typeof first !== "object" || first === null || !("roles" in first) || !Array.isArray(first.roles)) return [];
  return first.roles.filter((role): role is string => typeof role === "string");
}

/** An extension's source with no credentials: a row an older tmb wrote may hold the address as it was typed. */
export const shownSource = ({ source }: Pick<Extension, "source">): string | null => (source === null ? null : withoutCredentials(source));

export function viewOf(extension: Extension): ProjectSkill {
  return { id: extension.id, name: extension.name, source: shownSource(extension), state: extension.state, roles: rolesOf(extension) };
}

/**
 * The attachments of `extension` with its roles replaced by `roles`, keeping what else its first
 * attachment holds, such as a published skill's commit and hash.
 */
export function withRoles(extension: Extension, roles: string[]): unknown[] {
  const [first] = extension.attachments;
  const kept = typeof first === "object" && first !== null && !Array.isArray(first) ? first : {};
  return [{ ...kept, roles }];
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
 * Installs the project skill `name` and attaches it to `roles`, and returns its row. Refused, with
 * nothing recorded, when its skill file is missing, carries tmb's mark, or a role is not one of the
 * project's. A skill installed already has its roles replaced by these.
 */
export function installProjectSkill(store: Store, host: ProjectSkillHost, projectDir: string, name: string, roles: readonly string[], actor: Actor): ProjectSkill {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  const file = host.skillFile(projectDir, skill);
  const shown = path.relative(projectDir, file);
  if (!existsFile(file)) throw new ValueError(`there is no ${shown}; write the skill there first, then install it`);
  if (host.isTmbSkill(file)) throw new ValueError(`${shown} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself; a project skill is written without the mark under another name`);
  refuseHeldName(store, skill, PROJECT_SKILL_SOURCE);
  const attachments = [{ roles: attached }];
  const held = store.findExtension("skill", skill, PROJECT_SKILL_SOURCE);
  if (held !== null && held.state === "installed") {
    store.setExtensionAttachments(held.id, attachments, actor);
    return viewOf(store.getExtension(held.id)!);
  }
  return viewOf(store.recordExtensionInstall({ kind: "skill", name: skill, source: PROJECT_SKILL_SOURCE, attachments }, actor));
}

/**
 * Removes the installed project skill `name`: deletes its folder, then marks its row removed. When
 * the delete fails, the row is marked broken with the error, and the outcome says so. Refuses a
 * name the record holds no installed or broken skill for.
 */
export function removeProjectSkill(store: Store, host: ProjectSkillHost, projectDir: string, name: string, actor: Actor): ProjectSkillRemoval {
  const skill = skillNameOf(name);
  const held = store.findExtension("skill", skill, PROJECT_SKILL_SOURCE);
  if (held === null || held.state === "removed") throw new ValueError(`no project skill ${skill} is installed; \`skill list\` lists the installed ones`);
  return removeSkillFolder(store, held.id, path.dirname(host.skillFile(projectDir, skill)), actor);
}

/**
 * Deletes a skill's folder, runs `alsoUndo` for what else its install wrote, then marks the row
 * `id` removed. When either fails, the row is marked broken with the error, and the outcome says so.
 */
export function removeSkillFolder(store: Store, id: string, folder: string, actor: Actor, alsoUndo: () => void = () => {}): ProjectSkillRemoval {
  try {
    rmSync(folder, { recursive: true, force: true });
    alsoUndo();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store.markExtensionBroken(id, `deleting ${folder} failed: ${message}`, actor);
    return { removed: false, folder, error: message };
  }
  store.markExtensionRemoved(id, actor);
  return { removed: true, folder };
}

function existsFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
