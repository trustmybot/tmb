#!/usr/bin/env bun
/**
 * Check Agent Skills format and TMB prompt constraints.
 *
 *   bun scripts/check_skill.ts <skill folder or folder of skills> [...]
 *   bun scripts/check_skill.ts --list-tools
 *
 * Exits 1 when any ERROR is found. WARN lines are advisory. The tool catalog
 * is read from the engine's operation table, so a skill naming a tool the server lacks is an ERROR.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isToolName, OPERATIONS } from "../src/engine/tools/handlers/operation-table.ts";
import { servedCodeGraphToolNames } from "../src/engine/tools/handlers/code-graph-passthrough.ts";
import { parseSkillFolder, SKILL_NAME } from "../src/engine/team/prompt-headers.ts";
import { SKILL_DESCRIPTION_MAX, SKILL_MAX_LINES, SKILL_NAME_MAX } from "../src/engine/team/skill-check.ts";
import { INLINE_LINK, proseLines, SKIPPED_SCHEME } from "./markdown-links.ts";

const BUILT_IN_SKILLS = resolve(import.meta.dir, "../prompts/skills");
const SPEC_FIELDS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
const HOST_WORDS = /Claude Code|AskUserQuestion|mcp__|\bCodex\b/;

/** The tools the server answers: each name with the permission it needs. */
export type ToolCatalog = { has(name: string): boolean; entries(): [string, string][] };

/** tmb's tool catalog, read from the engine's own operation table. */
export function loadTools(): ToolCatalog {
  const entries: [string, string][] = [
    ...Object.entries(OPERATIONS).map(([name, op]): [string, string] => [name, typeof op.permission === "string" ? op.permission : "by input"]),
    ...servedCodeGraphToolNames().map((name): [string, string] => [name, "code graph"]),
  ];
  return { has: isToolName, entries: () => entries };
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function builtInLoaderErrors(name: string, source: string, yaml: Record<string, unknown>): string[] {
  try {
    const skill = parseSkillFolder(name, source);
    const loadedFields = {
      name: skill.name,
      description: skill.description,
      license: skill.license,
      compatibility: skill.compatibility,
      "allowed-tools": skill.allowedTools,
    };
    const mismatch = (field: string) => `TMB built-in loader reads '${field}' differently from YAML`;
    const errors = Object.entries(loadedFields)
      .filter(([field, value]) => value !== yaml[field])
      .map(([field]) => mismatch(field));
    if (isMapping(yaml.metadata)) {
      for (const [key, value] of Object.entries(yaml.metadata)) {
        if (skill.metadata?.[key] !== value) errors.push(mismatch(`metadata.${key}`));
      }
    }
    return errors;
  } catch (error) {
    return [`TMB built-in loader: ${(error as Error).message}`];
  }
}

/** The ERRORs and WARNs found in one skill folder. */
export function checkSkill(
  folderArg: string,
  tools: ToolCatalog | null = loadTools(),
  options: { shipped?: boolean } = {},
): { errs: string[]; warns: string[] } {
  const errs: string[] = [];
  const warns: string[] = [];
  const folder = resolve(folderArg);
  const shipped = options.shipped ?? dirname(folder) === BUILT_IN_SKILLS;
  const skill = join(folder, "SKILL.md");
  if (!existsSync(skill) || !readdirSync(folder).includes("SKILL.md")) {
    const others = existsSync(folder) ? readdirSync(folder).filter((n) => n.toLowerCase() === "skill.md") : [];
    return { errs: [`no SKILL.md (exact name)${others.length ? `; found ${others.join(", ")}` : ""}`], warns };
  }
  const source = readFileSync(skill, "utf8");
  const lines = source.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  if (lines[0]?.trim() !== "---") return { errs: ["frontmatter does not open with ---"], warns };
  const end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/u.test(line));
  if (end < 0) return { errs: ["frontmatter does not close with ---"], warns };

  const header = lines.slice(1, end).join("\n");
  if (/[<>]/.test(header)) errs.push("angle bracket < or > in the frontmatter (TMB)");
  let fields: unknown;
  try {
    fields = Bun.YAML.parse(header);
  } catch (error) {
    return { errs: [...errs, `frontmatter is not valid YAML: ${(error as Error).message}`], warns };
  }
  if (!isMapping(fields)) return { errs: [...errs, "frontmatter must be a map"], warns };
  for (const key of Object.keys(fields)) {
    if (!SPEC_FIELDS.has(key)) errs.push(`top-level field '${key}' is not in the spec; put custom keys under metadata`);
  }

  const { name, description, license, compatibility, metadata, "allowed-tools": allowedTools } = fields;
  if (typeof name !== "string" || !name.trim()) errs.push("name must be a non-empty string");
  else {
    if (name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name)) {
      errs.push(`name '${name}': 1-${SKILL_NAME_MAX} chars, a-z 0-9 and single hyphens, no leading or trailing hyphen`);
    }
    if (name !== basename(folder)) errs.push(`name '${name}' does not match folder '${basename(folder)}'`);
  }
  if (typeof description !== "string" || !description.trim()) errs.push("description must be a non-empty string");
  else if (description.length > SKILL_DESCRIPTION_MAX) errs.push(`description is ${description.length} chars (max ${SKILL_DESCRIPTION_MAX})`);
  if (license !== undefined && typeof license !== "string") errs.push("license must be a string");
  if (compatibility !== undefined && (typeof compatibility !== "string" || !compatibility.trim() || compatibility.length > 500)) {
    errs.push("compatibility must be 1-500 chars");
  }
  if (metadata !== undefined) {
    if (isMapping(metadata)) {
      for (const [key, value] of Object.entries(metadata)) {
        if (typeof value !== "string") errs.push(`metadata.${key} must be a string (spec)`);
      }
    } else errs.push("metadata must be a map");
  }
  if (allowedTools !== undefined && typeof allowedTools !== "string") errs.push("allowed-tools must be one space-separated string");

  if (shipped && errs.length === 0) errs.push(...builtInLoaderErrors(basename(folder), source, fields));

  if (lines.length > SKILL_MAX_LINES) errs.push(`SKILL.md is ${lines.length} lines (TMB: at most ${SKILL_MAX_LINES})`);
  const body = lines.slice(end + 1);
  const text = body.join("\n");
  const approxTokens = Math.floor(text.length / 4);
  if (approxTokens > 5000) warns.push(`body has ${approxTokens} estimated tokens; consider moving details into references`);

  if (shipped) {
    for (const [index, line] of body.entries()) {
      if (HOST_WORDS.test(line)) errs.push(`line ${index + end + 2}: host name in a shipped prompt`);
    }
  }
  for (const { text: line, line: lineNumber } of proseLines(text)) {
    for (const match of line.matchAll(/(?<!``)Call MCP tool:\s*`([^`]+)`/g)) {
      const name = match[1]!;
      if (tools && !tools.has(name)) errs.push(`line ${lineNumber + end + 1}: Call MCP tool name '${name}' is not in tmb's catalog`);
    }
    for (const match of line.matchAll(INLINE_LINK)) {
      const target = match[1]!.replace(/^<|>$/g, "");
      if (SKIPPED_SCHEME.test(target) || target.includes("://")) continue;
      const file = target.split(/[?#]/)[0]!;
      if (file && !existsSync(join(folder, file))) errs.push(`link to missing file ${file}`);
    }
  }
  return { errs, warns };
}

