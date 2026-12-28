---
name: tmb-recovery
description: Gets tmb's work moving again after a step failed or stalled, by finding who acts and which tool to call next. Use when task_close is refused, the base branch conflicts, the reviewer failed a branch, a check or a review comment fails an open pull request, a run never ended, a task or feature branch nobody will finish, a defect that is back after its fix, or the user says work is "stuck", "hanging" or "failing again". Do NOT use for a failure that is tmb's own fault rather than the project's (use tmb-feedback instead).
metadata:
  mcp-server: tmb
---

# When a step fails

A failure goes back to its owner. Only a question the user alone can settle waits on the user: the spec's meaning, the architecture, the scope, and their own steps such as a merge. No timer ends or resumes a stalled step, so it stays stalled until you move it.

## Instructions

### Step 1: Read what failed
A refusal names its cause and the next step: start from its words, not from a guess. When nothing was refused and work simply stopped:
Call MCP tool: `run_list`
Parameters: state `stale`
Wait for: each run that never ended, with its role and task. One past its role's usual time carries `stall`, with a `judgment`: `slow`, `quiet` or `unknown`. One without it is running normally: wait.

### Step 2: Check whether it failed before
Call MCP tool: `task_history`
Parameters: id (the task, from the refusal or Step 1)
Wait for: its close attempts, check results, reviews and permission denials, oldest first. Two fails for one cause: diagnose that cause before any retry: row 10 below.
A defect that is back after the issue that called it fixed was closed is also a second fail for one cause: find that issue with `issue_search` (the symptom in several phrasings, in `queries`), read it with `issue_get`, then row 10.

### Step 3: Act on the case
Find the row, and call its tool.

