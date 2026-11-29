---
name: tmb-recovery
description: For tmb's planner: when a tmb step fails or stalls: task_close or feature_update is refused, the reviewer failed a branch, a check or a review comment fails an open pull request, a run never ended, or a task or feature branch nobody will finish. What to do for each, and how to drop a task or a feature branch. Not for a failure that is tmb's own fault rather than the project's: that is the tmb-feedback skill.
---

# When a step fails

A failure goes back to its owner, and only a question the Human alone can settle waits on the Human: the spec's meaning, the architecture or the scope, and their own steps such as a merge. tmb waits for no timer: it acts only when something calls it.

| What failed | What you do |
|---|---|
| `task_start` says a shared folder is missing, or a worker reports its worktree not ready, such as a dependency that does not resolve | Install or fix the dependencies in the main folder, then start the worker again. Never fix it inside the worktree: its dependency folders are links to the main folder's. |
| `task_close` refused on a check or on uncommitted work | The refusal names the cause. The task stays open: its worker fixes it and closes again. For a docs task, you do. |
| `task_close` refused on a file that is not a docs type, in a docs task | That part is code: drop it from the docs task and give it to a worker in a code task. |
| `task_close` refused on a conflict with the feature branch | The rebase is undone, and the refusal names the files and how to settle them. The task stays open: its worker settles it in the worktree and closes again. |
| `feature_update` conflicts | Nothing changed, and the answer names the files. Settle it in a task on the branch whose worker merges the base in its worktree, or raise it to the Human, then call `feature_update` again. |
| The reviewer fails the feature branch | Start a task with `task_start` for each blocking finding on the branch, and review again once they land. |
| A check or a review comment fails an open pull request | Start fix tasks on its feature branch; `feature_pr` updates the same pull request once the new tip is reviewed or waived. When a cheap check would have caught it before review, add that check to the project's checks with `settings_set`. |
| A run started and never ended | The session start or `tmb doctor` names it. Resume the task with a new worker, or drop it. When its work is committed and only the close is missing, close it yourself with `task_close` and a `reason` saying why you closed it and not its worker. |
| The same task failed its close or its review twice for one cause | The cause is likely in the spec, not the work. Fix the spec: drop the task and start a new one that names it in `replaces`. |

## Drop a task

When a task's approach is wrong, or nobody will finish it, end it with `task_drop` and the reason instead of leaving it open: an open task holds back tmb's updates. When new work takes its place, start it with `task_start` and name the dropped task in `replaces`.

## Drop a feature branch

When nobody will merge a feature branch, or its work reached the base branch in a way tmb does not see, end it with `feature_drop` and the reason, saying where the work went. When it is refused because its pull request is open, ask the Human to close the pull request first.
