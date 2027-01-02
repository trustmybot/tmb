import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { rankByTopic } from "../../topic-search.ts";
import type { Store } from "../record/index.ts";
import { hostsSetUp, readSettings } from "../workspace/index.ts";
import { copiesOf, heldFolders, rolesOf } from "./project-skills.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { projectSkillFilesOf } from "./role-skills.ts";
import { hashOnDisk } from "./skill-copies.ts";
import { isFrontmatterEnd, SKILL_DESCRIPTION_MAX, SKILL_MAX_LINES, SKILL_NAME_MAX } from "./skill-check.ts";
import { FORMER_SKILLS, SKILLS } from "./skills.ts";

const HEADER_READ_BYTES = 8192;
const MAX_DESCRIPTION_LENGTH = 240;

type SkillMatch = { name: string; description: string; path: string };

function readFrontmatter(fd: number): string[] | undefined {
  const buffer = Buffer.alloc(HEADER_READ_BYTES);
  const decoder = new StringDecoder("utf8");
  const header: string[] = [];
  let pending = "";
  while (true) {
    const bytes = readSync(fd, buffer);
    const lines = bytes === 0 ? [decoder.end(), ""] : decoder.write(buffer.subarray(0, bytes)).split("\n");
    lines[0] = pending + lines[0];
    pending = lines.pop()!;
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (header.length === 0 && line.trim() !== "---") return undefined;
      header.push(line);
      if (header.length > 1 && isFrontmatterEnd(line)) return header;
      if (header.length === SKILL_MAX_LINES) return undefined;
    }
    if (bytes === 0) return undefined;
  }
}

function skillHeader(root: string, file: string, name: string): { description: string; text: string } | undefined {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  let fd: number | undefined;
  try {
    if (realpathSync(file) !== file || !lstatSync(file).isFile()) return undefined;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile() || realpathSync(file) !== file) return undefined;
    const header = readFrontmatter(fd);
    if (header === undefined) return undefined;
    const parsed: unknown = Bun.YAML.parse(header.slice(1, -1).join("\n"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const fields = parsed as Record<string, unknown>;
    if (typeof fields.name !== "string" || fields.name.trim() !== name || typeof fields.description !== "string") return undefined;
    const description = fields.description.trim();
    if (description === "" || description.length > SKILL_DESCRIPTION_MAX) return undefined;
    return { description, text: header.join("\n") };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function availableSkills(store: Store, root: string, host: string, role: string): SkillMatch[] {
  const hosts = projectSkillFilesOf();
  const files = hosts.get(host);
  if (files === undefined) return [];

  const matches = new Map<string, SkillMatch>();
  for (const { name } of SKILLS) {
    const file = files.file(root, name);
    const header = skillHeader(root, file, name);
    if (header !== undefined && files.hasMark(header.text)) matches.set(name, { name, description: header.description, path: file });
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
  const skills = availableSkills(store, realpathSync(projectDir), host, role)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const exact = query.trim().toLowerCase();
  if (Object.hasOwn(FORMER_SKILLS, exact) && !skills.some(({ name }) => name === exact)) query = FORMER_SKILLS[exact]!;
  return rankByTopic(query, skills, ({ name, description }) => ({ name, about: [description], code: [] }))
    .slice(0, limit)
    .map((skill) => ({ ...skill, description: concise(skill.description) }));
}
