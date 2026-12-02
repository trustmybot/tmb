// The record's extensions checked against the disk (trustmybot/tmb#437, docs/flows/4_EXTENDING.md
// "The record is checked against the disk"): installed project and published skills whose skill file is gone,
// rows marked broken, and capability files the record does not hold, which no work is routed to.
// Where the host keeps its skill and agent folders and what tmb's mark is are the adapter's: this
// file names no host path.
import { statSync } from "node:fs";
import type { Actor, ExtensionKind, Store } from "../record/index.ts";
import { listProjectSkills, type ProjectSkillHost } from "./project-skills.ts";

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
  /** Rows in state broken, with their detail. */
  broken: BrokenExtension[];
  /** Skill folders with no tmb mark and no row the record holds in force, project or published. */
  untrackedSkills: DriftFile[];
  /** Agent files tmb did not write and no created role names. */
  untrackedAgents: DriftFile[];
};

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The detail the newest marking as broken gave, from the row's history; null when it gave none. */
function brokenDetail(store: Store, id: string): string | null {
  const marked = store
    .history(id)
    .filter((event) => event.data.state === "broken")
    .at(-1);
  const detail = marked?.data.detail;
  return typeof detail === "string" ? detail : null;
}

/** True when the drift holds nothing: the record and the disk agree. */
export function noDrift(drift: ExtensionDrift): boolean {
  return drift.missingSkills.length + drift.broken.length + drift.untrackedSkills.length + drift.untrackedAgents.length === 0;
}

/**
 * Where the record's extensions and the disk disagree. Reads only. With no host, only what the
 * record holds alone is checked: its broken rows.
 */
export function extensionDrift(store: Store, projectDir: string, host: ExtensionDiskHost | null): ExtensionDrift {
  const broken = store.listExtensions({ state: "broken" }).map((extension) => ({ kind: extension.kind, name: extension.name, detail: brokenDetail(store, extension.id) }));
  if (host === null) return { missingSkills: [], broken, untrackedSkills: [], untrackedAgents: [] };
  const held = listProjectSkills(store);
  const missingSkills = held
    .filter((skill) => skill.state === "installed")
    .map((skill) => ({ name: skill.name, file: host.skills.skillFile(projectDir, skill.name) }))
    .filter((skill) => !isFile(skill.file));
  const heldNames = new Set(held.map((skill) => skill.name));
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
  return { missingSkills, broken, untrackedSkills, untrackedAgents };
}

/**
 * Marks broken each installed project or published skill whose skill file is missing, as a session start does,
 * and returns their names. A row already broken is left alone, and nothing else is written.
 */
export function markMissingProjectSkills(store: Store, projectDir: string, host: ProjectSkillHost, actor: Actor): string[] {
  const marked: string[] = [];
  for (const skill of listProjectSkills(store)) {
    if (skill.state !== "installed") continue;
    const file = host.skillFile(projectDir, skill.name);
    if (isFile(file)) continue;
    store.markExtensionBroken(skill.id, `its skill file ${file} is missing`, actor);
    marked.push(skill.name);
  }
  return marked;
}
