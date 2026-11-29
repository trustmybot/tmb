---
name: tmb-onboarding
description: Sets up a project for tmb: applies the base branch, the checks and the shared folders you recommend, and gets the Human's own answers for the review mode and issue sync. Use when the session start says the project's settings are not set, as after tmb init, before any other work, and when the Human asks to change the base branch, the checks, the shared folders, the review mode or issue sync ("use main instead", "run lint on close", "switch to truest"). Not for the project's areas, which come once the code graph is built: that is the tmb-code-graph-knowledge skill.
---

# Onboarding the project

The base branch, the checks and the shared folders are yours to recommend. The review mode decides how many tokens the project uses, and issue sync how much of a big repo's history the record brings in, so those two are the Human's choice alone.

## Steps

1. **Read what tmb found.** Call `onboard_questions`. Success: the questions for the Human, tmb's `recommended` values for the settings that have no question, and how to name the shared folders.
2. **Work out your values.** From those and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. In a workspace of several repos, each repo has its own.
3. **Apply them.** Call `settings_set` with your values. Success: the stored settings. Then install the dependencies in the main folder, so every task worktree has folders to link.
4. **Ask the Human's questions.**

   | The run | What you do |
   |---|---|
   | Attended | Show the Human the questions `onboard_questions` gave, as it says, and store their answers with `onboard_answer`, all in one call. Never answer for them. |
   | Unattended | Leave both unset. Say in your answer that `task_start` is refused until the Human runs `tmb onboard`, and that issue sync reads as its default until they answer. |

5. **Report.** Show the Human what you applied, that `tmb onboard` changes the settings at any time, and that you change a value when they ask. In an unattended run, name each value in your answer instead.

## Examples

After `tmb init` in a Node project whose CI runs `npm test` and `npm run lint` on pull requests into `main`.
Calls: `onboard_questions` → `settings_set` with base `main` and checks `npm test`, `npm run lint` → `npm ci` in the main folder → the review mode question → `onboard_answer` with the Human's "agile".
Result: `task_start` works, and the Human has seen each value.

The Human: "switch this repo to truest"
Calls: `onboard_questions` → `onboard_answer` with "truest", the Human's own word.
Result: new tasks follow the tmb-truest skill.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `settings_set` refuses a value | The refusal names it | Fix that value and call again |
| `onboard_answer` refuses an answer | It is not one its question takes; nothing was stored | Ask the Human again with the question's options |
| A worker reports a dependency that does not resolve | Step 3's install was skipped or is stale | Install in the main folder, then start the worker again |
