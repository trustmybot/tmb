#!/usr/bin/env bun
/**
 * Check a skill folder against the Agent Skills spec, Anthropic's skills guide and tmb's tool catalog.
 *
 *   bun scripts/check_skill.ts <skill folder or folder of skills> [...]
 *   bun scripts/check_skill.ts --list-tools
 *
 * Exits 1 when any ERROR is found. WARN lines are judgment calls for the checklist. The tool catalog
 * is read from the engine's operation table, so a skill naming a tool the server lacks is an ERROR.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { isToolName, OPERATIONS } from "../src/engine/tools/handlers/operation-table.ts";
import { servedCodeGraphToolNames } from "../src/engine/tools/handlers/code-graph-passthrough.ts";

const SPEC_FIELDS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HOST_WORDS = /Claude Code|AskUserQuestion|mcp__|\bCodex\b/;
const EMPHASIS = /\b(CRITICAL|MUST|ALWAYS|NEVER|IMPORTANT)\b/;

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

type Fields = Record<string, string | Record<string, string>>;

/** Minimal YAML for skill headers: top-level scalars and one level of nested string maps. */
function parseFrontmatter(lines: string[]): { fields: Fields; end: number } | string {
  if (lines[0]?.trim() !== "---") return "frontmatter does not open with ---";
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return "frontmatter does not close with ---";
  const fields: Fields = {};
  let current: string | null = null;
  for (const ln of lines.slice(1, end)) {
    if (!ln.trim() || ln.trimStart().startsWith("#")) continue;
    if (/^[ \t]/.test(ln)) {
      const map = current === null ? undefined : fields[current];
      if (typeof map !== "object") return `indented line outside a map: ${ln.trim()}`;
      const i = ln.indexOf(":");
      map[ln.slice(0, i).trim()] = ln.slice(i + 1).trim();
      continue;
    }
    const i = ln.indexOf(":");
    if (i < 0) return `not a key: value line: ${ln}`;
    current = ln.slice(0, i).trim();
    const v = ln.slice(i + 1).trim();
    fields[current] = v === "" ? {} : v;
  }
  return { fields, end };
}

function unquote(v: string): string {
  const q = v[0];
  if (q === '"' || q === "'") {
    if (v.length < 2 || v.at(-1) !== q) throw new Error("unclosed quote");
    return v.slice(1, -1);
  }
  return v;
}

