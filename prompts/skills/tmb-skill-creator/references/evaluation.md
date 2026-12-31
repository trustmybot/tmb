# Evaluate skill behavior

Keep prompts, expected outcomes and graders in `evals/<case>/`. Shipped prompt loading excludes these fixtures. Choose cases that match the change: realistic requests that should load, nearby requests that should skip, or a workflow whose result can be observed. Reuse existing cases and retain agreed wording. Revise a fixture when its scenario or requirement changes, and state why.

## Minimal fixture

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

Scope the fixture's tools and turn budget to the case. Name TMB tools as `mcp__tmb__<tool>` in the fixture.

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

For a functional case, grade observable outcomes. Increase the turn allowance when the workflow needs it. If the case needs a scaffold, set `context.scaffold_script` in `case.yaml` to the name of a reviewed script next to `prompt.md`. It runs in the throwaway project. Review scripts, fixtures and tool access first. Use sanitized data and protect secrets and external systems.

## Run and interpret

When a model run is authorized and helps answer the question, the planner calls `skill_eval` with `skill_dir` and any requested `runs` or `model` settings. Omit those settings to use host defaults. Pass the returned `run_id` to `skill_eval_report` to read progress and results. TMB compares runs with and without the skill in throwaway project copies, on supported hosts, and keeps reports local.

If both arms fail, inspect the fixture and tools. If the skill misses or overtriggers, revise the description based on the scenario. If it loads and the workflow fails, inspect the transcript and improve the relevant decision or instructions. Compare the same cases and settings before attributing a score change to the skill. For a broader benchmark, use representative tasks, judge artifacts against source evidence and reserve cases for final verification.

Report the host, cases, run settings and results actually observed, including incomplete cases or a refusal. Static inspection can find format and instruction problems. Claims about learned behavior or comparative performance need completed runs.
