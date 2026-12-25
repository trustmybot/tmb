---
name: tmb-skill-creator
description: Creates, evaluates and improves a skill in a tmb project, so that it loads when it should and does its job through tmb's tools. Use when the user says "write a skill", "make a skill for", "turn this into a skill", "test this skill", "the skill never loads", "the skill loads too often" or "audit the skills". Covers the code-or-skill test, the frontmatter and description, the body, test cases in the evals folder, and runs with and without the skill through skill_eval. Do NOT use for a change to the project's code (use tmb-planning instead) or for a docs-only change that is not a skill (use tmb-docs instead).
metadata:
  mcp-server: tmb
---

# Creating and evaluating a skill

A skill is the recipe over tools: the order of the calls and the judgment between them. It is done when its cases pass in the tmb project it serves, not when it reads well. tmb builds the throwaway project, runs each case with the skill and without it, and keeps the report local, so this skill covers only what needs your judgment.

The ground truth, in order: the [Agent Skills specification](https://agentskills.io/specification), Anthropic's [The Complete Guide to Building Skills for Claude](https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf), then the project's own rules. Where they disagree, follow the first and tell the Human.

## Instructions

### Phase 1: Create

#### Step 1: Decide it is a skill at all
Put each line of the draft through this test:
1. Strike the verb. A fact that is left (a file exists, a role may call a tool) belongs in code.
2. Imagine the model dropping the line. If no check would notice, prose alone guards it: file an issue for the check.
3. Count the steps. Fixed steps with no judgment between them belong in one tool; the skill keeps the one step that calls it.

A step that does by hand what a tool does (reads tmb's files, runs tmb's command line, re-checks what a tool refuses) is wrong: call the tool. When no tool does it yet, file an issue and say in the step that tmb cannot do it yet. Nothing left that needs judgment: it is a tool, not a skill; stop.

#### Step 2: Write the use cases
Write 2-3: what the user says, the steps, the result. Name the pattern from `references/patterns.md` and every tool and command each step uses. Ask the Human anything the use cases leave open before you write the skill.

#### Step 3: Write the skill
Copy `references/templates.md` into the host's skill folder, as `<name>/SKILL.md`. It is a draft until the Human approves it with `tmb skill install <name>`: tmb routes no work to a skill its record does not hold.
- `name` equals the folder name: 1-64 characters of a-z, 0-9 and single hyphens.
- `description`: what it does, when to use it in phrases a user would really say, its key capabilities, then "Do NOT use for ... (use ... instead)" for each neighbour skill. No `<` or `>`. Quote it when it holds ": ".
- `metadata.mcp-server: tmb` when it calls tmb's tools.
- Each tool step is ``Call MCP tool: `name` `` with `Parameters:` (where each value comes from) and `Wait for:`. Take tool names and refusal texts from the tools' own definitions; never invent one.
- Under 500 lines; aim for about 200. Detail only one step needs goes in `references/<topic>.md`, named in that step.

#### Step 4: Write its cases
Read `references/evaluation.md` and copy its templates into `<skill folder>/evals/<case>/`.
- 2-3 function cases: a real request, and one grader file per thing a check can see.
- Load cases: 3 or more requests that should load it, obvious and paraphrased, and 3 or more near-misses that belong to a neighbour skill and should not.
Write each request in the user's own plain words. The Human approves the wording; never change a request to make a case pass.

### Phase 2: Evaluate

#### Step 5: Start a run
Call MCP tool: `skill_eval`
Parameters: skill_dir (the skill's folder, from the project's root), runs (3 while you iterate), model (leave it out for the host's default)
Wait for: the run_id. A refusal names the file, the problem and the fix: fix it and call again.

#### Step 6: Read the result
Call MCP tool: `skill_eval_report`
Parameters: run_id (from Step 5)
Wait for: state `done`. While it is `running`, work on something else and call again in a few minutes; a run takes minutes per case.
Read each case's with_skill, without_skill and delta, then the report at report_path for the failing graders and the transcripts.

#### Step 7: Improve, and run again
Decide from the report, in this order:
1. A grader fails in both arms: the case or the tool is wrong, not the skill. Check the tool alone first.
2. A load case fails: change the description, never the request (`references/evaluation.md`, "When it misfires").
3. A function case fails with the skill: read the transcript, find the step the model skipped or misread, and make it shorter, clearer or earlier. A check that must never vary becomes a tool.
4. The delta is 0 or below: the skill adds nothing the model does not already do. Cut it down or drop it.
Generalize from the failure; never write a line that only one case needs. Run Step 5 again after each change. Stop when every case passes and each function case's delta is above 0, or after three rounds without progress: then show the Human the report and ask.

A skill whose result others use later (entries a search must find, a doc agents work from) can pass its cases and still write poor results. When it is new, rewritten or found wanting, compare its versions by what they produce: `references/evaluation.md`, section 8.

### Phase 3: Ship

#### Step 8: Walk the checklist
Mark each id in `references/checklist.md` pass, fail or n/a, and fix each fail.

#### Step 9: Ship it
A skill change is a docs task: write it with tmb-docs. Put the checklist marks, the last run's scores and the case requests to approve in the pull request's body.

## Examples

Example 1: a new skill
User says: "Make a skill for when our deploy check fails."
Actions:
1. Step 1 keeps the judgment (which failure is whose) and leaves "the close refuses on a failing check" to the tool.
2. Steps 2-4: the use cases, the skill, two function cases, three load cases and three near-misses.
3. Steps 5-7: the first run passes the function cases but one paraphrase does not load it; the description gains the user's phrase; the second run passes.
Result: a docs pull request with the skill, its cases and its scores.

Example 2: a skill that loads too often
User says: "The release skill loaded when I only asked what changed."
Actions: add that request as a near-miss case, narrow the description's "when", add a "Do NOT use for" line naming the neighbour, run Steps 5-7.
Result: the near-miss passes and every load case still passes.

Example 3: an audit
User says: "Audit our skills."
Actions: Step 8 for each skill, then Steps 5-6 for each that has cases.
Result: a list of each skill's fails, scores and fixes, then a docs task for the rewrites.

## Troubleshooting

Error: `skill_eval: this host has no skill evaluation yet`
Cause: tmb cannot run a skill's cases on this host yet.
Solution: tell the Human; walk the checklist (Step 8) and ship with no scores, saying so in the pull request.

Error: `skill_eval: <file>: the frontmatter is not valid YAML (...)`
Cause: an unquoted value holds ": ", usually the description.
Solution: put the description in double quotes, then call `skill_eval` again.

Error: `skill_eval: <folder>/evals/: no case folder holds both prompt.md and case.yaml`
Cause: Step 4 is not done, or a case is missing a file.
Solution: copy the templates in `references/evaluation.md`.

Error: skill_eval_report returns state `failed`
Cause: the error names it: a case that does not load, a scaffold that failed, or the host's evaluator stopped.
Solution: fix a case's files yourself; anything else is tmb's: the tmb-feedback skill.