/** The skill folders an argument names: itself when it holds a SKILL.md, else each of its subfolders. */
export function skillFolders(arg: string): string[] {
  const folder = resolve(arg);
  if (!existsSync(folder) || !statSync(folder).isDirectory() || readdirSync(folder).some((n) => n.toLowerCase() === "skill.md")) return [arg];
  const subfolders = readdirSync(folder).filter((n) => !n.startsWith(".") && statSync(join(folder, n)).isDirectory());
  return subfolders.length > 0 ? subfolders.sort().map((n) => join(arg, n)) : [arg];
}

function main(argv: string[]): number {
  const tools = loadTools();
  if (argv.includes("--list-tools")) {
    for (const [n, a] of [...tools.entries()].sort(([x], [y]) => x.localeCompare(y))) console.log(`${n.padEnd(24)} ${a}`);
    console.log(`${tools.entries().length} tools (MCP server: tmb)`);
    return 0;
  }
  if (argv.length === 0) {
    console.log("usage: bun scripts/check_skill.ts <skill folder or folder of skills>... | --list-tools");
    return 2;
  }
  let bad = false;
  for (const arg of argv.flatMap(skillFolders)) {
    const { errs, warns } = checkSkill(arg, tools);
    console.log(`== ${arg}: ${errs.length} error(s), ${warns.length} warning(s)`);
    for (const e of errs) console.log(`ERROR ${e}`);
    for (const w of warns) console.log(`WARN  ${w}`);
    bad ||= errs.length > 0;
  }
  return bad ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
