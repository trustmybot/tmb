// Prompt cases: runs each skill's cases (tests/prompts/<skill>.ts) in a fresh prepared project with a
// real Claude Code session, and prints one PASS or FAIL line per case.
//   bun run test:prompts                           every case of every skill
//   bun run test:prompts tmb-planning              one skill's cases
//   bun run test:prompts tmb-planning/load-2       one case: load-<n>, skip-<n> or function
//   bun run test:prompts --baseline tmb-planning   also run each function case with the skill off
// TMB_BIN               the tmb to set up with (default: tmb on PATH)
// TMB_AGENT_MODEL       the model claude runs (default: haiku)
// TMB_PROMPT_MAX_TURNS  the turns a triggering case may take before it is cut off (default: 8)
// Needs a logged-in claude (or CLAUDE_CODE_OAUTH_TOKEN), git and bun. Exits 0 PASS, 1 FAIL, 2 when it cannot run.
//
// A skill counts as loaded when the session calls the Skill tool naming it, or reads its SKILL.md
// under .claude/skills/. A triggering case passes when the skill loaded (load-<n>) or did not
// (skip-<n>). A function case passes when its skill loaded and its check holds. A baseline run
// removes the skill's folder from the project, so the session cannot load it, and its result is
// shown beside the function case's without failing the run. A skill a role preloads (its case file's
// preloadedBy) also counts as loaded in a function case once the session starts that role's agent.
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { CODE_TOOLS, MODEL, Tmb, askClaude, bareOrigin, fail, fixtureProject, preflight, tempDir } from "../lib/driver.ts";
import { writeSettings } from "../lib/config.ts";
import { fakeGh } from "../lib/fake-gh.ts";
import type { Setup, SkillCases, ToolCall, Verdict } from "./cases.ts";
import codeGraphKnowledge from "./tmb-code-graph-knowledge.ts";
import codeReview from "./tmb-code-review.ts";
import docs from "./tmb-docs.ts";
import feedback from "./tmb-feedback.ts";
import onboarding from "./tmb-onboarding.ts";
import parallelSessions from "./tmb-parallel-sessions.ts";
import planning from "./tmb-planning.ts";
import programming from "./tmb-programming.ts";
import recovery from "./tmb-recovery.ts";
import truest from "./tmb-truest.ts";

const SKILLS: SkillCases[] = [codeGraphKnowledge, codeReview, docs, feedback, onboarding, parallelSessions, planning, programming, recovery, truest];
const FIXTURE = path.join(import.meta.dir, "../agent-run/fixtures/shop");
const BASE = "main";
const CHECK = "bun test";
const MAX_TURNS = process.env.TMB_PROMPT_MAX_TURNS || "8";
/** A triggering case only needs to see whether the skill loads: it may look things up, not change code or start a subagent. */
const TRIGGER_TOOLS = "Skill mcp__tmb__* Read Glob Grep";

type Case = { id: string; skill: string; kind: "load" | "skip" | "function"; message: string; setup: Setup; neighbour?: string; cases: SkillCases };

function allCases(): Case[] {
  return SKILLS.flatMap((cases) => [
    ...cases.load.map((c, i): Case => ({ id: `${cases.skill}/load-${i + 1}`, skill: cases.skill, kind: "load", message: c.message, setup: c.setup ?? cases.setup, cases })),
    ...cases.skip.map((c, i): Case => ({ id: `${cases.skill}/skip-${i + 1}`, skill: cases.skill, kind: "skip", message: c.message, setup: c.setup ?? cases.setup, neighbour: c.neighbour, cases })),
    ...(cases.function ? [{ id: `${cases.skill}/function`, skill: cases.skill, kind: "function" as const, message: cases.function.message, setup: cases.function.setup ?? cases.setup, cases }] : []),
  ]);
}

const args = process.argv.slice(2);
const baseline = args.includes("--baseline");
const filters = args.filter((arg) => arg !== "--baseline");
const known = allCases();
for (const filter of filters) {
  if (!known.some((c) => c.id === filter || c.skill === filter)) fail(`no skill or case named '${filter}'; the cases are:\n${known.map((c) => `  ${c.id}`).join("\n")}`);
}
const selected = filters.length === 0 ? known : known.filter((c) => filters.includes(c.id) || filters.includes(c.skill));

const tmbBin = preflight("prompt cases", ["git", "bun"]);
const logs = tempDir("tmb-prompt-cases-log", true);
let ghBin: string | null = null;

/** A fresh copy of the shop set up as `setup` asks. */
function prepare(setup: Setup, label: string): Tmb {
  const project = tempDir(`tmb-prompt-${label}`);
  const tmb = new Tmb(tmbBin, project);
  fixtureProject(FIXTURE, project, { base: BASE, name: "tmb prompt case", email: "prompt-case@example.com", message: "Add the shop" });
  if (setup === "truest") {
    bareOrigin(project, path.join(tempDir(`tmb-prompt-${label}-origin`), "origin.git"), BASE);
    if (!ghBin) {
      ghBin = fakeGh(tempDir("tmb-prompt-gh"), { url: "https://github.com/example/shop/pull/1" }).bin;
      process.env.PATH = `${ghBin}${path.delimiter}${process.env.PATH ?? ""}`;
    }
  }
  tmb.shown(["init"], `tmb init failed in ${project}`);
  if (setup !== "fresh") writeSettings(project, { base_branch: BASE, branching_strategy: setup === "agile" ? "feature-branch" : "github-flow", checks: [CHECK] });
  return tmb;
}

