// The planner's two skill evaluation tools: skill_eval checks a skill folder and starts the host's
// evaluation of it, returning at once with a run id; skill_eval_report reads that run, which takes
// minutes. The host does the evaluating; the engine checks the folder so no checker script ships.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext, type SkillEvaluator } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The longest SKILL.md, in lines. */
export const SKILL_MAX_LINES = 500;
/** The longest skill description, in characters. */
export const SKILL_DESCRIPTION_MAX = 1024;
/** The longest skill name, in characters. */
export const SKILL_NAME_MAX = 64;
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FENCE = "---";

export const NO_EVALUATOR = "skill_eval: this host has no skill evaluation yet; only Claude Code is covered so far";

function evaluatorOf(context: OperationContext): SkillEvaluator {
  if (context.skillEvaluator === undefined) throw new HandlerError("refused", NO_EVALUATOR);
  return context.skillEvaluator;
}

function refuse(file: string, problem: string, fix: string): never {
  throw new HandlerError("refused", `skill_eval: ${file}: ${problem}; ${fix}`);
}

/**
 * The frontmatter as strict YAML, the way the Agent Skills reference validator reads it, so an
 * unquoted value holding ": " is refused here as there. Text fields only; any other value is absent.
 */
function frontmatterFields(head: readonly string[], where: string): Map<string, string> {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(head.join("\n"));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    refuse(where, `the frontmatter is not valid YAML (${why})`, "quote a value that holds \": \", such as the description, in double quotes, or write it as a | block");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    refuse(where, "the frontmatter is not a set of `key: value` fields", "write it as `name: ...` and `description: ...` lines");
  }
  const fields = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") fields.set(key, value.trim());
  return fields;
}

/** Checks SKILL.md: its frontmatter, name, description and length. */
function checkSkillFile(skillDir: string, shown: string): void {
  const file = path.join(skillDir, "SKILL.md");
  const where = `${shown}/SKILL.md`;
  if (!existsSync(file) || !statSync(file).isFile()) refuse(where, "there is no SKILL.md", "write the skill's SKILL.md in its folder, then evaluate again");
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  if (lines[0]?.trim() !== FENCE) refuse(where, "the frontmatter is missing", `open the file with a ${FENCE} line, the name and description, and a closing ${FENCE} line`);
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === FENCE);
  if (end === -1) refuse(where, "the frontmatter is not closed", `end it with a ${FENCE} line after the description`);
  const head = lines.slice(1, end);
  if (head.some((line) => line.includes("<") || line.includes(">"))) {
    refuse(where, "the frontmatter holds < or >", "remove every < and > from the frontmatter, such as in the description (use a | block instead of >)");
  }
  const fields = frontmatterFields(head, where);
  const name = fields.get("name");
  const folder = path.basename(skillDir);
  if (name === undefined || name === "") refuse(where, "the frontmatter has no name", `add \`name: ${folder}\``);
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name)) {
    refuse(where, `the name ${JSON.stringify(name)} is not 1-${SKILL_NAME_MAX} characters of a-z, 0-9 and single hyphens, with no hyphen at either end`, "rename it, and its folder to match");
  }
  if (name !== folder) refuse(where, `the name ${JSON.stringify(name)} differs from its folder's name ${JSON.stringify(folder)}`, "make the name and the folder's name the same");
  const description = fields.get("description");
  if (description === undefined || description === "") refuse(where, "the frontmatter has no description", "add a description of what the skill does and when to use it");
  if (description.length > SKILL_DESCRIPTION_MAX) {
    refuse(where, `the description is ${description.length} characters, over ${SKILL_DESCRIPTION_MAX}`, `shorten it to ${SKILL_DESCRIPTION_MAX} characters or fewer`);
  }
  if (lines.length > SKILL_MAX_LINES) refuse(where, `it is ${lines.length} lines, over ${SKILL_MAX_LINES}`, "move detail into files under references/ and link them from SKILL.md");
}