/** The ERRORs and WARNs found in one skill folder. */
export function checkSkill(folderArg: string, tools: ToolCatalog | null = loadTools()): { errs: string[]; warns: string[] } {
  const errs: string[] = [];
  const warns: string[] = [];
  const folder = resolve(folderArg);
  const skill = join(folder, "SKILL.md");
  if (!existsSync(skill) || !readdirSync(folder).includes("SKILL.md")) {
    const others = existsSync(folder) ? readdirSync(folder).filter((n) => n.toLowerCase() === "skill.md") : [];
    return { errs: [`no SKILL.md (exact name)${others.length ? `; found ${others.join(", ")}` : ""}`], warns };
  }
  if (existsSync(join(folder, "README.md"))) errs.push("README.md inside the skill folder (Guide p.10)");
  for (const n of readdirSync(folder)) {
    if (!n.startsWith(".") && statSync(join(folder, n)).isDirectory() && !["scripts", "references", "assets", "evals"].includes(n)) {
      warns.push(`folder ${n}/ is not scripts/, references/ or assets/`);
    }
  }

  const lines = readFileSync(skill, "utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const parsed = parseFrontmatter(lines);
  if (typeof parsed === "string") return { errs: [...errs, parsed], warns };
  const { fields, end } = parsed;
  for (const k of Object.keys(fields)) {
    if (!SPEC_FIELDS.has(k)) errs.push(`top-level field '${k}' is not in the spec; put custom keys under metadata`);
  }
  let name = "";
  let desc = "";
  try {
    if (typeof fields.name === "string") name = unquote(fields.name);
    if (typeof fields.description === "string") desc = unquote(fields.description);
  } catch (e) {
    return { errs: [...errs, `frontmatter: ${(e as Error).message}`], warns };
  }
  if (!name) errs.push("name is missing");
  else {
    if (name.length > 64 || !NAME_RE.test(name)) {
      errs.push(`name '${name}': 1-64 chars, a-z 0-9 and single hyphens, no leading or trailing hyphen`);
    }
    if (name !== basename(folder)) errs.push(`name '${name}' does not match folder '${basename(folder)}'`);
    if (name.includes("claude") || name.includes("anthropic")) errs.push("name contains a reserved word (claude, anthropic)");
  }
  if (!desc) errs.push("description is missing");
  else {
    if (desc.length > 1024) errs.push(`description is ${desc.length} chars (max 1024)`);
    if (!/\bUse (it |this )?(when|whenever|for|to|before)\b/.test(desc)) warns.push("description has no 'Use when ...' trigger clause (D2)");
    if (!/\bNot for\b|\bDo NOT use\b/.test(desc)) warns.push("description has no negative trigger (D4); fine only if no neighbour skill fits");
  }
  const header = lines.slice(1, end).join("\n");
  if (/[<>]/.test(header)) errs.push("angle bracket < or > in the frontmatter (Guide p.11)");
  const comp = fields.compatibility;
  if (typeof comp === "string" && (unquote(comp).length < 1 || unquote(comp).length > 500)) errs.push("compatibility must be 1-500 chars");
  const meta = fields.metadata;
  if (meta !== undefined && typeof meta !== "object") errs.push("metadata must be a map");
  else if (meta) {
    for (const [k, v] of Object.entries(meta)) if (v === "" || v.startsWith("[")) errs.push(`metadata.${k} must be a string (spec)`);
  }
  if (typeof fields["allowed-tools"] === "object") errs.push("allowed-tools must be one space-separated string");

  const body = lines.slice(end + 1);
  const text = body.join("\n");
  if (lines.length >= 500) errs.push(`SKILL.md is ${lines.length} lines (spec: under 500)`);
  else if (lines.length > 200) warns.push(`SKILL.md is ${lines.length} lines (tmb aims for ~200)`);
  const approxTokens = Math.floor(text.length / 4);
  if (approxTokens > 5000) errs.push(`body is about ${approxTokens} tokens (spec: under 5000)`);
  for (const part of ["## Examples", "## Troubleshooting"]) if (!text.includes(part)) warns.push(`no '${part}' section (Guide p.12)`);
  if (!text.includes("## Instructions")) warns.push("no '## Instructions' section (Guide p.12 template)");

  // F1: phases only when there are two or more; steps sit one level under a phase and number on
  const outside = body.filter((_, k) => body.slice(0, k + 1).filter((l) => l.trimStart().startsWith("```")).length % 2 === 0);
  const phases = outside.filter((l) => /^### Phase \d+:/.test(l)).length;
  if (phases === 1) warns.push("one phase heading; with one phase use steps only (F1)");
  if (phases >= 2) {
    if (outside.some((l) => /^### Step \d+:/.test(l))) warns.push("phases with '### Step' headings; steps under a phase are '#### Step N:' (F1)");
    const nums = outside.flatMap((l) => l.match(/^#### Step (\d+):/)?.[1] ?? []).map(Number);
    if (nums.some((n, k) => n !== k + 1)) warns.push("steps do not number on across phases 1, 2, 3... (F1)");
  }

  const shipped = folder.split(sep).includes("prompts");
  let callsMcp = false;
  let inFence = false;
  let inExamples = false; // examples summarise a run; E2 applies to the steps
  body.forEach((ln, idx) => {
    const i = idx + end + 2;
    if (ln.trimStart().startsWith("```")) inFence = !inFence;
    if (/^## /.test(ln)) inExamples = ln.startsWith("## Examples");
    for (const m of ln.matchAll(/Call MCP tool:\s*`([^`]+)`/g)) {
      callsMcp = true;
      const quoted = ln.slice(Math.max(0, (m.index ?? 0) - 2), m.index) === "``"; // the format itself, quoted
      if (tools && !tools.has(m[1]!) && !inFence && !quoted) errs.push(`line ${i}: Call MCP tool name '${m[1]}' is not in tmb's catalog`);
    }
    if (!inFence && EMPHASIS.test(ln)) {
      if (!ln.includes("`")) warns.push(`line ${i}: emphasis with no named script, tool or command behind it (F11)`);
      if (ln.includes("!!")) warns.push(`line ${i}: '!!' adds nothing (F11)`);
    }
    if (/\bCall `[a-z_]+`/.test(ln)) warns.push(`line ${i}: 'Call \`x\`' without 'MCP tool:' (E2)`);
    if (tools && !inFence && !inExamples && !ln.includes("Call MCP tool")) {
      for (const m of ln.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
        if (tools.has(m[1]!) && /^\s*(\d+\.|-|\|)/.test(ln) && /\b(with|call|use|end it|run)\b/i.test(ln)) {
          warns.push(`line ${i}: tool \`${m[1]}\` used in a step without 'Call MCP tool:' (E2)`);
        }
      }
    }
    if (shipped && /\b(tmb|tmb-rc|tmb-dev) [a-z]/.test(ln)) warns.push(`line ${i}: names tmb's CLI; a skill reaches tmb through its tools (E11)`);
    if (shipped && HOST_WORDS.test(ln)) errs.push(`line ${i}: host name in a shipped prompt`);
  });
  if (callsMcp && !(typeof meta === "object" && meta["mcp-server"])) {
    warns.push("calls MCP tools but has no metadata.mcp-server (C8)");
  }

  for (const m of text.matchAll(/\]\(([^)#\s]+)\)/g)) {
    const target = m[1]!;
    if (target.includes("://")) continue;
    if (!existsSync(join(folder, target))) errs.push(`link to missing file ${target}`);
    else if (target.split("/").length > 2) warns.push(`link ${target} is more than one level deep (spec)`);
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