| # | What failed | What you do |
|---|---|---|
| 1 | `task_start` says a shared folder is missing, or a worker reports its worktree not ready, such as a dependency that does not resolve | Install or fix the dependencies in the main folder. If the worker marked the task failed, reopen it (row 9); then start the worker again. Never fix it inside the worktree: its dependency folders are links to the main folder's. |
| 2 | `task_close` refused on a check or on uncommitted work | The task stays in progress: its worker fixes the cause the refusal names and closes again. For a docs task, you do. |
| 3 | `task_close` refused on a file that is not a docs type, in a docs task | That part is code: take it out of the docs task and give it to a worker in a code task (Call MCP tool: `task_start`, kind `code`). |
| 4 | `task_close` refused on a conflict with the feature branch | The rebase is already undone. The task stays in progress: its worker settles the files the refusal names in the worktree and closes again. |
| 5 | Merging the base into the feature branch conflicts | Abort the merge. Call MCP tool: `task_start` for a task whose worker merges the base in its worktree, or raise it to the user. |
| 6 | The reviewer fails the feature branch | One fix task per root cause: blocking findings that share a cause, a module and a rollback boundary, and can be verified together, go in one task whose criteria name each finding; the rest get a task each. Scope and write them with the tmb-software-planning skill (Call MCP tool: `task_start`), then review again once they land. |
| 7 | A check or a review comment fails an open pull request | A comment, or checks that failed, show up in the "Issues and pull requests changed outside this chat" list at the session start or before your next turn, with the pull request and feature branch. For checks that failed: Call MCP tool: `failed_check_list`, Parameters: pull_request (its number). It gives each failure's id, link and the tasks it may come from, candidates and not blame. A comment the project's account wrote you sort now; anyone else's you tell the user, and sort after their yes. Sort each: a fix → a fix task on that branch, related comments grouped; one that would change an issue's intent or scope → Call MCP tool: `issue_note`, Parameters: issue_id, kind `note`, body (the comment and its link), then ask the user; a question or praise → no task. Each start names its cause: `failed_check` with the failure's id, or `review_comment` with the comment's id from that list. Start fix tasks on its feature branch with `task_start`, cause and cause_ref; once the new tip is reviewed or waived, pushing it updates the same pull request. A check that failed in the merge queue is sorted the same way, on the branch of the pull request that broke it. One that failed on the base branch is fixed on a new feature branch, with the same cause. Once the fix is started, settle why it was not caught before the push, once per cause: `references/failed-check-lesson.md`. |
| 8 | A run never ended (Step 1) | Go by its `judgment`. `slow`: it is alive, so wait. `quiet` or `unknown`, a reviewer's: row 14. A worker's: read its task (Step 2) first, as a long build can be quiet too; then, when its work stopped, resume the task with a new worker started with the same `task_id=<id>` line, or abandon it (Step 4). When `task_history` shows its work committed and only the close missing: Call MCP tool: `task_close`, Parameters: id, reason (why you closed it and not its worker), checklist (each item marked from what the commit and the task's check runs show; one you cannot show is not done). |
| 9 | A worker marked its task failed: a broken environment or a contradictory spec | Fix the cause the task names. Then Call MCP tool: `task_start`, Parameters: reopen (the task), note (what you fixed), and the corrected spec fields when the spec was wrong. Or abandon it (Step 4). |
| 10 | The same task failed its close or its review twice for one cause, or a defect is back after its issue was closed (Step 2) | Find which part is wrong before another run: the spec, the implementation, the environment, the data or the test. A wrong spec: abandon the task (Step 4), then Call MCP tool: `task_start` with the fixed spec and `replaces` naming the old task. A broken environment: row 1. Otherwise reopen it (row 9) with a note naming the cause. A defect that is back: its task is done, so nothing is reopened or replaced; plan a new task with the tmb-software-planning skill, whose criteria prove the fix in the running product, since the earlier proof was the wrong kind. Never weaken a criterion or a check to get a pass; one a reason shows to be wrong is corrected (row 12). |
| 11 | `task_close` refused because the doc review finds defects on doc lines the task changed | The refusal names each line and its finding. The task stays in progress: its owner fixes the lines as the tmb-doc-review skill says, commits and closes again. |
| 12 | `task_close` kept the task in progress because an item of its checklist is marked not done: not actionable, or not finished | Judge the reason and settle the item yourself, as the tmb-software-planning skill's `references/acceptance.md` says. Call MCP tool: `task_start`, Parameters: reopen (the task), note (why the item changes), criteria (the whole list, corrected), files and checks when a scope changes, and intent when it changes: how to do a hard item goes in the criteria or the intent, because the next worker reads the spec and not the note. Then start a worker again. |
| 13 | A reviewer reported with no verdict: an item of the review's checklist could not be done, and nothing blocks | Remove what stopped it, such as a missing tool or an unclear spec, then start the reviewer again with the item named in its prompt. When you cannot remove it, tell the user what stays unreviewed and ask whether they waive the review. |
| 14 | A reviewer's run never ended, judged `quiet` or `unknown` | It has no task to resume. Call MCP tool: `feature_brief`, Parameters: feature. A verdict on the tip is there: the review is done. None: look whether it waits on a long command, where the host shows you. When it does not, start a new reviewer with the same `feature=<name>` line, and say in its prompt that it takes over from one that died, with any finding that one reported. Opening the review again is not needed at the same tip: its test results are kept. |

Never end a run that is still working: a silent run is a judgment, not a timeout.

### Step 4: Abandon what nobody will finish
A task in progress keeps its issue from closing and its feature branch from being abandoned, so end it rather than leave it.
Call MCP tool: `task_abandon`
Parameters: id, reason
For a feature branch nobody will merge, or whose work reached the base branch another way:
Call MCP tool: `feature_abandon`
Parameters: feature, reason (and where the work went)

## Examples

Example 1: the same failure twice
User says: "the discount task keeps failing"
Actions: `task_history` shows two closes refused on the same test, which expects a rounding the spec never asked for → `task_abandon` → `task_start` with the rounding in the criteria and `replaces` naming the old task.
Result: a new worker builds to the fixed spec, and the close passes.

Example 2: a run that never ended
User says: "is anything still running?"
Actions: `run_list` state `stale` shows one worker run with no end, judged `quiet` → `task_history` shows its commit made and no close → `task_close` with the reason "the worker's run ended before its close; the work was committed" and each checklist item marked from the commit.
Result: the task is fast-forward merged into the feature branch.

## Troubleshooting

Error: `the feature branch <name> has an open pull request (…), which GitHub could still merge; close the pull request first, …`
Cause: tmb never closes the user's pull request.
Solution: ask the user to close it, then abandon again.

Error: `the planner closes a worker's task only with a reason: pass reason, …`
Cause: you are closing a worker's task.
Solution: pass `reason` with why the worker did not.

Error: `the feature branch <name> has tasks still in progress or in review (…); close or abandon them first`
Cause: the branch still has work on it.
Solution: close or abandon that task first (Step 4).
