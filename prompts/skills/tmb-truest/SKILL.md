---
name: tmb-truest
description: Runs a task on its own branch from task_start to its own pull request - each task gets its own review, its rework after a fail, and its own pull request. Use whenever the project's or a repo's branching strategy is GitHub Flow or trunk-based, or the Human asks for "a PR per task" or "review every task". Do NOT use for the Feature branch strategy, where the reviewer reviews a feature branch as a whole (use tmb-planning instead), or a refused close (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# One branch per task: a review and a pull request per task

With GitHub Flow or trunk-based development every task is cut from the base branch, with no feature branch, so each one stands alone through its own review and its own pull request.

## Instructions

### Step 1: Start the task
Write the spec with the tmb-planning skill.
Call MCP tool: `task_start`
Parameters: the spec's fields, no feature branch
Wait for: the task id and the brief's `task_id=<id>` line. For code, start the worker with that line at the head of its prompt. For docs, write the change yourself in its worktree with tmb-docs.

### Step 2: Close the task
For code the worker calls `task_close`. For docs you call it yourself.
Wait for: the task waits in review at its commit; nothing is merged or pushed. Run tmb-planning's risk check on what the close showed (its close checkpoint).

### Step 3: Start the reviewer
Start the reviewer with the `review_task=<id>` line at the head of its prompt: `task_close` returns it, and `task_brief` with the task's id shows it again.
Wait for: its verdict, recorded with `task_review` at the task's commit.
With several tasks in review, call `task_list` with state `in_review`: tasks that changed the same files share a `reviewGroup`. Start one reviewer per group, all at once, each with one `review_task=<id>` line per task in its group. Split a group too large to read in one run, and say why; never join two groups in one reviewer, as tmb refuses the verdicts of the second.
On a pass, judge the design fit against the task's `doc` in `task_brief` before Step 5.

### Step 4: On a fail
The task reopens in the same worktree. For docs, fix the blocking findings yourself. For code, restart the worker with those findings in its prompt. Repeat Steps 2 and 3. After a second fail with no pass since, the gate refuses the worker until you record the root cause: Call MCP tool: `issue_note`, Parameters: issue_id, kind `decision`, body (the cause). Or replace the task (the tmb-recovery skill).

### Step 5: On a pass, open the pull request
On a pass, or a waiver the Human recorded with `tmb task waive`, open it yourself without waiting to be asked. Run the product check and the risk check of the tmb-planning skill first, after a waiver too, and give the Human its delivery report with the link; when the pull request delivers only a slice, say which outcomes it leaves open. Push the task's branch at the reviewed commit and open its pull request into the base branch, its body saying how to merge it (a merge commit on GitHub Flow, squash on trunk-based development) and naming no record id. Give the Human the link; the Human merges it, or you when `pr_merger` is `planner`, once every check passed, at the reviewed commit. A base that moved needs no rebase unless it conflicts: then reopen the task. With no remote: the answer to the pass or waiver holds the local merge command, which you give the Human to run.

## Examples

Example 1: a one-line fix
User says: "fix the typo in the signup email, PR per task as usual"
Actions: `task_start` → worker → `task_close` → reviewer → `task_review` pass → pull request.
Result: one pull request holding only that fix.

Example 2: a fail, then rework
User says: "the reviewer failed the signup task on a missing test"
Actions: a worker started with the finding in its prompt → `task_close` → reviewer again → pass → pull request.
Result: the pull request opens on the reworked commit.

## Troubleshooting

Error: `rebasing task <id> onto <branch> at <tip> changed its patch, so the review of <commit> does not carry over. …`
Cause: the base moved under the task.
Solution: back to Step 3: review the new patch.

Error: `… Task <id> is open again for its worker; its close sends it back to review.`
Cause: the base branch touched the same lines.
Solution: back to Step 4. Resolve the conflicts yourself for docs or name the conflicting files in the worker's prompt for code.

Error: `the pull request of task <id> opens only after the reviewer passes it at <commit>, or the Human waives the review: …`
Cause: the review did not pass.
Solution: Step 4, or ask the Human for a waiver only if they want one.
