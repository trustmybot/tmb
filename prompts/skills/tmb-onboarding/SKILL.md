---
name: tmb-onboarding
description: Sets up a project for tmb - applies the base branch, the checks and the shared folders you recommend, and gets the Human's own answers for the review mode and issue sync. Use when the session start says the project's settings are not set, as after tmb init, before any other work, and when the Human asks to change the base branch, the checks, the shared folders, the review mode or issue sync ("use main instead", "run lint on close", "switch to truest"). Not for the project's areas, which come once the code graph is built - that is the tmb-code-graph-knowledge skill.
metadata:
  mcp-server: tmb
---

# Onboarding the project

The base branch, the checks and the shared folders are yours to recommend. The review mode decides how many tokens the project uses, and issue sync how much of a big repo's history the record brings in, so those two are the Human's choice alone.

## Instructions

### Step 1: Read what tmb found
Call MCP tool: `settings_questions`
Parameters: none
Wait for: the questions for the Human, tmb's `recommended` values for the settings that have no question, and how to name the shared folders.

### Step 2: Work out your values
From Step 1 and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. In a workspace of several repos, each repo has its own.

Read the repo's lint config too. Where its linter lacks rules for magic numbers and repeated literals, such as ESLint's `no-magic-numbers`, `sonarjs/no-duplicate-string` or Ruff's `PLR2004`, recommend turning them on in that linter: the Human decides, and a task changes the config. tmb adds no lint tool of its own, and a repo with no linter gets no recommendation.

### Step 3: Apply them
Call MCP tool: `settings_set`
Parameters: base_branch, checks, shared_folders (from Step 2); `repos` for each repo in a workspace
Wait for: the stored settings. Then install the dependencies in the main folder, so every task worktree has folders to link.

### Step 4: Ask the Human's questions

| The run | What you do |
|---|---|
| Attended | Show the Human every question Step 1 gave, as it is written. Then Call MCP tool: `settings_answer`, Parameters: answers (all of the Human's answers, in one call). Never answer for them. |
| Unattended | Leave both unset. Say in your answer that `task_start` is refused until the Human runs `tmb onboard`, and that issue sync reads as its default until they answer. |

### Step 5: Report
Show the Human what you applied, that `tmb onboard` changes the settings at any time, and that you change a value when they ask. In an unattended run, name each value in your answer instead.

## Examples

Example 1: a fresh Node project
User says: "I just ran tmb init, set it up"
Actions:
1. `settings_questions`; the CI runs `npm test` and `npm run lint` on pull requests into `main`.
2. `settings_set` with base_branch `main` and checks `npm test`, `npm run lint`.
3. `npm ci` in the main folder.
4. The review mode question → `settings_answer` with the Human's "agile".
Result: `task_start` works, and the Human has seen each value.

Example 2: changing the review mode
User says: "switch this repo to truest"
Actions: `settings_questions` → `settings_answer` with "truest", the Human's own word.
Result: new tasks follow the tmb-truest skill.

## Troubleshooting

Error: `settings_set` refuses a value
Cause: the refusal names it.
Solution: fix that value and call again.

Error: `settings_answer` refuses an answer
Cause: it is not one its question takes; nothing was stored.
Solution: ask the Human again with the question's options.

Error: a worker reports a dependency that does not resolve
Cause: Step 3's install was skipped or is stale.
Solution: install in the main folder, then start the worker again.
