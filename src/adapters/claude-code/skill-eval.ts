// skill_eval on Claude Code: runs a skill's cases with `claude plugin eval`, twice, in plugins of
// one name that both declare tmb's server, one with the skill and one without, so the baseline is
// tmb without the skill rather than no tmb at all (trustmybot/tmb#614). Each case runs in a fresh,
// initialized tmb copy of the project's base-branch tree, with the project's base branch, review
// mode and checks written into the copy's config file; in a workspace, a copy of the whole workspace:
// the root's own files and each managed repo's base-branch tree (trustmybot/tmb#713). A run is detached and
// writes its results into its own folder in tmb's state; `read` looks at that folder.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  configFileContents,
  configFilePath,
  DEFAULT_HOST_ROLE,
  HandlerError,
  hashOnDisk,
  openProjectStore,
  PROJECT_DIR_NAME,
  readSettings,
  type RepoPolicies,
  type SkillEvalCase,
  type SkillEvalScores,
  type SkillEvalStart,
  type SkillEvalState,
  type SkillEvaluator,
  UNATTENDED_VARIABLE,
  workingRepos,
} from "../../engine/index.ts";
import { HOST_COMMAND, HOST_ID, pluginToolName, SERVER_KEY, SKILL_EVAL } from "./host.ts";
import { commandOfEntry } from "./local-scope.ts";
import { SERVER_WORDS } from "./mcp-json.ts";
import type { ToolServer } from "./tool-server.ts";

/** The project settings a case's scaffold writes into its copy's config file. */
type ScaffoldSettings = { baseBranch: string; checks: readonly string[] };

/** A workspace's settings a case's scaffold copies: no base branch of its own, its repos as recorded instead. */
type WorkspaceScaffoldSettings = { checks: readonly string[] | null; repos: RepoPolicies };

/**
 * Names under a workspace root its scaffold never copies, wherever they are: git's own, installed
 * dependencies, tmb's records, and env files that hold secrets.
 */
const NEVER_COPIED = [".git", "node_modules", PROJECT_DIR_NAME, ".env", ".env.*"] as const;

/** Paths in a .claude folder, at any depth, the scaffold never copies: the user's local settings, hooks and worktrees. */
const NEVER_COPIED_CLAUDE = ["settings.local.json", "hooks", "worktrees"] as const;

/** The root's MCP config file, which the scaffold copies without its servers' env and headers values. */
const MCP_JSON = ".mcp.json";

/** The line that ends the sanitized .mcp.json's text in the workspace scaffold script. */
const MCP_JSON_END = "TMB_MCP_JSON_END";

/** What a run's folder records of it, for `read` and `lastScores`; an older build's run has no hash of the skill's files. */
type RunRecord = { startedAt: string; skill: string; sha256?: string; arms: string[] };

/** The lines of an arm's error output `read` returns when it fails. */
const ERROR_TAIL_LINES = 20;

function refuse(message: string): never {
  throw new HandlerError("refused", `skill_eval: ${message}`);
}

/** The line that ends the config file's text in the scaffold script. */
const CONFIG_END = "TMB_CONFIG_END";

function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** tmb's server entry for the project, and the tmb command it runs the server with. */
function tmbServer(projectDir: string, toolServer: ToolServer): { entry: { command: string; args: string[] }; tmbCommand: string[] } {
  const entry = toolServer.entry(projectDir);
  const fix = "run `tmb init` in the project so tmb's tool server is registered, then evaluate again";
  if (entry === null) refuse(`Claude Code's config for the project does not register the ${SERVER_KEY} tool server; ${fix}`);
  const words = commandOfEntry(entry);
  if (words === null) refuse(`the project's ${SERVER_KEY} tool server entry has no command and string args; ${fix}`);
  const [command, ...args] = words as [string, ...string[]];
  const tail = args.slice(-SERVER_WORDS.length);
  if (tail.length !== SERVER_WORDS.length || tail.some((arg, index) => arg !== SERVER_WORDS[index])) {
    refuse(`the project's ${SERVER_KEY} tool server entry does not end with \`${SERVER_WORDS.join(" ")}\`; ${fix}`);
  }
  return { entry: { command, args }, tmbCommand: [command, ...args.slice(0, -SERVER_WORDS.length)] };
}

