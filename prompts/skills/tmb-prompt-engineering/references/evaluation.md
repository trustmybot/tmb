# Evaluate prompt behavior

Match the effort to the risk. A formatting or link edit generally needs only static checks. Static checks establish format, references, loading paths and permission wiring. Model selection, execution and user outcomes require observations from runs.

For changed judgment, compare the old and new revision on the same requests. Include a representative case, a nearby request that belongs to another workflow, and a case that would expose unwanted asks, writes or other actions. Score selection (did it load when intended?) separately from execution (did the artifact, trace or report meet the user's goal?). Prefer deterministic checks for files or tool events and use a short rubric for judgment. For example, a request to audit role prompts should yield findings with file and line and leave the working tree unchanged.

Match project state, host, model, effort, permissions, tool access and test budget for a comparison. Record the actual cases, repetitions and incomplete results. If claiming differences in quality, latency, token use or cost, report the observed variation and limits of the sample. The [OpenAI skill-evaluation walkthrough](https://developers.openai.com/blog/eval-skills) and [OpenAI evaluation guide](https://developers.openai.com/api/docs/guides/evaluation-best-practices) give examples of these evaluation techniques. Choose the cases and criteria for this project's risks.

Treat score differences from a small set of cases as descriptive. Claims of generalized superiority require an effect size, an estimate of uncertainty and a statistical test appropriate to the study design. Repeated runs of one task estimate variation on that task. Account for those runs as repetitions within the task when drawing conclusions across tasks.

## Skill fixtures

Keep realistic requests and graders under `evals/<case>/`. The shipped prompt loader excludes them. Reuse cases and preserve agreed wording unless the scenario or expected behavior changes. Here is a minimal fixture.

`evals/loads-on-add-product/prompt.md`

```markdown
---
tags: [catalog-entry]
max_turns: 4
timeout_seconds: 120
allowed_tools: [Skill, Read]
---

please add a new product to the catalog
```

`evals/loads-on-add-product/case.yaml`

```yaml
schema_version: "1.1"
name: loads-on-add-product
expected_outcome: The session loads the catalog-entry skill.
```

`evals/loads-on-add-product/graders/01-loads.md`

```markdown
---
type: llm
focus: trace
weight: 1
---

The session loaded the catalog-entry skill.
```

Scope tool access and budget to the case. Use `mcp__tmb__<tool>` for TMB tools. If the case needs a scaffold, set `context.scaffold_script` in `case.yaml` to the reviewed script next to `prompt.md`. It runs in the throwaway project. Review fixture data and scripts before execution and keep secrets and external systems out of the test.

## Run and diagnose

When authorized and useful, the planner can call `skill_eval` with `skill_dir` relative to the project root and optional `runs` and `model`. Use its `run_id` with `skill_eval_report`. Both tools require `skill.eval`, held by the planner by default. The tool compares with and without the skill on supported hosts in throwaway project copies and saves reports locally. For an old-versus-new comparison, use the same cases and settings on both revisions and compare the corresponding skill-enabled results. If the host refuses evaluation, report the refusal and the checks available.

When the skill misses or overtriggers, inspect the description and the nearby requests. When it loads and the outcome fails, inspect the decisions and actions in the trace. If both arms fail, check the fixture and tool access. Report scores only for completed runs.
