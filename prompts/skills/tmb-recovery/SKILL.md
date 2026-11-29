---
name: tmb-recovery
description: Gets tmb's work moving again after a step failed or stalled, by finding who acts and which tool to call next. Use when task_close or feature_update is refused, the reviewer failed a branch, a check or a review comment fails an open pull request, a run never ended, a task or feature branch nobody will finish, or the Human says work is "stuck", "hanging" or "failing again". Not for a failure that is tmb's own fault rather than the project's: that is the tmb-feedback skill.
---

# When a step fails

A failure goes back to its owner. Only a question the Human alone can settle waits on the Human: the spec's meaning, the architecture, the scope, and their own steps such as a merge. tmb waits for no timer: it acts only when something calls it, so a stalled step stays stalled until you move it.

## Steps

1. **Read what failed.** A refusal names its cause and the next step: start from its words, not from a guess. When nothing was refused and work simply stopped, call `run_list` with state `stale`. Success: each run that never ended, with its role and task.
2. **Check whether it failed before.** Call `task_history` with the task's id. Success: its close attempts, check results, reviews and gate denials, oldest first. Two fails for one cause mean the spec is wrong, not the work: go to row 9 below.
3. **Act on the case.** Find the row, and call its tool.

| # | What failed | What you do |
|---|---|---|
| 1 | `task_start` says a shared folder is missing, or a worker reports its worktree not ready, such as a dependency that does not resolve | Install or fix the dependencies in the main folder, then start the worker again. Never fix it inside the worktree: its dependency folders are links to the main folder's. |
| 2 | `task_close` refused on a check or on uncommitted work | The task stays open: its worker fixes the cause the refusal names and closes again. For a docs task, you do. |
| 3 | `task_close` refused on a file that is not a docs type, in a docs task | That part is code: take it out of the docs task and give it to a worker in a code task with `task_start`. |
| 4 | `task_close` refused on a conflict with the feature branch | The rebase is already undone. The task stays open: its worker settles the files the refusal names in the worktree and closes again. |
| 5 | `feature_update` conflicts | Nothing changed. Start a task with `task_start` whose worker merges the base in its worktree, or raise it to the Human, then call `feature_update` again. |
| 6 | The reviewer fails the feature branch | Start a task with `task_start` for each blocking finding, then review again once they land. |
| 7 | A check or a review comment fails an open pull request | Start fix tasks on its feature branch; `feature_pr` updates the same pull request once the new tip is reviewed or waived. When a cheap check would have caught it before review, add it to the project's checks with `settings_set`. |
| 8 | A run never ended (step 1's `run_list`) | Resume the task with a new worker, or drop it (step 4). When `task_history` shows its work committed and only the close missing, close it with `task_close` and a `reason` saying why you closed it and not its worker. |
| 9 | The same task failed its close or its review twice for one cause (step 2's `task_history`) | Fix the spec: drop the task (step 4) and start a new one with `task_start`, naming the old one in `replaces`. |

4. **Drop what nobody will finish.** An open task holds back tmb's updates, so end it with `task_drop` and the reason rather than leaving it. For a feature branch nobody will merge, or whose work reached the base branch another way, call `feature_drop` with the reason and where the work went.

## Examples

The Human: "the discount task keeps failing"
Calls: `task_history` shows two closes refused on the same test, which expects a rounding the spec never asked for → `task_drop` → `task_start` with the rounding in the criteria and `replaces` naming the old task.
Result: a new worker builds to the fixed spec, and the close passes.

The Human: "is anything still running?"
Calls: `run_list` with state `stale` shows one worker run with no end → `task_history` shows its commit made and no close → `task_close` with the reason "the worker's run ended before its close; the work was committed".
Result: the task folds into the feature branch.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `feature_drop`: the pull request is open | tmb never closes the Human's pull request | Ask the Human to close it, then drop again |
| `task_close` by you: a reason is needed | You are closing a worker's task | Pass `reason` with why the worker did not |
| `feature_drop` refused: a task is open or in review | The branch still has work on it | Close or drop that task first (step 4) |
