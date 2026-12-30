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
| One copy of the project per run, shared by every case of both arms | `skill_eval`, in the run's folder, before the first case starts; deleted when the run ends. What it holds: [The copy](#the-copy) |
| A fresh folder with tmb set up, per case | `skill_eval`: the shared copy's files, cloned where the file system can, then `tmb init`, then the project's own settings written to the folder's `.tmb/config.toml`, then the case's own scaffold. A case never changes the shared copy |
| Running the cases | `skill_eval`: one `claude plugin eval` per case and arm, the two arms beside each other, each one case at a time, so each case's result is there as soon as it ends |
| Both arms with tmb present: the skill, and the same plugin without it | `skill_eval`. `claude plugin eval`'s default baseline drops the whole plugin, tmb's server included, which would measure tmb rather than the skill |
| Keeping the report local | `skill_eval` passes `--no-publish`; results go under `.tmb/skill-evals/<run>/`, never into the skill folder |
| Writing the cases, reading the report, changing the skill | The agent, with tmb-skill-creator |

The planner holds both tools (`skill.eval` in the [permission table](../architecture/PERMISSIONS.md)). A run takes minutes, so `skill_eval` starts it and returns a run id, and `skill_eval_report` reads it:

- **Running**: `cases`, each case that ended in both arms with its scores and the difference, and `case_count`, how many the run has.
- **Done**: every case's scores, and the overall ones, the mean of the cases' scores. `report_path` is a page that links to each case's report in both arms.
- **Failed**: the error, when the copy could not be built or a case's evaluation ended with no result. The other cases still run to their end, and `cases` keeps their scores.

## The copy

For a single repo, the copy is its base branch's tree, committed. For a workspace, it is each managed repo's base branch tree, committed in the repo's folder, and the root's own files:

| At the workspace root | Copied |
|---|---|
| Git tracks files there | The files git tracks, as they are on disk |
| Git tracks none | The text files of at most 1 MB each. A file is text when it has no NUL byte near its start, as git judges it |
| A host's own folder (`.claude`, `.codex`, `.agents`, `.gemini`), at any depth | Of those files, only what the project gives the host: skills, agents, commands, rules, output styles, its settings and its instruction files. The state a host or a tool keeps there (caches, sessions, databases, logs) is not |
| `.mcp.json` | Without its servers' `env` and `headers` |
| Repo folders, `.git`, `node_modules`, `.tmb`, `.env` and `.env.*`, `.claude/settings.local.json`, `.claude/hooks`, `.claude/worktrees` | Never |

## The cases

A skill's cases live in its own `evals/` folder, which the prompt loader never reads, so they never ship with the skill. Three kinds, from the guide:

| Kind | Passes when |
|---|---|
| Load | The skill loads on an obvious or a paraphrased request |
| Near-miss | It does not load on a request that shares its words but belongs to a neighbour skill |
| Function | Its graders pass with the skill, and its score is above the run without it |

A skill is done when every case passes and each function case's difference is above 0. The templates are in the skill's [`references/evaluation.md`](../../prompts/skills/tmb-skill-creator/references/evaluation.md).

Every [shipped skill](../../prompts/skills/) has an `evals/` folder with requests that should load the skill and similar requests that should leave it out. A case describes the expected result. Check the evaluation report to see whether it passed.

Nine skills also have cases in [the prompt test suite](../../tests/prompts/). Those cases run separately and retain their approved wording. See [the prompt engineering guide](PROMPT_ENGINEERING.md), step 8.

## Hosts

| Host | Evaluation |
|---|---|
| Claude Code | `claude plugin eval`, through the Claude Code adapter. The run needs the network to the model's API and runs outside Claude Code's own sandbox. |
| Other hosts | PLACEHOLDER: not covered yet. `skill_eval` and `skill_eval_report` refuse with "this host has no skill evaluation yet", and the skill is installed after the checklist alone, saying it has no scores. |