/** The base branch and checks, read from the project's record; a workspace's repos instead of its base branch. */
function scaffoldSettings(projectDir: string): ScaffoldSettings | WorkspaceScaffoldSettings {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) refuse(`the project's tmb record cannot be opened (${opened.error.message}); run \`tmb init\` in the project, then evaluate again`);
  try {
    const settings = readSettings(opened.store);
    if (settings.repos !== null) {
      for (const name of workingRepos(settings.repos)) {
        if (settings.repos[name]!.base_branch === undefined) {
          refuse(`the workspace repo ${name} has no base branch set; ask the planner to set it with settings_set, or set it in .tmb/config.toml, then evaluate again`);
        }
      }
      return { checks: settings.checks, repos: settings.repos };
    }
    if (settings.base_branch === null) {
      refuse("the project's base branch is not set; ask the planner to set it with settings_set, or set it in .tmb/config.toml, then evaluate again");
    }
    return { baseBranch: settings.base_branch, checks: settings.checks ?? [] };
  } finally {
    opened.store.close();
  }
}

/** git's arguments for the commit a scaffold makes of a tree it extracted, so tmb init finds a repo with its base branch. */
const SCAFFOLD_COMMIT = "-c user.name=tmb -c user.email=tmb@localhost commit -q --allow-empty -m 'tmb skill eval scaffold'";

/** The lines that run tmb init in the copy, with a throwaway Claude Code config: the user's own must not keep an entry for a folder that goes away. */
function initLines(tmb: string): string[] {
  return ['claude_config="$(mktemp -d "${TMPDIR:-/tmp}/tmb-claude.XXXXXX")"', `trap 'rm -rf "$claude_config"' EXIT`, `CLAUDE_CONFIG_DIR="$claude_config" ${tmb} init --host ${shellQuote(HOST_ID)}`];
}

/** The line that runs the case's own scaffold, when it has one. */
function ownScriptLine(ownScript: string): string {
  return path.isAbsolute(ownScript) ? `bash ${shellQuote(ownScript)}` : `bash "$here"/${shellQuote(ownScript)}`;
}

/** A path as a `find -path` pattern that matches it alone: its glob characters escaped. */
function literalFindPath(file: string): string {
  return file.replace(/[*?[\]\\]/g, "\\$&");
}

/**
 * The root's .mcp.json with every server entry's env and headers removed, so no token reaches the
 * copy; null when it is missing or not valid JSON, so the copy goes without it.
 */
function mcpJsonWithoutSecrets(projectDir: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.join(projectDir, MCP_JSON), "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const file = parsed as Record<string, unknown>;
  const servers = file.mcpServers;
  if (typeof servers === "object" && servers !== null && !Array.isArray(servers)) {
    const kept: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(servers)) {
      if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
        const { env: _env, headers: _headers, ...rest } = entry as Record<string, unknown>;
        kept[name] = rest;
      } else {
        kept[name] = entry;
      }
    }
    file.mcpServers = kept;
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The script each case's scaffold runs in a workspace: the root's own files as they are on disk,
 * without its repo folders, tmb's records, .git, node_modules, env files and the user's local Claude
 * settings, and its .mcp.json without servers' env and headers; each managed repo's base-branch tree
 * as a fresh repo in its own folder; tmb init with the workspace's settings; then the case's own scaffold.
 */
