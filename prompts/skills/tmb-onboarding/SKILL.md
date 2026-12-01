---
name: tmb-onboarding
description: Sets up a project for tmb - applies the base branch, the checks and the shared folders you recommend, judges the workflow tmb's scan of the repo recommends, and gets the Human's own answers for the workflow and issue sync. Use when the session start says the project's settings are not set, as after tmb init, before any other work, and when the Human asks to change the base branch, the checks, the shared folders, the workflow or issue sync ("use main instead", "run lint on close", "I want a pull request per task"). Not for the project's areas, which come once the code graph is built - that is the tmb-code-graph-knowledge skill.
metadata:
  mcp-server: tmb
---

# Onboarding the project

The base branch, the checks and the shared folders are yours to recommend. The workflow decides how many tokens the project uses, and issue sync how much of a big repo's history the record brings in, so those two are the Human's choice alone. Every card is written by tmb; you judge the workflow card's recommendation and show the cards.

## Instructions

### Step 1: Read the cards
Call MCP tool: `settings_questions`
Parameters: none
Wait for: the cards for the Human (the workflow card, from tmb's scan of each repo, and issue sync), tmb's `recommended` values for the settings that have no card, and how to name the shared folders.

### Step 2: Work out your values
From Step 1 and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. In a workspace of several repos, each repo has its own.

Read the repo's lint config too. Where its linter lacks rules for magic numbers and repeated literals, such as ESLint's `no-magic-numbers`, `sonarjs/no-duplicate-string` or Ruff's `PLR2004`, recommend turning them on in that linter: the Human decides, and a task changes the config. No lint tool of tmb's is added, and a repo with no linter gets no recommendation.

### Step 3: Apply them
Call MCP tool: `settings_set`
Parameters: base_branch, checks, shared_folders (from Step 2); `repos` for each repo in a workspace
Wait for: the stored settings. Then install the dependencies in the main folder, so every task worktree has folders to link.

### Step 4: Judge the workflow card's recommendation
Call MCP tool: `settings_workflow_scan`
Parameters: repo (each repo's name, in a workspace; none in a project of one repo)
Wait for: the facts the scan read, the sources it could not read, and the preset they point to.

Weigh the facts against what you know of the project: its CI, its release notes, what the Human said of how they work. Keep the scan's preset when nothing you know contradicts it. When something does, pick the preset that fits and write your reasons in one plain sentence the Human reads on the card. A planned preset is stored as the built one it maps to; recommend the planned one only when that is what fits.

When you override, call `settings_questions` again with `recommend`: `{"workflow": {"preset": "<preset>", "why": "<your reasons>"}}`, under `workflow:<repo>` for a repo's own card. The card then shows your pick first, with your reasons and the scan's preset.

### Step 5: Ask the Human's questions

| The run | What you do |
|---|---|
| Attended | Show every card through your host's question tool, exactly as `settings_questions` laid it out. Then Call MCP tool: `settings_answer`, Parameters: answers (all of the Human's answers, in one call), recommend (the same as Step 4's, if any). Never answer for them. |
| Attended, a workspace | The repos card names the repos that take a workflow of their own. Before you store anything, call `settings_questions` with those repos in `repos` (and Step 4's `recommend`), show their workflow cards, then store every answer in one `settings_answer` call. |
| Unattended | Ask nothing and store no answer. Say in your answer that `task_start` is refused until the Human chooses the workflow, and that issue sync reads as its default until they answer. |

### Step 6: Report
Show the Human what you applied, the workflow they chose, and that you change a value when they ask. In an unattended run, name each value in your answer instead.

## Examples

Example 1: a fresh Node project
User says: "I just installed it here, set the project up"
Actions:
1. `settings_questions`; the CI runs `npm test` and `npm run lint` on pull requests into `main`.
2. `settings_set` with base_branch `main` and checks `npm test`, `npm run lint`; `npm ci` in the main folder.
3. `settings_workflow_scan` finds long-lived topic branches; the card's One per topic stands.
4. The cards → `settings_answer` with the Human's picks.
Result: `task_start` works, and the Human has seen each value.

Example 2: the planner overrides the scan
User says: "set this up; every change here gets its own pull request"
Actions: the scan points to GitFlow, recommended as One per topic. The Human's words contradict it, so `settings_questions` with `recommend` `{"workflow": {"preset": "one-per-task", "why": "you want each change in its own pull request"}}`; the cards; `settings_answer` with the Human's pick and the same `recommend`.
Result: the review mode is the one the Human's pick maps to.

Example 3: a workspace of two repos
User says: "set up this workspace"
Actions: the workspace's workflow card and the repos card; the Human names `api`; `settings_questions` with `repos` `["api"]`; api's card; one `settings_answer` call with every answer.
Result: `api` has its own workflow, and the other repo follows the workspace's.

## Troubleshooting

Error: `settings_set` refuses a value
Cause: the refusal names it.
Solution: fix that value and call again.

Error: `settings_answer` says an answer `is not an answer` or `is not one of the questions settings_questions gave`
Cause: the answer is not one its card takes, or the cards differ from the ones shown; nothing was stored.
Solution: pass the same `recommend` and `repos` you gave `settings_questions`, or ask the Human again with the card's options.

Error: `settings_answer` says `is no question now: the workflow card replaced it`
Cause: an answer under the old review-mode id.
Solution: answer under `workflow` (or `workflow:<repo>`) with a preset.

Error: `recommend.workflow.preset must be one of ...`
Cause: the preset is not one of tmb's.
Solution: pick one the refusal lists.

Error: a worker reports a dependency that does not resolve
Cause: Step 3's install was skipped or is stale.
Solution: install in the main folder, then start the worker again.
