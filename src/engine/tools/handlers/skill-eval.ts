// The planner's two skill evaluation tools: skill_eval checks a skill folder and starts the host's
// evaluation of it, returning at once with a run id; skill_eval_report reads that run, which takes
// minutes. The host does the evaluating; the engine checks the folder, as an install does, so no checker
// script ships.
import { ValueError, type Actor, type Store } from "../../record/index.ts";
import { type OperationContext, type SkillEvalCase, type SkillEvaluator } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { checkSkillFolder } from "../../team/index.ts";

export const NO_EVALUATOR = "skill_eval: this host has no skill evaluation yet";

function evaluatorOf(context: OperationContext): SkillEvaluator {
  if (context.skillEvaluator === undefined) throw new HandlerError("refused", NO_EVALUATOR);
  return context.skillEvaluator;
}

/** The skill's folder, checked with its test cases; a refusal names every fault. */
function checkedFolder(projectDir: string, skillDir: string): string {
  try {
    return checkSkillFolder(projectDir, skillDir, { testCase: true, filesOnly: false });
  } catch (error) {
    if (error instanceof ValueError) throw new HandlerError("refused", `skill_eval: ${error.message}`);
    throw error;
  }
}

// --- skill_eval -----------------------------------------------------------------------

export const skillEvalSchema: InputSchema = {
  type: "object",
  properties: {
    skill_dir: { type: "string", description: "The skill's folder from the project's root, as .tmb/skills/my-skill for a draft.", pattern: NOT_BLANK },
    runs: { type: "integer", description: "Times each case runs with and without the skill; the host's default if left out.", minimum: 1, maximum: 100 },
    model: { type: "string", description: "The model that runs every case, with and without the skill; the host's default if left out.", pattern: NOT_BLANK },
  },
  required: ["skill_dir"],
  additionalProperties: false,
};

type SkillEvalInput = { skill_dir: string; runs?: number; model?: string };

export type SkillEvalResult = { run_id: string; skill_dir: string };

export async function skillEval(_store: Store, _actor: Actor, input: unknown, context: OperationContext): Promise<SkillEvalResult> {
  const evaluator = evaluatorOf(context);
  const given = validateInput<SkillEvalInput>("skill_eval", skillEvalSchema, input);
  const skillDir = checkedFolder(context.projectDir, given.skill_dir);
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
  | { run_id: string; state: "running"; started_at: string; running_seconds: number | null; cases: SkillEvalCaseResult[]; case_count: number }
  | { run_id: string; state: "done"; cases: SkillEvalCaseResult[]; with_skill: number; without_skill: number; delta: number; report_path: string }
  | { run_id: string; state: "failed"; error: string; cases?: SkillEvalCaseResult[] };

const caseResults = (cases: readonly SkillEvalCase[]): SkillEvalCaseResult[] =>
  cases.map((one) => ({ name: one.name, with_skill: one.withSkill, without_skill: one.withoutSkill, delta: one.delta }));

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
      return { run_id, state: "running", started_at: read.startedAt, running_seconds: secondsSince(read.startedAt, Date.now()), cases: caseResults(read.cases), case_count: read.caseCount };
    case "done":
      return {
        run_id,
        state: "done",
        cases: caseResults(read.cases),
        with_skill: read.withSkill,
        without_skill: read.withoutSkill,
        delta: read.delta,
        report_path: read.reportPath,
      };
    case "failed":
      return { run_id, state: "failed", error: read.error, ...(read.cases === undefined ? {} : { cases: caseResults(read.cases) }) };
  }
}