function workspaceScaffoldScript(projectDir: string, tmbCommand: readonly string[], settings: WorkspaceScaffoldSettings, ownScript: string | null): string {
  const tmb = tmbCommand.map(shellQuote).join(" ");
  const config = configFileContents({
    host_roles: { [HOST_ID]: DEFAULT_HOST_ROLE },
    ...(settings.checks !== null && settings.checks.length > 0 ? { checks: [...settings.checks] } : {}),
    repos: settings.repos,
  });
  // find prunes what the root does not own or must not share; tar copies the rest, each entry alone, keeping modes.
  // Repo names are matched as literal paths, never as globs.
  const pruned = [MCP_JSON, ...Object.keys(settings.repos)].map((name) => `-path ${shellQuote(literalFindPath(`./${name}`))}`);
  const anywhere = NEVER_COPIED.map((name) => `-name ${shellQuote(name)}`);
  const claude = NEVER_COPIED_CLAUDE.map((name) => `-path ${shellQuote(`*/.claude/${name}`)}`);
  const mcpJson = mcpJsonWithoutSecrets(projectDir);
  const lines = [
    "#!/usr/bin/env bash",
    "# Written by tmb skill_eval: builds an initialized tmb copy of the workspace, its root's own files and each repo's base-branch tree, with the workspace's settings, then runs the case's own scaffold.",
    "set -eu",
    "set -o pipefail",
    'here="$(cd "$(dirname "$0")" && pwd)"',
    `(cd ${shellQuote(projectDir)} && find . \\( ${[...pruned, ...anywhere, ...claude].join(" -o ")} \\) -prune -o ! -path . -print0 | tar --null --no-recursion -T - -cf -) | tar -xf -`,
  ];
  if (mcpJson !== null) lines.push(`cat > ${shellQuote(`./${MCP_JSON}`)} <<'${MCP_JSON_END}'`, `${mcpJson}${MCP_JSON_END}`);
  for (const name of workingRepos(settings.repos)) {
    // The ./ prefix keeps a name starting with - from being read as an option.
    const folder = shellQuote(`./${name}`);
    const base = shellQuote(settings.repos[name]!.base_branch!);
    lines.push(
      `mkdir -p ${folder}`,
      `git -C ${shellQuote(path.join(projectDir, ...name.split("/")))} archive --format=tar ${base} | tar -xf - -C ${folder}`,
      `git -C ${folder} init -q -b ${base}`,
      `git -C ${folder} add -A`,
      `git -C ${folder} ${SCAFFOLD_COMMIT}`,
    );
  }
  lines.push(
    ...initLines(tmb),
    `mkdir -p ${shellQuote(PROJECT_DIR_NAME)}`,
    `cat > ${shellQuote(configFilePath(PROJECT_DIR_NAME))} <<'${CONFIG_END}'`,
    `${config}${CONFIG_END}`,
  );
  if (ownScript !== null) lines.push(ownScriptLine(ownScript));
  return `${lines.join("\n")}\n`;
}

/** The script each case's scaffold runs: the project's base-branch tree as a fresh tmb project, then the case's own scaffold. */
function scaffoldScript(projectDir: string, tmbCommand: readonly string[], settings: ScaffoldSettings, ownScript: string | null): string {
  const tmb = tmbCommand.map(shellQuote).join(" ");
  const base = shellQuote(settings.baseBranch);
  // The copy's whole config file, written by the engine's own writer: the host and its role as init
  // records them, and the project's base branch and checks.
  const config = configFileContents({
    host_roles: { [HOST_ID]: DEFAULT_HOST_ROLE },
    base_branch: settings.baseBranch,
    checks: [...settings.checks],
  });
  const lines = [
    "#!/usr/bin/env bash",
    "# Written by tmb skill_eval: builds an initialized tmb copy of the project's base-branch tree with the project's settings, then runs the case's own scaffold.",
    "set -eu",
    'here="$(cd "$(dirname "$0")" && pwd)"',
    `git -C ${shellQuote(projectDir)} archive --format=tar ${base} | tar -xf -`,
    `git init -q -b ${base}`,
    "git add -A",
    `git ${SCAFFOLD_COMMIT}`,
    ...initLines(tmb),
    `mkdir -p ${shellQuote(PROJECT_DIR_NAME)}`,
    `cat > ${shellQuote(configFilePath(PROJECT_DIR_NAME))} <<'${CONFIG_END}'`,
    `${config}${CONFIG_END}`,
  ];
  if (ownScript !== null) lines.push(ownScriptLine(ownScript));
  return `${lines.join("\n")}\n`;
}

/** Folders under a copied evals/ that may hold a case: every folder but the eval's own. */
function caseFolders(evalsDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (SKILL_EVAL.notCases as readonly string[]).includes(entry.name)) continue;
      const folder = path.join(dir, entry.name);
      if (existsSync(path.join(folder, SKILL_EVAL.casePrompt))) found.push(folder);
      else walk(folder);
    }
  };
  walk(evalsDir);
  return found;
}

/** The built-in tools `claude plugin eval` withholds from a case unless --allow-tools grants them; the others need no grant. */
const GATED_BUILT_IN_TOOLS = ["Bash", "Write", "Edit", "WebFetch"] as const;

/** The gated built-in tools a prompt.md's settings block lists in allowed_tools. */
function gatedToolsNamed(block: string): string[] {
  let settings: unknown;
  try {
    settings = Bun.YAML.parse(block);
  } catch {
    return [];
  }
  if (typeof settings !== "object" || settings === null) return [];
  const allowed = (settings as Record<string, unknown>).allowed_tools;
  if (!Array.isArray(allowed)) return [];
  return GATED_BUILT_IN_TOOLS.filter((tool) => allowed.includes(tool));
}