/** The tool calls of a stream-json session, in the order they were made, the subagents' among them. */
function toolCalls(stream: string): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const line of stream.split("\n")) {
    let event: { type?: string; message?: { content?: unknown } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type !== "assistant" || !Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (block.type === "tool_use" && block.name) calls.push({ name: block.name, input: block.input ?? {} });
    }
  }
  return calls;
}

/** The skills the session loaded: by the Skill tool, or by reading a SKILL.md under .claude/skills/. */
function skillsLoaded(calls: ToolCall[]): string[] {
  const loaded = new Set<string>();
  for (const call of calls) {
    if (call.name === "Skill" && typeof call.input.skill === "string") loaded.add(call.input.skill.replace(/^.*:/, ""));
    const file = call.input.file_path;
    if (call.name === "Read" && typeof file === "string") {
      const match = /\.claude[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/.exec(file);
      if (match) loaded.add(match[1]!);
    }
  }
  return [...loaded];
}

/** Whether the session ended at the max-turns cutoff, from the stream's closing result event. */
function cutOff(stream: string): boolean {
  return stream.split("\n").some((line) => {
    try {
      const event = JSON.parse(line) as { type?: string; subtype?: string };
      return event.type === "result" && event.subtype === "error_max_turns";
    } catch {
      return false;
    }
  });
}

type Run = { tmb: Tmb; calls: ToolCall[]; loaded: string[]; status: number; cutOff: boolean; log: string };

function session(c: Case, label: string, options: { skillOff?: boolean } = {}): Run {
  const tmb = prepare(c.setup, label);
  if (options.skillOff) rmSync(path.join(tmb.project, ".claude", "skills", c.skill), { recursive: true, force: true });
  const log = path.join(logs, `${label}.jsonl`);
  const stream = ["--output-format", "stream-json", "--verbose"];
  const status =
    c.kind === "function"
      ? askClaude(tmb.project, c.message, log, { allowedTools: `${CODE_TOOLS} Skill`, args: stream })
      : askClaude(tmb.project, c.message, log, { allowedTools: TRIGGER_TOOLS, args: [...stream, "--max-turns", MAX_TURNS] });
  const text = readFileSync(log, "utf8");
  const calls = toolCalls(text);
  return { tmb, calls, loaded: skillsLoaded(calls), status, cutOff: cutOff(text), log };
}

/** Whether the session started the agent of the role that preloads the case's skill. */
function startedPreloader(c: Case, calls: ToolCall[]): boolean {
  const role = c.cases.preloadedBy;
  return role !== undefined && calls.some((call) => (call.name === "Agent" || call.name === "Task") && call.input.subagent_type === role);
}

function judge(c: Case, run: Run): Verdict {
  const loaded = run.loaded.includes(c.skill) || (c.kind === "function" && startedPreloader(c, run.calls));
  const others = run.loaded.filter((name) => name !== c.skill);
  const seen = `loaded: ${run.loaded.join(", ") || "none"}`;
  if (run.calls.length === 0 && run.status !== 0) return { ok: false, detail: `claude exited ${run.status} with no tool call (log ${run.log})` };
  if (c.kind === "load") return { ok: loaded, detail: seen };
  if (c.kind === "skip") {
    const end = `claude exited ${run.status}${run.cutOff ? `, cut off at ${MAX_TURNS} turns` : ", not cut off"}`;
    return { ok: !loaded, detail: `${seen}; belongs to ${c.neighbour}${others.includes(c.neighbour!) ? " (loaded)" : ""}; ${end}` };
  }
  if (!loaded) return { ok: false, detail: `${c.skill} never loaded; ${seen}` };
  const check = c.cases.function!.check({ tmb: run.tmb, calls: run.calls, project: run.tmb.project });
  return { ok: check.ok, detail: `${check.detail}; ${seen}` };
}

console.log(`Prompt cases: ${selected.length} on ${MODEL}; session logs in ${logs}`);
const failed: string[] = [];
for (const c of selected) {
  const label = c.id.replace("/", "-");
  console.log(`\n${c.id} (${c.setup}): ${c.message}`);
  const run = session(c, label);
  const verdict = judge(c, run);
  console.log(`${verdict.ok ? "PASS" : "FAIL"} ${c.id}: ${verdict.detail}`);
  if (!verdict.ok) failed.push(c.id);
  if (c.kind === "function" && baseline && c.cases.function!.baseline) {
    const off = session(c, `${label}-baseline`, { skillOff: true });
    const check = c.cases.function!.check({ tmb: off.tmb, calls: off.calls, project: off.tmb.project });
    console.log(`BASELINE ${c.id} with ${c.skill} off: the check ${check.ok ? "held" : "did not hold"}: ${check.detail}`);
  }
}

console.log(`\n${selected.length - failed.length} of ${selected.length} cases passed.`);
if (failed.length > 0) fail(`these cases failed: ${failed.join(", ")}`);
console.log("PASS every case");
