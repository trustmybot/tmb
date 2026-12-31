import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Store } from "../record/index.ts";
import { copiesOf, rolesOf } from "./project-skills.ts";
import { SKILL_NAME } from "./prompt-headers.ts";
import { projectSkillFilesOf } from "./role-skills.ts";
import { isThere } from "./skill-copies.ts";
import { frontmatterEnd, SKILL_DESCRIPTION_MAX, SKILL_NAME_MAX } from "./skill-check.ts";
import { SKILLS } from "./skills.ts";

const MAX_HEADER_BYTES = 8192;
const MAX_DESCRIPTION_LENGTH = 240;

type SkillMatch = { name: string; description: string; path: string };

function skillHeader(root: string, file: string, name: string): { description: string; text: string } | undefined {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  let fd: number | undefined;
  try {
    if (realpathSync(file) !== file || !lstatSync(file).isFile()) return undefined;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile() || realpathSync(file) !== file) return undefined;
    const buffer = Buffer.alloc(MAX_HEADER_BYTES);
    const bytes = readSync(fd, buffer);
    const lines = buffer.toString("utf8", 0, bytes).split(/\r?\n/u);
    if (bytes === buffer.length) lines.pop();
    const end = frontmatterEnd(lines);
    if (lines[0]?.trim() !== "---" || end < 0) return undefined;
    const parsed: unknown = Bun.YAML.parse(lines.slice(1, end).join("\n"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const fields = parsed as Record<string, unknown>;
    if (typeof fields.name !== "string" || fields.name.trim() !== name || typeof fields.description !== "string") return undefined;
    const description = fields.description.trim();
    if (description === "" || description.length > SKILL_DESCRIPTION_MAX) return undefined;
    return { description, text: lines.slice(0, end + 1).join("\n") };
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
