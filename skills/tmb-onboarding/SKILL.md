---
name: tmb-onboarding
description: For tmb's planner: when the session start says the project's settings are not set, as after tmb init, or the Human asks to change the base branch, the checks, the shared folders, the review mode or issue sync. How to apply the settings you recommend, and how to get the Human's answers for the ones that are theirs. Not for the project's areas, which come once the code graph is built: that is the tmb-code-graph-knowledge skill.
---

# Onboarding the project

The session start lists which settings are not set and what tmb found in the project. Do this before other work.

## The base branch, the checks and the shared folders

These are yours to recommend; the Human gets no question for them.

1. Read `onboard_questions`: its `recommended` holds tmb's values, and it says how to name the shared folders.
2. Work out the values you recommend from those and from what you read of the project: the branch pull requests merge into, and the commands its CI or its own scripts run to test, type-check and lint. In a workspace of several repos, each repo has its own.
3. Apply them with `settings_set`, then install the dependencies in the main folder, so every task worktree has folders to link.
4. Show the Human what you applied, that `tmb onboard` changes the settings at any time, and that you change a value when they ask. In an unattended run, name each value you applied in your answer instead.

## The review mode and issue sync

The review mode decides how many tokens the project uses, and issue sync how much of a big repo's history the record brings in, so both are the Human's choice alone. Ask only the questions `onboard_questions` gives, and never answer them for the Human.

| The run | What you do |
|---|---|
| Attended | Show the Human the questions `onboard_questions` gives, as it says, and store their answers with `onboard_answer`. |
| Unattended | Leave both unset. Say in your answer that `task_start` is refused until the Human runs `tmb onboard`, and that issue sync reads as its default until they answer. |

## When a step fails

When `settings_set` or `onboard_answer` refuses a value, the refusal names it. Fix that value and call again, or ask the Human when the value is theirs.
