---
name: tmb-onboarding
description: Sets up a project for tmb - applies the base branch, the checks, the shared folders and the branching strategy you recommend from tmb's scan of the repo, and gets the Human's own answers for issue sync and for which issue lists to use, the remote's or tmb's. Use when the session start says the project's settings are not set, as after tmb init, before any other work, when it says issue sync or the issue lists question is not answered yet, and when the Human asks to change the base branch, the checks, the shared folders, the branching strategy or issue sync ("use main instead", "run lint on close", "switch to GitHub Flow"). Do NOT use for the project's areas, which come once the code graph is built (use tmb-code-graph-knowledge instead).
metadata:
  mcp-server: tmb
---

# Onboarding the project

The base branch, the checks, the shared folders and the branching strategy are yours to recommend and apply; you tell the Human what you applied and why, and ask nothing about them. Issue sync decides how much of a big repo's history the record brings in, and the issue lists decide which labels, types and fields the project files its issues with, so both are the Human's choice: tmb writes their cards, you show them.

## Instructions

### Step 1: Read the questions
Call MCP tool: `settings_questions`
Parameters: none
Wait for: the cards for the Human (issue sync, the issue lists, and each role's model), tmb's `recommended` values for what has no card, how to name the shared folders, and `unread_lists`, the repos whose lists could not be read.

### Step 2: Work out your values
From Step 1 and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. From the project's install step: the shared folders, such as `node_modules` or `.venv`. In a workspace of several repos, each repo has its own.

Read the repo's lint config too. Where its linter lacks rules for magic numbers and repeated literals, such as ESLint's `no-magic-numbers`, `sonarjs/no-duplicate-string` or Ruff's `PLR2004`, recommend turning them on in that linter: the Human decides, and a task changes the config. No lint tool of tmb's is added, and a repo with no linter gets no recommendation.

### Step 3: Pick the branching strategy
Skip this step when a branching strategy is already set: a change is the Human's to ask for.
Call MCP tool: `branching_strategy_scan`
Parameters: repo (each repo's name, in a workspace; none in a project of one repo)
Wait for: reviewProtection and the facts the scan read, the sources it could not read, and the preset they point to, with the built preset it is stored as.

Weigh the facts against what you know of the project: its CI, its release notes, what the Human said of how they work. Keep the scan's preset when nothing you know contradicts it; when something does, pick the preset that fits and note why. A preset not built yet is stored as its nearest built one: say both, and the axis that differs.

In a workspace, the workspace's branching strategy is the one most repos point to; a repo whose preset differs gets its own under `repos`.

### Step 4: Apply your values
Call MCP tool: `settings_set`
Parameters: base_branch, checks, shared_folders (from Step 2), branching_strategy (from Step 3, when none was set); in a workspace, only branching_strategy and `repos`, with each repo's base_branch, checks and shared_folders under `repos`. Where `recommended` holds labels, types or fields, each `"remote"`, a repo with tmb's own lists on the remote, pass them as they are, in a workspace in that repo's same `repos` entry
Wait for: the stored settings. Then install the dependencies in the main folder, so every task worktree has folders to link.

### Step 5: Ask the Human's questions

| The run | What you do |
|---|---|
| Attended | Show every card through your host's question tool, exactly as `settings_questions` laid it out. Then Call MCP tool: `settings_answer`, Parameters: answers (all of the Human's answers, in one call). Never answer for them. |
| Unattended | Ask nothing and store no answer. Say in your answer that issue sync, the issue lists and the models read as their defaults until the Human answers. |

### Step 6: Report
For each repo scanned in Step 3, include one notice in this report when `reviewProtection.status` is `not required` or `unknown`. For `not required`, say the base does not require `tmb/review`, so unreviewed work could still merge on GitHub. For `unknown`, include `reviewProtection.reason` and say enforcement of tmb's review on GitHub could not be verified. Say the Human can require `tmb/review` in GitHub's branch protection or rulesets; tmb never changes those settings. Give this notice once per repo in this onboarding pass, not again in each step. A required result needs no warning.

Where Step 1 gave `unread_lists`, pass it on: those repos are asked about once their lists can be read.

Tell the Human what you applied: the base branch, the checks, the shared folders, and the branching strategy, naming the preset, the scan's facts that point to it, and the built preset it is stored as. Say you change any value when they ask. In an unattended run, name each value in your answer instead.

## Examples

Example 1: a fresh Node project
User says: "I just installed it here, set the project up"
Actions:
1. `settings_questions`; the CI runs `npm test` and `npm run lint` on pull requests into `main`.
2. `branching_strategy_scan` finds long-lived topic branches, each holding many issues' work: Feature branch.
3. `settings_set` with base_branch `main`, checks `npm test`, `npm run lint`, branching_strategy `feature-branch`; `npm ci` in the main folder.
4. The issue sync card → `settings_answer` with the Human's pick.
Result: `task_start` works, and the Human has read the branching strategy you applied and why.

Example 2: the Human's words beat the scan
User says: "set this up; every change here gets its own pull request"
Actions: the scan points to GitFlow, stored as Feature branch. The Human's words contradict it, so `settings_set` with branching_strategy `github-flow`, and the report says: "GitHub Flow, a branch and a pull request per task, because you want each change in its own pull request; the scan pointed to GitFlow from `develop` and `release/2.3`."
Result: the branching strategy is `github-flow`, and the Human knows why.

Example 3: a project with its own labels
User says: "set this up, we already sort our issues"
Actions: `settings_questions` gives the lists card, "99 labels, 3 types", the remote's recommended; the Human picks it → `settings_answer`.
Result: the project files its issues with its own lists, and nothing on the remote changed.

Example 4: the Human asks for a change later
User says: "switch to GitHub Flow"
Actions: `settings_set` with branching_strategy `github-flow`, quoting the Human's words. No scan.
Result: the next task starts on its own branch, with its own review and pull request.

## Troubleshooting

Error: `settings_set` refuses a value
Cause: the refusal names it.
Solution: fix that value and call again.

Error: `the branching strategy is already set, and only the Human changes it: …`
Cause: `settings_set` changed the branching strategy in an unattended run.
Solution: leave it; name the one in force in your answer.

Error: `settings_answer` says an answer `is not an answer` or `is not one of the questions settings_questions gave`
Cause: the answer is not one its card takes, or the cards differ from the ones shown; nothing was stored.
Solution: ask the Human again with the card's options.

Error: `"workflow" is no question: the planner applies the preset branching_strategy_scan recommends with settings_set, …`
Cause: the branching strategy is no question; an answer under `review_mode` gets the same refusal with `"review_mode"`.
Solution: apply it with `settings_set` (Step 4).

Error: a worker reports a dependency that does not resolve
Cause: Step 4's install was skipped or is stale.
Solution: install in the main folder. If the worker marked the task failed, reopen it with `task_start` and `reopen`; then start the worker again.