/**
 * Renames tmb's tools in a prompt.md's settings block to the plugin's names; returns the tools the
 * case needs granted: the plugin names it uses and the gated built-in tools it allows.
 */
function translatePrompt(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---)/u.exec(text);
  if (match === null) return [];
  const prefix = SKILL_EVAL.projectToolPrefix;
  const named = new RegExp(`(?<![A-Za-z0-9_])${prefix}([A-Za-z0-9_-]+)`, "gu");
  const tools = new Set<string>();
  const block = match[2]!.replace(named, (_whole, tool: string) => {
    const renamed = pluginToolName(SKILL_EVAL.pluginName, SERVER_KEY, tool);
    tools.add(renamed);
    return renamed;
  });
  writeFileSync(file, `${match[1]}${block}${match[3]}${text.slice(match[0].length)}`);
  return [...tools, ...gatedToolsNamed(block)];
}

/** Points a case's case.yaml at tmb's scaffold, which then runs the case's own one; writes the case.yaml when there is none. */
function useScaffold(caseDir: string, write: (ownScript: string | null) => string): void {
  const file = path.join(caseDir, SKILL_EVAL.caseFile);
  const parsed: unknown = existsSync(file) ? Bun.YAML.parse(readFileSync(file, "utf8")) : { schema_version: SKILL_EVAL.caseVersion, name: path.basename(caseDir) };
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) refuse(`${path.basename(caseDir)}/${SKILL_EVAL.caseFile} is not a set of \`key: value\` fields; fix it, then evaluate again`);
  const caseYaml = parsed as Record<string, unknown>;
  const context = typeof caseYaml.context === "object" && caseYaml.context !== null ? (caseYaml.context as Record<string, unknown>) : {};
  const own = typeof context.scaffold_script === "string" && context.scaffold_script.trim() !== "" ? context.scaffold_script : null;
  const script = path.join(caseDir, SKILL_EVAL.scaffoldScript);
  writeFileSync(script, write(own));
  chmodSync(script, 0o755);
  caseYaml.context = { ...context, scaffold_script: SKILL_EVAL.scaffoldScript };
  writeFileSync(file, Bun.YAML.stringify(caseYaml, null, 2));
}

/** One arm's plugin: tmb's server, the cases translated, and the skill when `withSkill`; returns the tools its cases need granted. */
function buildPlugin(dir: string, skillDir: string, withSkill: boolean, server: { command: string; args: string[] }, scaffold: (own: string | null) => string): string[] {
  mkdirSync(path.join(dir, path.dirname(SKILL_EVAL.pluginManifest)), { recursive: true });
  writeFileSync(path.join(dir, SKILL_EVAL.pluginManifest), `${JSON.stringify({ name: SKILL_EVAL.pluginName, version: "0.0.0", description: "A throwaway plugin tmb's skill_eval builds" }, null, 2)}\n`);
  writeFileSync(path.join(dir, ".mcp.json"), `${JSON.stringify({ mcpServers: { [SERVER_KEY]: server } }, null, 2)}\n`);
  const evalsFrom = path.join(skillDir, SKILL_EVAL.evalsDir);
  const resultsFrom = path.join(evalsFrom, "results");
  const evalsTo = path.join(dir, SKILL_EVAL.evalsDir);
  cpSync(evalsFrom, evalsTo, { recursive: true, filter: (source) => source !== resultsFrom });
  // The skill goes in without its evals/, so a with-skill run cannot read its own graders and
  // expected outcomes; the eval reads the cases from the plugin's own evals/ above.
  if (withSkill) cpSync(skillDir, path.join(dir, SKILL_EVAL.pluginSkillsDir, path.basename(skillDir)), { recursive: true, filter: (source) => source !== evalsFrom });
  const tools = new Set<string>();
  for (const caseDir of caseFolders(evalsTo)) {
    for (const tool of translatePrompt(path.join(caseDir, SKILL_EVAL.casePrompt))) tools.add(tool);
    useScaffold(caseDir, scaffold);
  }
  return [...tools].sort();
}

