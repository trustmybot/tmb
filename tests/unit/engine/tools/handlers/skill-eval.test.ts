// skill_eval and skill_eval_report: the planner checks a skill folder and starts the host's
// evaluation of it, then reads the run by its id. The host's evaluator is a fake here.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NO_EVALUATOR, OPERATIONS, type SkillEvalStart, type SkillEvalState, type SkillEvaluator } from "../../../../../src/engine/tools/handlers/index.ts";
import { DEFAULT_ROLES } from "../../../../../src/engine/gates/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { asyncRefusal as refusal } from "../../../../lib/refusal.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "test" };
const SKILL = ".claude/skills/my-skill";

type FakeEvaluator = SkillEvaluator & { started: SkillEvalStart[]; state: SkillEvalState };

function fakeEvaluator(state: SkillEvalState = { state: "running", startedAt: new Date().toISOString(), cases: [], caseCount: 1 }): FakeEvaluator {
  const fake: FakeEvaluator = {
    started: [],
    state,
    start(request) {
      fake.started.push(request);
      return { runId: "run-1" };
    },
    async read(runId) {
      if (runId !== "run-1") throw new Error(`no run ${runId}`);
      return fake.state;
    },
  };
  return fake;
}

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-skill-eval-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const VALID_HEAD = ["---", "name: my-skill", "description: Does one thing. Use when the user asks for it.", "---"];

/** Writes a skill folder: SKILL.md from `lines`, and one complete case unless `cases` says otherwise. */
function writeSkill(lines: readonly string[] | null = [...VALID_HEAD, "# My skill", ""], cases: Record<string, string[]> = { "first-case": ["prompt.md", "case.yaml"] }, dir = SKILL): string {
  const folder = path.join(project, dir);
  mkdirSync(folder, { recursive: true });
  if (lines !== null) writeFileSync(path.join(folder, "SKILL.md"), lines.join("\n"));
  for (const [name, files] of Object.entries(cases)) {
    mkdirSync(path.join(folder, "evals", name), { recursive: true });
    for (const file of files) writeFileSync(path.join(folder, "evals", name, file), "x\n");
  }
  return folder;
}

const evaluate = (evaluator: SkillEvaluator | undefined, input: unknown, actor: Actor = PLANNER) =>
  OPERATIONS.skill_eval.run(store, actor, input, { projectDir: project, ...(evaluator ? { skillEvaluator: evaluator } : {}) });
const report = (evaluator: SkillEvaluator | undefined, input: unknown, actor: Actor = PLANNER) =>
  OPERATIONS.skill_eval_report.run(store, actor, input, { projectDir: project, ...(evaluator ? { skillEvaluator: evaluator } : {}) });

