# Evaluating a skill

How a skill made in a tmb project, by a user or by a tmb developer, is built and evaluated to work under tmb. The steps an agent follows are in the shipped skill, [`prompts/skills/tmb-skill-creator/`](../../prompts/skills/tmb-skill-creator/SKILL.md); this page holds the background and the sources, which a skill folder does not (it has no README).

## Sources

| Source | What tmb takes from it |
|---|---|
| [Agent Skills specification](https://agentskills.io/specification) | The folder, the frontmatter fields and their limits. Checked with the reference validator, `agentskills validate <folder>` from PyPI's `skills-ref` ([anthropics/agentskills](https://github.com/anthropics/agentskills)). |
| Anthropic, [The Complete Guide to Building Skills for Claude](https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf) | The description's shape, the body template, the five patterns, and the three kinds of test: triggering, functional and performance against a baseline. |
| Anthropic's skill-creator skill, as installed with Claude Code | The evaluation loop: write realistic cases, run each with the skill and without it, grade with assertions a check can see, read the transcripts, generalize the fix, run again. Its case layout, `evals/<case>/` with `prompt.md`, `case.yaml` and `graders/`, is the one tmb's cases use. |
| `claude plugin eval` (Claude Code 2.1.328) | The runner behind `skill_eval` on Claude Code: it runs each case, grades it with an LLM judge over the trace, and writes a JSON result and an HTML report. |

Where these disagree, the specification wins, then the guide, then tmb's own rules.

## What tmb does, and what the skill does

Anthropic's skill-creator walks an agent through every part of a run by hand: spawning the runs, timing them, grading, aggregating, a viewer. Under tmb most of that is the `skill_eval` tool's job, so tmb-skill-creator keeps only what needs judgment: whether the thing is a skill at all, the description, the cases' wording, and what to change after a run.

| Part | Who |
|---|---|
| Checking the folder: frontmatter as strict YAML, name, description length, size, at least one case | `skill_eval`, refusing with the file, the problem and the fix |
| A fresh copy of the project's base branch with tmb set up, per case | `skill_eval`: `tmb init`, then the project's own settings written to the copy's `.tmb/config.toml`, then the case's own scaffold |
| Both arms with tmb present: the skill, and the same plugin without it | `skill_eval`. `claude plugin eval`'s default baseline drops the whole plugin, tmb's server included, which would measure tmb rather than the skill |
| Keeping the report local | `skill_eval` passes `--no-publish`; results go under `.tmb/skill-evals/<run>/`, never into the skill folder |
| Writing the cases, reading the report, changing the skill | The agent, with tmb-skill-creator |

The planner holds both tools (`skill.eval` in the [permission table](../architecture/PERMISSIONS.md)). A run takes minutes, so `skill_eval` starts it and returns a run id, and `skill_eval_report` reads it: running, done with each case's score in both arms and the difference, or failed with the error.

## The cases

A skill's cases live in its own `evals/` folder, which the prompt loader never reads, so they never ship with the skill. Three kinds, from the guide:

| Kind | Passes when |
|---|---|
| Load | The skill loads on an obvious or a paraphrased request |
| Near-miss | It does not load on a request that shares its words but belongs to a neighbour skill |
| Function | Its graders pass with the skill, and its score is above the run without it |

A skill is done when every case passes and each function case's difference is above 0. The templates are in the skill's [`references/evaluation.md`](../../prompts/skills/tmb-skill-creator/references/evaluation.md).

Most of tmb's own shipped skills still keep their cases in `tests/prompts/` ([PROMPT_ENGINEERING.md](PROMPT_ENGINEERING.md), step 8); eight have an `evals/` folder, two of them (tmb-code-review and tmb-planning) beside a case file there, and whether the rest move is open.

## Hosts

| Host | Evaluation |
|---|---|
| Claude Code | `claude plugin eval`, through the Claude Code adapter. The run needs the network to the model's API and runs outside Claude Code's own sandbox. |
| Other hosts | PLACEHOLDER: not covered yet. `skill_eval` and `skill_eval_report` refuse with "this host has no skill evaluation yet", and the skill is installed after the checklist alone, saying it has no scores. |
