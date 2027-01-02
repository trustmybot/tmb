import { realpathSync } from "node:fs";
import path from "node:path";
import { rankByTopic } from "../../topic-search.ts";
import type { Store } from "../record/index.ts";
import { hostsSetUp, readSettings } from "../workspace/index.ts";
import { copiesOf, heldFolders, rolesOf } from "./project-skills.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { keptSkillFiles, projectSkillFilesOf, skillHeader } from "./role-skills.ts";
import { hashOnDisk } from "./skill-copies.ts";
import { SKILL_NAME_MAX } from "./skill-check.ts";
import { FORMER_SKILLS, SKILLS } from "./skills.ts";

const MAX_DESCRIPTION_LENGTH = 240;

type SkillMatch = { name: string; description: string; path: string };

function availableSkills(store: Store, root: string, host: string, role: string, exact: string): SkillMatch[] {
  const hosts = projectSkillFilesOf();
  const files = hosts.get(host);
  if (files === undefined) return [];

  const matches = new Map<string, SkillMatch>();
  for (const { name } of SKILLS) {
    const file = files.file(root, name);
    const header = skillHeader(root, file, name);
    if (header !== undefined && files.hasMark(header.text)) matches.set(name, { name, description: header.description, path: file });
  }

  // Prefer the current skill for topic searches, but honor an explicit request for a retained copy.
  for (const [name, replacement] of Object.entries(FORMER_SKILLS)) {
    if (name !== exact && (replacement !== "tmb-self-improvement" || matches.has(replacement))) continue;
    const file = files.file(root, name);
    const header = skillHeader(root, file, name);
    if (!header || !files.hasMark(header.text) || keptSkillFiles(root, host, name).get(name) !== file) continue;
    matches.delete(replacement);
    matches.set(name, { name, description: header.description, path: file });
  }

  let configuredHosts: string[] | undefined;
  for (const extension of store.listExtensions({ kind: "skill" })) {
    const { name, state } = extension;
    if (state !== "installed" || !rolesOf(extension).includes(role) || name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name) || matches.has(name)) continue;
    const file = files.file(root, name);
    const folder = path.relative(root, path.dirname(file)).split(path.sep).join("/");
    const copies = copiesOf(extension);
    if (copies !== null && !copies.includes(folder)) continue;
    const header = skillHeader(root, file, name);
    if (header === undefined || files.hasMark(header.text)) continue;
    if (copies === null) {
      const targets = new Map<string, { folder: string; relative: string; file: string; hasMark: typeof files.hasMark }>();
      for (const id of (configuredHosts ??= hostsSetUp(readSettings(store)))) {
        const hostFiles = hosts.get(id);
        if (hostFiles === undefined) continue;
        const candidate = hostFiles.file(root, name);
        const folder = path.dirname(candidate);
        if (targets.has(folder)) continue;
        const relative = path.relative(root, folder).split(path.sep).join("/");
        targets.set(folder, { folder, relative, file: candidate, hasMark: hostFiles.hasMark });
      }
      const held = heldFolders(extension, [...targets.values()], (folder, candidate) => {
        const target = targets.get(folder)!;
        const candidateHeader = candidate === file ? header : skillHeader(root, candidate, name);
        return candidateHeader === undefined || target.hasMark(candidateHeader.text) ? null : hashOnDisk(folder);
      });
      if (!held.includes(folder)) continue;
    }
    matches.set(name, { name, description: header.description, path: file });
  }
  return [...matches.values()];
}

function concise(description: string): string {
  const text = Array.from(description.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim());
  return text.length <= MAX_DESCRIPTION_LENGTH ? text.join("") : `${text.slice(0, MAX_DESCRIPTION_LENGTH - 1).join("").trimEnd()}…`;
}

export function searchSkills(store: Store, projectDir: string, host: string, role: string, query: string, limit: number): SkillMatch[] {
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const exact = query.trim().toLowerCase();
  const skills = availableSkills(store, realpathSync(projectDir), host, role, exact)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (Object.hasOwn(FORMER_SKILLS, exact) && !skills.some(({ name }) => name === exact)) query = FORMER_SKILLS[exact]!;
  return rankByTopic(query, skills, ({ name, description }) => ({ name, about: [description], code: [] }))
    .slice(0, limit)
    .map((skill) => ({ ...skill, description: concise(skill.description) }));
}