describe("skill_eval", () => {
  test("starts the evaluator on a valid folder and returns its run id", async () => {
    const folder = writeSkill();
    const evaluator = fakeEvaluator();
    const result = await evaluate(evaluator, { skill_dir: SKILL });
    expect(result).toEqual({ run_id: "run-1", skill_dir: folder });
    expect(evaluator.started).toEqual([{ projectDir: project, skillDir: folder }]);
  });

  test("passes runs and model through untouched", async () => {
    writeSkill();
    const evaluator = fakeEvaluator();
    await evaluate(evaluator, { skill_dir: SKILL, runs: 5, model: "sonnet" });
    expect(evaluator.started[0]).toMatchObject({ runs: 5, model: "sonnet" });
  });

  test("describes model as the model that runs the cases, not one that judges them", () => {
    const model = (OPERATIONS.skill_eval.inputSchema.properties as Record<string, { description: string }>).model!;
    expect(model.description).toMatch(/model that runs every case/);
    expect(model.description).not.toMatch(/judge/);
  });

  test("takes a quoted description holding a colon and a | block description", async () => {
    writeSkill(["---", "name: my-skill", 'description: "Writes code: tests first."', "---"]);
    expect(await evaluate(fakeEvaluator(), { skill_dir: SKILL })).toMatchObject({ run_id: "run-1" });
    writeSkill(["---", "name: my-skill", "description: |", "  Writes code.", "  Use it often.", "---"]);
    expect(await evaluate(fakeEvaluator(), { skill_dir: SKILL })).toMatchObject({ run_id: "run-1" });
  });

  const refusals: [string, () => void, RegExp][] = [
    ["a folder outside the project", () => undefined, /not inside the project/],
    ["a folder that does not exist", () => undefined, /no such folder/],
    ["a folder with no SKILL.md", () => writeSkill(null), /my-skill\/SKILL\.md: there is no SKILL\.md/],
    ["missing frontmatter", () => writeSkill(["# My skill", "name: my-skill"]), /SKILL\.md: the frontmatter is missing/],
    ["unclosed frontmatter", () => writeSkill(["---", "name: my-skill", "description: Does it."]), /SKILL\.md: the frontmatter is not closed/],
    ["no name", () => writeSkill(["---", "description: Does it.", "---"]), /SKILL\.md: the frontmatter has no name/],
    ["an upper-case name", () => writeSkill(["---", "name: My-Skill", "description: Does it.", "---"]), /SKILL\.md: the name "My-Skill" is not 1-64/],
    ["a double hyphen", () => writeSkill(["---", "name: my--skill", "description: Does it.", "---"]), /the name "my--skill" is not/],
    ["a leading hyphen", () => writeSkill(["---", "name: -my-skill", "description: Does it.", "---"]), /the name "-my-skill" is not/],
    ["a trailing hyphen", () => writeSkill(["---", "name: my-skill-", "description: Does it.", "---"]), /the name "my-skill-" is not/],
    ["a name over 64 characters", () => writeSkill(["---", `name: ${"a".repeat(65)}`, "description: Does it.", "---"]), /is not 1-64 characters/],
    ["a name that differs from the folder", () => writeSkill(["---", "name: other-skill", "description: Does it.", "---"]), /the name "other-skill" differs from its folder's name "my-skill"/],
    ["no description", () => writeSkill(["---", "name: my-skill", "---"]), /SKILL\.md: the frontmatter has no description/],
    ["a description over 1024 characters", () => writeSkill(["---", "name: my-skill", `description: ${"a".repeat(1025)}`, "---"]), /the description is 1025 characters, over 1024/],
    ["a < in the frontmatter", () => writeSkill(["---", "name: my-skill", "description: Use <tag> here.", "---"]), /SKILL\.md: the frontmatter holds < or >/],
    ["a > in the frontmatter", () => writeSkill(["---", "name: my-skill", "description: >", "  Folded.", "---"]), /SKILL\.md: the frontmatter holds < or >/],
    ["an unquoted description holding \": \"", () => writeSkill(["---", "name: my-skill", "description: Writes code: tests first.", "---"]), /SKILL\.md: the frontmatter is not valid YAML .*quote a value/],
    ["a SKILL.md over 500 lines", () => writeSkill([...VALID_HEAD, ...Array.from({ length: 497 }, (_, i) => `line ${i}`)]), /SKILL\.md: it is 501 lines, over 500/],
    ["no evals/ folder", () => writeSkill(undefined, {}), /my-skill\/evals\/: there is no evals\/ folder/],
    ["an empty evals/ folder", () => mkdirSync(path.join(writeSkill(undefined, {}), "evals")), /evals\/: it holds no case folder/],
    ["a case with no case.yaml", () => writeSkill(undefined, { one: ["prompt.md"] }), /evals\/: no case folder holds both prompt\.md and case\.yaml/],
    ["a case with no prompt.md", () => writeSkill(undefined, { one: ["case.yaml"] }), /no case folder holds both/],
  ];

  for (const [what, arrange, message] of refusals) {
    test(`refuses ${what}, naming the file and the problem`, async () => {
      arrange();
      const evaluator = fakeEvaluator();
      const dir = what === "a folder outside the project" ? "../elsewhere" : what === "a folder that does not exist" ? ".claude/skills/none" : SKILL;
      const error = await refusal(() => evaluate(evaluator, { skill_dir: dir }));
      expect(error.code).toBe("refused");
      expect(error.message).toMatch(message);
      expect(error.message).toMatch(/; \S/);
      expect(evaluator.started).toEqual([]);
    });
  }

  test("names every fault at once, each on its own line", async () => {
    writeSkill(["---", "name: Other", "---", ...Array.from({ length: 498 }, (_, i) => `line ${i}`)], {});
    const error = await refusal(() => evaluate(fakeEvaluator(), { skill_dir: SKILL }));
    expect(error.message.split("\n")).toEqual([
      expect.stringContaining('the name "Other" is not 1-64'),
      expect.stringContaining('the name "Other" differs from its folder\'s name "my-skill"'),
      expect.stringContaining("the frontmatter has no description"),
      expect.stringContaining("it is 501 lines, over 500"),
      expect.stringContaining("there is no evals/ folder"),
    ]);
  });

  test("runs on a draft's folder", async () => {
    const folder = writeSkill(undefined, undefined, ".tmb/skills/my-skill");
    expect(await evaluate(fakeEvaluator(), { skill_dir: ".tmb/skills/my-skill" })).toEqual({ run_id: "run-1", skill_dir: folder });
  });

  test("a SKILL.md of exactly 500 lines passes", async () => {
    writeSkill([...VALID_HEAD, ...Array.from({ length: 496 }, (_, i) => `line ${i}`)]);
    expect(await evaluate(fakeEvaluator(), { skill_dir: SKILL })).toMatchObject({ run_id: "run-1" });
  });

  test("one complete case among incomplete ones passes", async () => {
    writeSkill(undefined, { half: ["prompt.md"], whole: ["prompt.md", "case.yaml"] });
    expect(await evaluate(fakeEvaluator(), { skill_dir: SKILL })).toMatchObject({ run_id: "run-1" });
  });
});

describe("skill_eval_report", () => {
  test("returns a running run with how long it has run, the cases that ended so far and how many there are", async () => {
    const startedAt = new Date(Date.now() - 90_000).toISOString();
    const result = (await report(fakeEvaluator({ state: "running", startedAt, cases: [{ name: "first-case", withSkill: 0.9, withoutSkill: 0.4, delta: 0.5 }], caseCount: 3 }), { run_id: "run-1" })) as { state: string; started_at: string; running_seconds: number };
    expect(result).toMatchObject({ run_id: "run-1", state: "running", started_at: startedAt, cases: [{ name: "first-case", with_skill: 0.9, without_skill: 0.4, delta: 0.5 }], case_count: 3 });
    expect(result.running_seconds).toBeGreaterThanOrEqual(90);
    expect(result.running_seconds).toBeLessThan(120);
  });

  test("returns a done run's per-case and overall scores, delta and report path", async () => {
    const done: SkillEvalState = {
      state: "done",
      cases: [
        { name: "first-case", withSkill: 0.9, withoutSkill: 0.4, delta: 0.5 },
        { name: "second-case", withSkill: 0.6, withoutSkill: 0.7, delta: -0.1 },
      ],
      withSkill: 0.75,
      withoutSkill: 0.55,
      delta: 0.2,
      reportPath: "/tmp/report.md",
    };
    expect(await report(fakeEvaluator(done), { run_id: "run-1" })).toEqual({
      run_id: "run-1",
      state: "done",
      cases: [
        { name: "first-case", with_skill: 0.9, without_skill: 0.4, delta: 0.5 },
        { name: "second-case", with_skill: 0.6, without_skill: 0.7, delta: -0.1 },
      ],
      with_skill: 0.75,
      without_skill: 0.55,
      delta: 0.2,
      report_path: "/tmp/report.md",
    });
  });

  test("returns a failed run's error", async () => {
    expect(await report(fakeEvaluator({ state: "failed", error: "the judge timed out" }), { run_id: "run-1" })).toEqual({ run_id: "run-1", state: "failed", error: "the judge timed out" });
  });

  test("returns a failed run's cases that ended with scores beside its error", async () => {
    const failed: SkillEvalState = { state: "failed", error: "case two wrote no result", cases: [{ name: "one", withSkill: 1, withoutSkill: 0, delta: 1 }] };
    expect(await report(fakeEvaluator(failed), { run_id: "run-1" })).toEqual({
      run_id: "run-1",
      state: "failed",
      error: "case two wrote no result",
      cases: [{ name: "one", with_skill: 1, without_skill: 0, delta: 1 }],
    });
  });

  test("needs a run id", async () => {
    const error = await refusal(() => report(fakeEvaluator(), {}));
    expect(error.code).toBe("invalid_input");
  });
});

describe("with no evaluator from the host", () => {
  test("both tools refuse and say only Claude Code is covered so far", async () => {
    writeSkill();
    for (const run of [() => evaluate(undefined, { skill_dir: SKILL }), () => report(undefined, { run_id: "run-1" })]) {
      const error = await refusal(run);
      expect(error.code).toBe("refused");
      expect(error.message).toBe(NO_EVALUATOR);
      expect(error.message).toBe("skill_eval: this host has no skill evaluation yet");
    }
  });
});

describe("the skill.eval permission", () => {
  test("is the planner's only", () => {
    for (const [role, actions] of Object.entries(DEFAULT_ROLES)) expect(actions.includes("skill.eval")).toBe(role === "planner");
  });

  test("both tools take skill.eval and refuse the worker and the reviewer", async () => {
    expect(OPERATIONS.skill_eval.permission).toBe("skill.eval");
    expect(OPERATIONS.skill_eval_report.permission).toBe("skill.eval");
    writeSkill();
    for (const actor of [WORKER, REVIEWER]) {
      const evaluator = fakeEvaluator();
      for (const run of [() => evaluate(evaluator, { skill_dir: SKILL }, actor), () => report(evaluator, { run_id: "run-1" }, actor)]) {
        const error = await refusal(run);
        expect(error.code).toBe("refused");
        expect(error.message).toContain("(skill.eval)");
      }
      expect(evaluator.started).toEqual([]);
    }
  });
});
