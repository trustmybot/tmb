---
name: tmb-truest
description: For tmb's planner: when the project's or a repo's review mode is truest, from task_start to the task's own pull request. The steps for each task's review, rework after a fail, and opening its pull request with task_pr. Not for agile mode, where tasks fold into a feature branch the reviewer reviews as a whole; not for a refused close, which is the tmb-recovery skill.
---

# Truest mode: a review and a pull request per task

In truest mode every task gets its own review and its own pull request, and there are no feature branches: each task is cut from the base branch.

1. **Start the task.** Write the spec with the tmb-planning skill and start it with `task_start`, naming no feature branch. Start the worker with the brief's `task_id=<id>` line at the head of its prompt.
2. **The worker closes it.** Once `task_close` passes, the task waits in review at its commit; nothing is folded or pushed.
3. **Start the reviewer** with the brief's `review_task=<id>` line at the head of its prompt. It records its verdict with `task_review`.
4. **On a fail,** the task reopens in the same worktree. Start a worker on it again with the blocking findings in its prompt; it closes the task again, and you go back to step 3.
5. **On a pass,** or a waiver the Human recorded with `tmb task waive`, open the task's pull request with `task_pr` yourself, without waiting to be asked. When `task_pr` answers that the patch changed on the moved base branch, go back to step 3; when it answers that the task reopened on a conflict, go back to step 4 with the conflicting files.
6. The Human merges the pull request.
