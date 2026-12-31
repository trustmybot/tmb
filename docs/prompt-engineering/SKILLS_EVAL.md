# Evaluating a skill

TMB can evaluate an Agent Skill with realistic requests and observable outcomes. The [shipped prompt engineering skill](../../prompts/skills/tmb-prompt-engineering/SKILL.md) gives the authoring routes, including static checks for edits that do not need an evaluation.

## Sources

| Source | What it defines |
|---|---|
| [Agent Skills specification](https://agentskills.io/specification) | The portable skill folder and frontmatter fields. |
| [Agent Skills best practices](https://agentskills.io/skill-creation/best-practices) and [Claude authoring guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) | Optional techniques for writing, testing and refining skills. |
| [OpenAI's skill-evaluation walkthrough](https://developers.openai.com/blog/eval-skills) and [evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices) | Vendor guidance on writing observable criteria, testing selection and behavior, and comparing runs. |
| TMB's evaluator and host adapter | The supported hosts, role permissions, fixture layout and execution behavior described below. |

## What the evaluator does

| Part | Who |
|---|---|
| Checking the folder: frontmatter as strict YAML, name, description length, size, at least one case | `skill_eval`, refusing with the file, the problem and the fix |
| One copy of the project per run, shared by every case of both arms | `skill_eval`, in the run's folder, before the first case starts; deleted when the run ends. What it holds: [The copy](#the-copy) |
| A fresh folder with tmb set up, per case | `skill_eval`: the shared copy's files, cloned where the file system can, then `tmb init`, then the project's own settings written to the folder's `.tmb/config.toml`, then the case's own scaffold. A case never changes the shared copy |
| Running the cases | `skill_eval`: one `claude plugin eval` per case and arm, the two arms beside each other, each one case at a time, so each case's result is there as soon as it ends |
| Both arms with tmb present: the skill, and the same plugin without it | `skill_eval`. `claude plugin eval`'s default baseline drops the whole plugin, tmb's server included, which would measure tmb rather than the skill |
| Keeping the report local | `skill_eval` passes `--no-publish`; results go under `.tmb/skill-evals/<run>/`, never into the skill folder |
| Writing the cases, reading the report, changing the skill | The agent, with tmb-prompt-engineering |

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

A skill's evaluation fixtures live in its `evals/` folder. The shipped prompt loader excludes that folder. Choose the case that fits the behavior you need to measure.

| Kind | Passes when |
|---|---|
| Load | The skill loads on an obvious or a paraphrased request |
| Near-miss | It does not load on a request that shares its words but belongs to a neighbour skill |
| Function | The graders observe the expected result. Compare the two arms to see what the skill adds. |

Interpret results against the task's goals and inspect failures in both arms. Report scores only from completed cases and name the host, settings and coverage. Static checks establish format and deterministic wiring. Compare old and new revisions under matched conditions, with skill selection and execution graded separately. Include a near miss and a check for unwanted edits or actions. For performance claims, report observed variation and limits of the sample. The templates are in the skill's [`references/evaluation.md`](../../prompts/skills/tmb-prompt-engineering/references/evaluation.md).

Every [shipped skill](../../prompts/skills/) has an `evals/` folder with requests that should load the skill and similar requests that should leave it out. A case describes the expected result. Check the evaluation report to see whether it passed.

Nine skills also have cases in [the prompt test suite](../../tests/prompts/). Those cases run separately and retain their approved wording. See [the prompt engineering guide](PROMPT_ENGINEERING.md), step 8.

## Hosts

| Host | Evaluation |
|---|---|
| Claude Code | `claude plugin eval`, through the Claude Code adapter. The run needs the network to the model's API and runs outside Claude Code's own sandbox. |
| Other hosts | `skill_eval` and `skill_eval_report` refuse with "this host has no skill evaluation yet". Report the limit and any static checks you completed. |