/** Checks evals/: at least one case folder with a prompt.md and a case.yaml. */
function checkEvals(skillDir: string, shown: string): void {
  const evals = path.join(skillDir, "evals");
  const where = `${shown}/evals/`;
  const fix = "add a case folder under evals/ holding the case's prompt.md and case.yaml";
  if (!existsSync(evals) || !statSync(evals).isDirectory()) refuse(where, "there is no evals/ folder", fix);
  const cases = readdirSync(evals, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  const complete = cases.some((entry) => ["prompt.md", "case.yaml"].every((name) => existsSync(path.join(evals, entry.name, name))));
  if (!complete) refuse(where, cases.length === 0 ? "it holds no case folder" : "no case folder holds both prompt.md and case.yaml", fix);
}

/** The skill's folder, inside the project, checked; returns its absolute path. */
export function checkSkillFolder(projectDir: string, skillDir: string): string {
  const root = path.resolve(projectDir);
  const folder = path.resolve(root, skillDir);
  const relative = path.relative(root, folder);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    refuse(skillDir, "the folder is not inside the project", `name a skill folder inside ${root}, such as .claude/skills/<name>`);
  }
  if (!existsSync(folder) || !statSync(folder).isDirectory()) refuse(relative, "there is no such folder", "name the skill's folder as a path from the project's root");
  checkSkillFile(folder, relative);
  checkEvals(folder, relative);
  return folder;
}

// --- skill_eval -----------------------------------------------------------------------

export const skillEvalSchema: InputSchema = {
  type: "object",
  properties: {
    skill_dir: { type: "string", description: "The skill's folder, as a path from the project's root, such as .claude/skills/my-skill.", pattern: NOT_BLANK },
    runs: { type: "integer", description: "How many times each case runs with the skill and without it; the host's default when left out.", minimum: 1, maximum: 100 },
    model: { type: "string", description: "The model that judges the runs; the host's default when left out.", pattern: NOT_BLANK },
  },
  required: ["skill_dir"],
  additionalProperties: false,
};

type SkillEvalInput = { skill_dir: string; runs?: number; model?: string };

export type SkillEvalResult = { run_id: string; skill_dir: string };

export async function skillEval(_store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<SkillEvalResult> {
  const evaluator = evaluatorOf(context);
  const given = validateInput<SkillEvalInput>("skill_eval", skillEvalSchema, input);
  const skillDir = checkSkillFolder(context.projectDir, given.skill_dir);
  const { runId } = await evaluator.start({
    projectDir: context.projectDir,
    skillDir,
    ...(given.runs === undefined ? {} : { runs: given.runs }),
    ...(given.model === undefined ? {} : { model: given.model }),
  });
  return { run_id: runId, skill_dir: skillDir };
}

// --- skill_eval_report ----------------------------------------------------------------

export const skillEvalReportSchema: InputSchema = {
  type: "object",
  properties: {
    run_id: { type: "string", description: "The run_id skill_eval returned.", pattern: NOT_BLANK },
  },
  required: ["run_id"],
  additionalProperties: false,
};

type SkillEvalCaseResult = { name: string; with_skill: number; without_skill: number; delta: number };

export type SkillEvalReportResult =
  | { run_id: string; state: "running"; started_at: string; running_seconds: number | null }
  | { run_id: string; state: "done"; cases: SkillEvalCaseResult[]; with_skill: number; without_skill: number; delta: number; report_path: string }
  | { run_id: string; state: "failed"; error: string };

/** Whole seconds since `startedAt`, or null when it is no time. */
function secondsSince(startedAt: string, now: number): number | null {
  const started = Date.parse(startedAt);
  return Number.isNaN(started) ? null : Math.max(0, Math.floor((now - started) / 1000));
}

export async function skillEvalReport(_store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<SkillEvalReportResult> {
  const evaluator = evaluatorOf(context);
  const { run_id } = validateInput<{ run_id: string }>("skill_eval_report", skillEvalReportSchema, input);
  const read = await evaluator.read(run_id);
  switch (read.state) {
    case "running":
      return { run_id, state: "running", started_at: read.startedAt, running_seconds: secondsSince(read.startedAt, Date.now()) };
    case "done":
      return {
        run_id,
        state: "done",
        cases: read.cases.map((one) => ({ name: one.name, with_skill: one.withSkill, without_skill: one.withoutSkill, delta: one.delta })),
        with_skill: read.withSkill,
        without_skill: read.withoutSkill,
        delta: read.delta,
        report_path: read.reportPath,
      };
    case "failed":
      return { run_id, state: "failed", error: read.error };
  }
}
