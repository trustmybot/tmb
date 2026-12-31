import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Store } from "../record/index.ts";
import { copiesOf, rolesOf } from "./project-skills.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { projectSkillFilesOf } from "./role-skills.ts";
import { isThere } from "./skill-copies.ts";
import { isFrontmatterEnd, SKILL_DESCRIPTION_MAX, SKILL_MAX_LINES, SKILL_NAME_MAX } from "./skill-check.ts";
import { SKILLS } from "./skills.ts";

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

  for (const extension of store.listExtensions({ kind: "skill" })) {
    const { name, state } = extension;
    if (state !== "installed" || !rolesOf(extension).includes(role) || name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name) || matches.has(name)) continue;
    const file = files.file(root, name);
    const folder = path.relative(root, path.dirname(file)).split(path.sep).join("/");
    const copies = copiesOf(extension);
    if (copies !== null && !copies.includes(folder)) continue;
    // A legacy row without copy locations cannot identify its copy if several hosts have this name.
    if (copies === null && [...hosts.values()].some((other) => {
      const otherFile = other.file(root, name);
      return otherFile !== file && isThere(path.dirname(otherFile));
    })) continue;
    const header = skillHeader(root, file, name);
    if (header !== undefined && !files.hasMark(header.text)) matches.set(name, { name, description: header.description, path: file });
  }
  return [...matches.values()];
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function concise(description: string): string {
  const text = Array.from(description.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim());
  return text.length <= MAX_DESCRIPTION_LENGTH ? text.join("") : `${text.slice(0, MAX_DESCRIPTION_LENGTH - 1).join("").trimEnd()}…`;
}

export function searchSkills(store: Store, projectDir: string, host: string, role: string, query: string, limit: number): SkillMatch[] {
  const terms = new Set(words(query));
  if (terms.size === 0) return [];
  const exact = query.trim().toLowerCase();
  return availableSkills(store, realpathSync(projectDir), host, role)
    .map((skill) => {
      const nameWords = new Set(words(skill.name));
      const allWords = new Set([...nameWords, ...words(skill.description)]);
      const overlap = [...terms].filter((term) => allWords.has(term)).length;
      const nameOverlap = [...terms].filter((term) => nameWords.has(term)).length;
      return { skill, exact: Number(skill.name === exact), overlap, nameOverlap };
    })
    .filter(({ overlap }) => overlap > 0)
    .sort((a, b) => b.exact - a.exact || b.overlap - a.overlap || b.nameOverlap - a.nameOverlap || (a.skill.name < b.skill.name ? -1 : 1))
    .slice(0, limit)
    .map(({ skill }) => ({ ...skill, description: concise(skill.description) }));
}
