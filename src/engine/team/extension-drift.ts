// The record's extensions checked against the disk (trustmybot/tmb#437, docs/flows/4_EXTENDING.md
// "The record is checked against the disk"): installed project and published skills whose skill file is gone,
// copies whose files differ from the approved hash, rows marked broken, and capability files the
// record does not hold, which no work is routed to.
// Where the host keeps its skill and agent folders and what tmb's mark is are the adapter's: this
// file names no host path.
import { statSync } from "node:fs";
import path from "node:path";
import type { Actor, ExtensionKind, Store } from "../record/index.ts";
import { brokenDetail, listProjectSkills, sha256Of } from "./project-skills.ts";
import { hashOnDisk, type ProjectSkillHost, skillTargets } from "./skill-copies.ts";
import { MISSING_DETAIL } from "./skill-restore.ts";

/** An agent file in the host's agent folder: the role it names, its path, and whether tmb wrote it. */
export type HostAgentFile = { name: string; file: string; tmb: boolean };

/** What the host lists of its team files, beside its project skills' own `ProjectSkillHost`. */
export type TeamFilesHost = {
  /** The names of the folders in the folder the host reads project skills from, each a skill's name. */
  skillFolders(projectDir: string): string[];
  /** The agent files in the folder the host reads agents from. */
  agentFiles(projectDir: string): HostAgentFile[];
};

/** Both of the host's answers the check needs. */
export type ExtensionDiskHost = { skills: ProjectSkillHost; files: TeamFilesHost };

/** A file on disk, by the name it goes by and its path. */
export type DriftFile = { name: string; file: string };

/** A row marked broken: what it is, and the detail its marking gave, when one did. */
export type BrokenExtension = { kind: ExtensionKind; name: string; detail: string | null };

/** Where the record and the disk disagree; every list empty when they agree. */
export type ExtensionDrift = {
  /** Installed project and published skills whose skill file is missing. */
  missingSkills: DriftFile[];
  /** Installed project and published skills whose copy's files differ from the recorded approved hash. */
  editedSkills: DriftFile[];
  /** Rows in state broken, with their detail. */
  broken: BrokenExtension[];
  /** Skill folders with no tmb mark and no row the record holds in force, project or published. */
  untrackedSkills: DriftFile[];
  /** Agent files tmb did not write and no created role names. */
  untrackedAgents: DriftFile[];
};

/** What a session start found of the installed skills' files, by the skills' names. */
export type MissingProjectSkills = {
  /** In no host's folder, so marked broken. */
  marked: string[];
  /** In some hosts' folders and not in others, so only named. */
  incomplete: string[];
};

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** True when the drift holds nothing: the record and the disk agree. */
export function noDrift(drift: ExtensionDrift): boolean {
  return drift.missingSkills.length + drift.editedSkills.length + drift.broken.length + drift.untrackedSkills.length + drift.untrackedAgents.length === 0;
}

/**
 * Where the record's extensions and the disk disagree. Reads only. With no host, only what the
 * record holds alone is checked: its broken rows.
 */
export function extensionDrift(store: Store, projectDir: string, host: ExtensionDiskHost | null): ExtensionDrift {
  const broken = store.listExtensions({ state: "broken" }).map((extension) => ({ kind: extension.kind, name: extension.name, detail: brokenDetail(store, extension.id) }));
  if (host === null) return { missingSkills: [], editedSkills: [], broken, untrackedSkills: [], untrackedAgents: [] };
  const rows = store.listExtensions({ kind: "skill" }).filter((extension) => extension.state !== "removed");
  const missingSkills: DriftFile[] = [];
  const editedSkills: DriftFile[] = [];
  for (const row of rows) {
    if (row.state !== "installed") continue;
    const file = host.skills.skillFile(projectDir, row.name);
    if (!isFile(file)) {
      missingSkills.push({ name: row.name, file });
      continue;
    }
    const approved = sha256Of(row);
    const folder = path.dirname(file);
    if (approved !== null && hashOnDisk(folder) !== approved) editedSkills.push({ name: row.name, file: folder });
  }
  const heldNames = new Set(rows.map((skill) => skill.name));
  const untrackedSkills = host.files
    .skillFolders(projectDir)
    .filter((name) => !heldNames.has(name))
    .map((name) => ({ name, file: host.skills.skillFile(projectDir, name) }))
    .filter((skill) => isFile(skill.file) && !host.skills.isTmbSkill(skill.file));
  const created = new Set(store.listRoles().map((role) => role.name));
  const untrackedAgents = host.files
    .agentFiles(projectDir)
    .filter((agent) => !agent.tmb && !created.has(agent.name))
    .map(({ name, file }) => ({ name, file }));
  return { missingSkills, editedSkills, broken, untrackedSkills, untrackedAgents };
}

/**
 * Marks broken each installed skill whose skill file no folder of `hosts` holds, as a session start
 * does, and names those only some of the folders hold. A row broken already is left alone.
 */
export function markMissingProjectSkills(store: Store, projectDir: string, hosts: readonly ProjectSkillHost[], actor: Actor): MissingProjectSkills {
  const found: MissingProjectSkills = { marked: [], incomplete: [] };
  for (const { id, name, state } of listProjectSkills(store)) {
    if (state !== "installed") continue;
    const files = skillTargets(hosts, projectDir, name).map(({ file }) => file);
    const missing = files.filter((file) => !isFile(file));
    if (missing.length === 0) continue;
    if (missing.length < files.length) {
      found.incomplete.push(name);
      continue;
    }
    store.markExtensionBroken(id, `${MISSING_DETAIL}${missing.join(" or ")} is missing`, actor);
    found.marked.push(name);
  }
  return found;
}
