---
name: tmb-truest
description: Runs a task in truest review mode from task_start to its own pull request: each task gets its own review, its rework after a fail, and its pull request with task_pr. Use whenever the project's or a repo's review mode is truest, or the Human asks for "a PR per task" or "review every task". Not for agile mode, where tasks fold into a feature branch the reviewer reviews as a whole; not for a refused close, which is the tmb-recovery skill.
---

# Truest mode: a review and a pull request per task

In truest mode every task is cut from the base branch, with no feature branch, so each one stands alone through its own review and its own pull request.

## Steps

1. **Start the task.** Write the spec with the tmb-planning skill and call `task_start` naming no feature branch. Start the worker with the brief's `task_id=<id>` line at the head of its prompt.
2. **The worker closes it** with `task_close`. Success: the task waits in review at its commit; nothing is folded or pushed.
3. **Start the reviewer** with the brief's `review_task=<id>` line at the head of its prompt. It records its verdict with `task_review`.
4. **On a fail,** the task reopens in the same worktree. Start a worker on it again with the blocking findings in its prompt; it closes again, and you go back to step 3.
5. **On a pass,** or a waiver the Human recorded with `tmb task waive`, call `task_pr` yourself, without waiting to be asked. Success: the pull request's link, which you give the Human. The Human merges it.

## Examples

The Human: "fix the typo in the signup email, PR per task as usual"
Calls: `task_start` → worker → `task_close` → reviewer → `task_review` pass → `task_pr`.
Result: one pull request holding only that fix.

A reviewer fails a task on a missing test.
Calls: a worker started with the finding in its prompt → `task_close` → reviewer again → pass → `task_pr`.
Result: the pull request opens on the reworked commit.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `task_pr`: the patch changed on the moved base branch | The base moved under the task | Back to step 3: review the new patch |
| `task_pr`: the task reopened on a conflict | The base branch touched the same lines | Back to step 4, with the conflicting files in the worker's prompt |
| `task_pr`: no pass or waiver | The review did not pass | Step 4, or ask the Human for a waiver only if they want one |
