// skill_eval on Claude Code: runs a skill's cases with `claude plugin eval`, twice, in plugins of
// one name that both declare tmb's server, one with the skill and one without, so the baseline is
// tmb without the skill rather than no tmb at all (trustmybot/tmb#614). A run is detached: its script
// builds one copy of the project's base-branch tree, or of a workspace's own files and each managed repo's
// base-branch tree (trustmybot/tmb#713), then evaluates one case after another in each arm. Each case runs
// in its own initialized tmb copy of that one. A run writes its results into its own folder in tmb's state,
// and `read` looks at that folder.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  HandlerError,
  hashOnDisk,
  openProjectStore,
  PROJECT_DIR_NAME,
  readSettings,
  type SkillEvalCase,
  type SkillEvalScores,
  type SkillEvalStart,
  type SkillEvalState,
  type SkillEvaluator,
  UNATTENDED_VARIABLE,
  workingRepos,
} from "../../engine/index.ts";
import { HOST_COMMAND, pluginToolName, SERVER_KEY, SKILL_EVAL } from "./host.ts";
import { commandOfEntry } from "./local-scope.ts";
import { SERVER_WORDS } from "./mcp-json.ts";
import { type CaseCommand, copyScript, type EvalSettings, runScript, scaffoldScript } from "./skill-eval-scripts.ts";
import type { ToolServer } from "./tool-server.ts";

/**
 * What a run's folder records of it, for `read` and `lastScores`: `cases` names the cases in the order of
 * their folders. An older build's run has no hash of the skill's files, or evaluated an arm's cases with one
 * command and has no `cases`.
 */
type RunRecord = { startedAt: string; skill: string; sha256?: string; arms: string[]; cases?: string[] };

/** The lines of a command's error output `read` returns when it fails. */
const ERROR_TAIL_LINES = 20;

function refuse(message: string): never {
  throw new HandlerError("refused", `skill_eval: ${message}`);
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
function evalSettings(projectDir: string): EvalSettings {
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

/** Folders under a copied evals/ that hold a case, in the eval's order: by path. */
function caseFolders(evalsDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (SKILL_EVAL.notCases as readonly string[]).includes(entry.name)) continue;
      const folder = path.join(dir, entry.name);
      if ([SKILL_EVAL.casePrompt, SKILL_EVAL.caseFile].some((file) => existsSync(path.join(folder, file)))) found.push(folder);
      else walk(folder);
    }
  };
  if (existsSync(evalsDir)) walk(evalsDir);
  return found.sort();
}

/** The built-in tools `claude plugin eval` withholds from a case unless --allow-tools grants them; the others need no grant. */
const GATED_BUILT_IN_TOOLS = ["Bash", "Write", "Edit", "WebFetch"] as const;

/** A prompt.md's settings block, up to its closing line, in its three parts. */
const SETTINGS_BLOCK = /^(---\r?\n)([\s\S]*?)(\r?\n---)/u;