const armFiles = (runDir: string, arm: string) => ({
  json: path.join(runDir, `${arm}.json`),
  output: path.join(runDir, arm),
  report: path.join(runDir, arm, SKILL_EVAL.reportFile),
  stdout: path.join(runDir, `${arm}.stdout.log`),
  stderr: path.join(runDir, `${arm}.stderr.log`),
  exit: path.join(runDir, `${arm}.exit`),
});

/** The variables of tmb's own session that the eval and its cases must not inherit: tmb's unattended
 * mode is its session's own, and each case's project is its scaffold's copy, not this one. */
const NOT_INHERITED = [UNATTENDED_VARIABLE, "CLAUDE_PROJECT_DIR"] as const;

/** The server's environment without the variables the eval must not inherit. */
function evalEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const name of NOT_INHERITED) delete env[name];
  return env;
}

/** Starts `claude plugin eval` on one arm's plugin, detached, writing its exit status to a file once it ends. */
function startArm(runDir: string, arm: string, plugin: string, tools: readonly string[], request: SkillEvalStart): void {
  const files = armFiles(runDir, arm);
  const args = [...SKILL_EVAL.subcommand, plugin, ...SKILL_EVAL.fixedFlags, "--json", files.json, "--output-dir", files.output, "--report", files.report];
  if (request.runs !== undefined) args.push("--runs", String(request.runs));
  if (request.model !== undefined) args.push("--model", request.model);
  if (tools.length > 0) args.push("--allow-tools", tools.join(","));
  const log = openSync(path.join(runDir, `${arm}.start.log`), "w");
  try {
    // The shell outlives tmb's server, so the exit status is written even when the server has gone.
    const child = spawn("sh", ["-c", '"$@" >"$TMB_OUT" 2>"$TMB_ERR"; echo $? >"$TMB_EXIT"', "sh", HOST_COMMAND, ...args], {
      cwd: runDir,
      detached: true,
      stdio: ["ignore", log, log],
      env: evalEnvironment({ TMB_OUT: files.stdout, TMB_ERR: files.stderr, TMB_EXIT: files.exit }),
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

function newRunId(now: Date): string {
  return `${now.toISOString().replace(/[-:.]/gu, "")}-${randomBytes(3).toString("hex")}`;
}

/** The end of a file, a few lines, or "" when there is none. */
function tailOf(file: string): string {
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8").trimEnd().split(/\r?\n/u).slice(-ERROR_TAIL_LINES).join("\n");
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** An arm's result: each case's score by name, and the overall score. */
type ArmScores = { cases: Map<string, number>; overall: number };

function scoresOf(result: unknown): ArmScores | null {
  if (typeof result !== "object" || result === null) return null;
  const { cases, aggregates } = result as { cases?: unknown; aggregates?: { overallScore?: unknown } };
  const overall = aggregates?.overallScore;
  if (typeof overall !== "number" || !Array.isArray(cases)) return null;
  const scores = new Map<string, number>();
  for (const one of cases as { name?: unknown; id?: unknown; aggregates?: { score?: unknown } }[]) {
    const name = typeof one.name === "string" ? one.name : typeof one.id === "string" ? one.id : null;
    const score = one.aggregates?.score;
    if (name !== null && typeof score === "number") scores.set(name, score);
  }
  return { cases: scores, overall };
}

/** The difference of two scores, rounded so that floating point leaves no noise in it. */
const deltaOf = (withSkill: number, withoutSkill: number) => Math.round((withSkill - withoutSkill) * 1e6) / 1e6;

/** A run's folder from its id, which is the folder's path; null when it is no run of skill_eval. */
function runFolder(runId: string): string | null {
  if (!path.isAbsolute(runId)) return null;
  const dir = path.resolve(runId);
  const runs = path.dirname(dir);
  if (path.basename(runs) !== path.basename(SKILL_EVAL.runsDir) || path.basename(path.dirname(runs)) !== PROJECT_DIR_NAME) return null;
  return existsSync(path.join(dir, SKILL_EVAL.runFile)) ? dir : null;
}

/** The Claude Code skill evaluator. A run's id is its folder's path, so `read` finds it after tmb's server restarts. */
export class PluginEval implements SkillEvaluator {
  constructor(private readonly toolServer: ToolServer) {}

  start(request: SkillEvalStart): { runId: string } {
    const projectDir = path.resolve(request.projectDir);
    const skillDir = path.resolve(request.skillDir);
    const server = tmbServer(projectDir, this.toolServer);
    const settings = scaffoldSettings(projectDir);
    const now = new Date();
    const runDir = path.join(projectDir, SKILL_EVAL.runsDir, newRunId(now));
    mkdirSync(runDir, { recursive: true });
    const scaffold = (own: string | null) =>
      "repos" in settings ? workspaceScaffoldScript(projectDir, server.tmbCommand, settings, own) : scaffoldScript(projectDir, server.tmbCommand, settings, own);
    const sha256 = hashOnDisk(skillDir);
    const arms = [
      { arm: SKILL_EVAL.withSkill, withSkill: true },
      { arm: SKILL_EVAL.withoutSkill, withSkill: false },
    ];
    const built = arms.map(({ arm, withSkill }) => {
      const plugin = path.join(runDir, SKILL_EVAL.pluginsDir, arm);
      return { arm, plugin, tools: buildPlugin(plugin, skillDir, withSkill, server.entry, scaffold) };
    });
    const record: RunRecord = { startedAt: now.toISOString(), skill: skillDir, ...(sha256 === null ? {} : { sha256 }), arms: built.map(({ arm }) => arm) };
    writeFileSync(path.join(runDir, SKILL_EVAL.runFile), `${JSON.stringify(record, null, 2)}\n`);
    for (const { arm, plugin, tools } of built) startArm(runDir, arm, plugin, tools, request);
    return { runId: runDir };
  }

  read(runId: string): SkillEvalState {
    const runDir = runFolder(runId);
    if (runDir === null) return { state: "failed", error: `no skill_eval run has the id ${JSON.stringify(runId)}; pass the run_id skill_eval returned` };
    const record = readJsonFile(path.join(runDir, SKILL_EVAL.runFile)) as RunRecord;
    const scores = new Map<string, ArmScores>();
    let running = false;
    for (const arm of [SKILL_EVAL.withSkill, SKILL_EVAL.withoutSkill]) {
      const files = armFiles(runDir, arm);
      if (!existsSync(files.exit) || readFileSync(files.exit, "utf8").trim() === "") {
        running = true;
        continue;
      }
      const exitCode = Number(readFileSync(files.exit, "utf8").trim());
      const result = existsSync(files.json) ? scoresOf(readJsonFile(files.json)) : null;
      if (result === null) {
        const stderr = tailOf(files.stderr) || tailOf(files.stdout) || "(no output)";
        return { state: "failed", error: `the ${arm} run of \`${HOST_COMMAND} ${SKILL_EVAL.subcommand.join(" ")}\` exited with ${exitCode} and wrote no result:\n${stderr}` };
      }
      scores.set(arm, result);
    }
    if (running) return { state: "running", startedAt: record.startedAt };
    const withSkill = scores.get(SKILL_EVAL.withSkill)!;
    const withoutSkill = scores.get(SKILL_EVAL.withoutSkill)!;
    const names = [...new Set([...withSkill.cases.keys(), ...withoutSkill.cases.keys()])];
    const cases: SkillEvalCase[] = names.map((name) => {
      const one = withSkill.cases.get(name) ?? 0;
      const other = withoutSkill.cases.get(name) ?? 0;
      return { name, withSkill: one, withoutSkill: other, delta: deltaOf(one, other) };
    });
    return {
      state: "done",
      cases,
      withSkill: withSkill.overall,
      withoutSkill: withoutSkill.overall,
      delta: deltaOf(withSkill.overall, withoutSkill.overall),
      reportPath: armFiles(runDir, SKILL_EVAL.withSkill).report,
    };
  }

  lastScores(projectDir: string, name: string): SkillEvalScores | null {
    const runs = path.join(path.resolve(projectDir), SKILL_EVAL.runsDir);
    if (!existsSync(runs)) return null;
    // A run's folder is named by its start, so the names sort by time.
    for (const id of readdirSync(runs).sort().reverse()) {
      const runDir = path.join(runs, id);
      const record = readJsonFile(path.join(runDir, SKILL_EVAL.runFile)) as Partial<RunRecord> | null | undefined;
      if (typeof record?.skill !== "string" || typeof record.startedAt !== "string" || path.basename(record.skill) !== name) continue;
      const state = this.read(runDir);
      if (state.state === "done") return { startedAt: record.startedAt, withSkill: state.withSkill, withoutSkill: state.withoutSkill, sha256: record.sha256 ?? null };
    }
    return null;
  }
}