/** The fields of a prompt.md's settings block; none when it is not valid YAML, which the eval reports. */
function settingsOf(block: string): Record<string, unknown> {
  try {
    const settings: unknown = Bun.YAML.parse(block);
    return typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The gated built-in tools a prompt.md's settings block lists in allowed_tools. */
function gatedToolsNamed(block: string): string[] {
  const allowed = settingsOf(block).allowed_tools;
  if (!Array.isArray(allowed)) return [];
  return GATED_BUILT_IN_TOOLS.filter((tool) => allowed.includes(tool));
}

/**
 * Renames tmb's tools in a prompt.md's settings block to the plugin's names; returns the tools the
 * case needs granted: the plugin names it uses and the gated built-in tools it allows.
 */
function translatePrompt(file: string): string[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  const match = SETTINGS_BLOCK.exec(text);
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

/** What a name may hold and still select itself alone as `--case`, which takes a glob: no glob character of any kind. */
const PLAIN_NAME = /^[^*?[\]{}()!@+\\\r\n]+$/u;

/** One case of a run: the name its files give it, and the name the eval selects it alone by. */
type EvalCase = { name: string; selector: string };

/**
 * Points a case's case.yaml at tmb's scaffold, which then runs the case's own one; writes the case.yaml when
 * there is none. A name that would select other cases too, or that an earlier case has, is replaced in the copy.
 */
function prepareCase(caseDir: string, taken: Set<string>, write: (ownScript: string | null) => string): EvalCase {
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

  // The eval takes a name in prompt.md's settings block over case.yaml's.
  const prompt = path.join(caseDir, SKILL_EVAL.casePrompt);
  const text = existsSync(prompt) ? readFileSync(prompt, "utf8") : "";
  const block = SETTINGS_BLOCK.exec(text);
  const settings = block === null ? {} : settingsOf(block[2]!);
  const name = [settings.name, caseYaml.name].find((one): one is string => typeof one === "string" && one !== "") ?? path.basename(caseDir);
  let selector = name;
  for (let n = taken.size + 1; !PLAIN_NAME.test(selector) || taken.has(selector); n++) selector = `case-${n}`;
  taken.add(selector);
  if (selector !== name) {
    caseYaml.name = selector;
    if (block !== null && "name" in settings) writeFileSync(prompt, `${block[1]}${Bun.YAML.stringify({ ...settings, name: selector }, null, 2)}${block[3]}${text.slice(block[0].length)}`);
  }
  writeFileSync(file, Bun.YAML.stringify(caseYaml, null, 2));
  return { name, selector };
}

/** One arm's plugin: tmb's server, the cases translated, and the skill when `withSkill`; returns its cases and the tools they need granted. */
function buildPlugin(dir: string, skillDir: string, withSkill: boolean, server: { command: string; args: string[] }, scaffold: (own: string | null) => string): { cases: EvalCase[]; tools: string[] } {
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
  const taken = new Set<string>();
  const cases = caseFolders(evalsTo).map((caseDir) => {
    for (const tool of translatePrompt(path.join(caseDir, SKILL_EVAL.casePrompt))) tools.add(tool);
    return prepareCase(caseDir, taken, scaffold);
  });
  return { cases, tools: [...tools].sort() };
}

/** The folder of a case's files in one arm, from the run's folder: named by the case's place among the run's cases, as a name may be no folder name. */
const caseFolder = (arm: string, index: number): string => path.join(arm, String(index + 1));

/** An arm's files in the folder of a run an older build started, whose command evaluated all of the arm's cases. */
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
function evalEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of NOT_INHERITED) delete env[name];
  return env;
}

/** The command that evaluates one case in one arm's plugin, writing its results into `folder`. */
function caseCommand(folder: string, plugin: string, selector: string, tools: readonly string[], request: SkillEvalStart): string[] {
  const { json, output, report } = SKILL_EVAL.caseFiles;
  const command = [HOST_COMMAND, ...SKILL_EVAL.subcommand, plugin, ...SKILL_EVAL.fixedFlags, "--case", selector];
  command.push("--json", path.join(folder, json), "--output-dir", path.join(folder, output), "--report", path.join(folder, report));
  if (request.runs !== undefined) command.push("--runs", String(request.runs));
  if (request.model !== undefined) command.push("--model", request.model);
  if (tools.length > 0) command.push("--allow-tools", tools.join(","));
  return command;
}

/** Starts the run's script, detached, so the run goes on to its end when tmb's server has gone. */
function startRun(runDir: string): void {
  const log = openSync(path.join(runDir, "run.log"), "w");
  try {
    spawn("bash", [SKILL_EVAL.runScript], { cwd: runDir, detached: true, stdio: ["ignore", log, log], env: evalEnvironment() }).unref();
  } finally {
    closeSync(log);
  }
}

/** The page that leads to the HTML report of every case in both arms; a case's links work once it has ended there. */
function reportPage(skill: string, cases: readonly string[]): string {
  const link = (arm: string, index: number) => `<td><a href="${path.join(caseFolder(arm, index), SKILL_EVAL.caseFiles.report)}">${arm}</a></td>`;
  const rows = cases.map((name, index) => `<tr><td>${Bun.escapeHTML(name)}</td>${link(SKILL_EVAL.withSkill, index)}${link(SKILL_EVAL.withoutSkill, index)}</tr>`);
  const title = `Evaluation of ${Bun.escapeHTML(skill)}`;
  return `<!DOCTYPE html>\n<meta charset="utf-8">\n<title>${title}</title>\n<h1>${title}</h1>\n<table>\n${rows.join("\n")}\n</table>\n`;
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

/** The mean of the cases' scores, as the eval's own overallScore is. */
const meanOf = (scores: readonly number[]): number => scores.reduce((sum, score) => sum + score, 0) / scores.length;

/** A command's exit status from the file it was written to; null while there is none. */
function exitStatus(file: string): string | null {
  const status = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  return status === "" ? null : status;
}

/** Where a run stands whose cases were each evaluated by a command of its own. */
function readRun(runDir: string, startedAt: string, names: readonly string[]): SkillEvalState {
  // Read first: a run that ended has written every case's files before.
  const hasEnded = existsSync(path.join(runDir, SKILL_EVAL.endedFile));
  const cases: SkillEvalCase[] = [];
  const missing: { what: string; output: string }[] = [];
  for (const [index, name] of names.entries()) {
    const [withSkill, withoutSkill] = [SKILL_EVAL.withSkill, SKILL_EVAL.withoutSkill].map((arm) => {
      const folder = path.join(runDir, caseFolder(arm, index));
      const { json, stdout, stderr, exit } = SKILL_EVAL.caseFiles;
      const status = exitStatus(path.join(folder, exit));
      const scores = status === null ? undefined : scoresOf(readJsonFile(path.join(folder, json)))?.cases;
      // The command selected one case; any other number is no result for it.
      if (scores?.size === 1) return [...scores.values()][0]!;
      const output = tailOf(path.join(folder, stderr)) || tailOf(path.join(folder, stdout)) || "(no output)";
      missing.push({ what: `case ${JSON.stringify(name)} ${arm}: ${status === null ? "the run stopped before it ended" : `exited with ${status}`}`, output });
      return null;
    }) as [number | null, number | null];
    if (withSkill !== null && withoutSkill !== null) cases.push({ name, withSkill, withoutSkill, delta: deltaOf(withSkill, withoutSkill) });
  }
  if (!hasEnded) return { state: "running", startedAt, cases, caseCount: names.length };
  if (exitStatus(path.join(runDir, SKILL_EVAL.copyExit)) !== "0") {
    return { state: "failed", error: `the run's copy of the project could not be built, so no case ran:\n${tailOf(path.join(runDir, SKILL_EVAL.copyLog)) || "(no output)"}`, cases };
  }
  if (missing.length > 0) {
    const command = `${HOST_COMMAND} ${SKILL_EVAL.subcommand.join(" ")}`;
    return { state: "failed", error: `\`${command}\` wrote no result for:\n${missing.map(({ what }) => what).join("\n")}\nThe first one's output:\n${missing[0]!.output}`, cases };
  }
  const withSkill = meanOf(cases.map((one) => one.withSkill));
  const withoutSkill = meanOf(cases.map((one) => one.withoutSkill));
  return { state: "done", cases, withSkill, withoutSkill, delta: deltaOf(withSkill, withoutSkill), reportPath: path.join(runDir, SKILL_EVAL.reportFile) };
}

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
    const settings = evalSettings(projectDir);
    const now = new Date();
    const runDir = path.join(projectDir, SKILL_EVAL.runsDir, newRunId(now));
    mkdirSync(runDir, { recursive: true });
    const scaffold = (own: string | null) => scaffoldScript(path.join(runDir, SKILL_EVAL.copyDir), server.tmbCommand, settings, own);
    const sha256 = hashOnDisk(skillDir);
    const arms = [
      { arm: SKILL_EVAL.withSkill, withSkill: true },
      { arm: SKILL_EVAL.withoutSkill, withSkill: false },
    ];
    const built = arms.map(({ arm, withSkill }) => {
      const plugin = path.join(runDir, SKILL_EVAL.pluginsDir, arm);
      return { arm, plugin, ...buildPlugin(plugin, skillDir, withSkill, server.entry, scaffold) };
    });
    const names = built[0]!.cases.map(({ name }) => name);
    if (names.length === 0) refuse(`${path.join(skillDir, SKILL_EVAL.evalsDir)} holds no case; add one, then evaluate again`);
    const commands = built.map(({ arm, plugin, cases, tools }) =>
      cases.map(({ selector }, index): CaseCommand => {
        const folder = caseFolder(arm, index);
        return { folder, command: caseCommand(path.join(runDir, folder), plugin, selector, tools, request) };
      }),
    );
    const record: RunRecord = { startedAt: now.toISOString(), skill: skillDir, ...(sha256 === null ? {} : { sha256 }), arms: built.map(({ arm }) => arm), cases: names };
    writeFileSync(path.join(runDir, SKILL_EVAL.runFile), `${JSON.stringify(record, null, 2)}\n`);
    writeFileSync(path.join(runDir, SKILL_EVAL.reportFile), reportPage(path.basename(skillDir), names));
    writeFileSync(path.join(runDir, SKILL_EVAL.copyScript), copyScript(projectDir, settings));
    writeFileSync(path.join(runDir, SKILL_EVAL.runScript), runScript(commands));
    startRun(runDir);
    return { runId: runDir };
  }

  read(runId: string): SkillEvalState {
    const runDir = runFolder(runId);
    if (runDir === null) return { state: "failed", error: `no skill_eval run has the id ${JSON.stringify(runId)}; pass the run_id skill_eval returned` };
    const record = readJsonFile(path.join(runDir, SKILL_EVAL.runFile)) as RunRecord;
    if (record.cases !== undefined) return readRun(runDir, record.startedAt, record.cases);
    const scores = new Map<string, ArmScores>();
    let running = false;
    for (const arm of [SKILL_EVAL.withSkill, SKILL_EVAL.withoutSkill]) {
      const files = armFiles(runDir, arm);
      const exitCode = exitStatus(files.exit);
      if (exitCode === null) {
        running = true;
        continue;
      }
      const result = existsSync(files.json) ? scoresOf(readJsonFile(files.json)) : null;
      if (result === null) {
        const stderr = tailOf(files.stderr) || tailOf(files.stdout) || "(no output)";
        return { state: "failed", error: `the ${arm} run of \`${HOST_COMMAND} ${SKILL_EVAL.subcommand.join(" ")}\` exited with ${exitCode} and wrote no result:\n${stderr}` };
      }
      scores.set(arm, result);
    }
    if (running) return { state: "running", startedAt: record.startedAt, cases: [], caseCount: caseFolders(path.join(runDir, SKILL_EVAL.pluginsDir, SKILL_EVAL.withSkill, SKILL_EVAL.evalsDir)).length };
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
