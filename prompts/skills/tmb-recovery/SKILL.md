---
name: tmb-recovery
description: Gets tmb's work moving again after a step failed or stalled, by finding who acts and which tool to call next. Use for work status questions and when task_close is refused, the base branch conflicts, the reviewer failed a branch, a check or a review comment fails an open pull request, a check fails on the base branch after a merge, a run never ended, a task or feature branch nobody will finish, a defect that is back after its fix, or the user says work is "stuck", "hanging" or "failing again". Do NOT use for a failure that is tmb's own fault rather than the project's (use tmb-feedback instead).
metadata:
  mcp-server: tmb
---

# When a step fails

A failure goes back to its owner. Only a question the user alone can settle waits on the user: the spec's meaning, the architecture, the scope, and their own steps such as a merge. No timer ends or resumes a stalled step, so it stays stalled until you move it.

## Instructions

### Step 1: Check status and scope

For a status-only request, use `run_list` (state `running`, or `stale` to include stall assessments) or `task_brief` with id and status `true` for a named task. Report the observed status in chat and stop. An absent end time or a `quiet` or `unknown` assessment does not establish termination.

Continue with recovery only when the user has authorized the action through the current request or earlier instructions. Reuse that authorization. Ask only for a decision or permission it does not cover. For a run that may have stalled, confirm termination before taking over, replacing the run, closing its task or abandoning its work.

### Step 2: Read what failed
A refusal names its cause and the next step: start from its words, not from a guess. When nothing was refused and work simply stopped:
Call MCP tool: `run_list`
Parameters: state `stale`
Wait for: each run with no recorded end, with its role and task. One past its role's usual time carries `stall`, with a `judgment`: `slow`, `quiet` or `unknown`. One without it is running normally: wait.

### Step 3: Check the record
Call MCP tool: `task_history`
Parameters: id (the task, from the refusal or Step 2)
Wait for: its close attempts, check results, reviews and permission denials, oldest first. Two fails for one cause: diagnose that cause before any retry: row 10 below.
A defect that is back after the issue that called it fixed was closed is also a second fail for one cause: find that issue with `issue_search` (the symptom in several phrasings, in `queries`), read it with `issue_get`, then row 10.

For a worker's commits on an open task, use `task_brief` with id and compact `true` and read `commitsSinceBase`. Read the commit and check evidence before marking a criterion complete.

### Step 4: Act on the case
Find the row, and call its tool.

| # | What failed | What you do |
|---|---|---|
| 1 | `task_start` says a shared folder is missing, or a worker reports its worktree not ready, such as a dependency that does not resolve | Install or fix the dependencies in the main folder. If the worker marked the task failed, reopen it (row 9); then start the worker again. Never fix it inside the worktree: its dependency folders are links to the main folder's. |
| 2 | `task_close` refused on a check or on uncommitted work | The task stays in progress: its worker fixes the cause the refusal names and closes again. For a docs task, you do. |
| 3 | `task_close` refused on a file that is not a docs type, in a docs task | That part is code: take it out of the docs task and give it to a worker in a code task (Call MCP tool: `task_start`, kind `code`). |
| 4 | `task_close` refused on a conflict with the feature branch | The rebase is already undone. The task stays in progress: its worker settles the files the refusal names in the worktree and closes again. |
| 5 | Merging the base into the feature branch conflicts | Abort the merge. Call MCP tool: `task_start` for a task whose worker merges the base in its worktree, or raise it to the user. |
| 6 | The reviewer fails the feature branch | One fix task per root cause: blocking findings that share a cause, a module and a rollback boundary, and can be verified together, go in one task whose criteria name each finding; the rest get a task each. Scope and write them with the tmb-software-planning skill (Call MCP tool: `task_start`), then, once they land, correct the docs a fix made false (that skill's `references/delivery.md`) and review again. |
| 7 | A check or a review comment fails an open pull request | A comment, or checks that failed, show up in the "Issues and pull requests changed outside this chat" list at the session start or before your next turn, with the pull request and feature branch. For checks that failed: Call MCP tool: `failed_check_list`, Parameters: pull_request (its number). It gives each failure's id, link and the tasks it may come from, candidates and not blame. A comment the project's account wrote you sort now; anyone else's you tell the user, and sort after their yes. Sort each: a fix → a fix task on that branch, related comments grouped; one that would change an issue's intent or scope → Call MCP tool: `issue_note`, Parameters: issue_id, kind `note`, body (the comment and its link), then ask the user; a question or praise → no task. Each start names its cause: `failed_check` with the failure's id, or `review_comment` with the comment's id from that list. Start fix tasks on its feature branch with `task_start`, cause and cause_ref; once the new tip is reviewed or waived, pushing it updates the same pull request. A check that failed in the merge queue is sorted the same way, on the branch of the pull request that broke it. One that failed on the base branch after a merge: row 15. Once the fix is started, settle why it was not caught before the push, once per cause: `references/failed-check-lesson.md`. |
| 8 | A run may have stalled (Step 2) | Wait if it is active. Confirm termination from the host or an ended run record before recovery. If termination cannot be confirmed, report that and leave it alone. For a confirmed worker exit, read its brief and history (Step 3). Resume with the same `task_id=<id>` if work remains, or use row 14 for a reviewer. If only the close remains, the planner may call `task_close` with id, reason and checklist. Mark each criterion from the commit and check evidence. Abandon only if authorized (Step 5). |
| 9 | A worker marked its task failed: a broken environment or a contradictory spec | Fix the cause the task names. Then Call MCP tool: `task_start`, Parameters: reopen (the task), note (what you fixed), and the corrected spec fields when the spec was wrong. When the worker's shell sandbox refused a test, pass `checks` with the task's own and that test's command: the close runs it outside that shell, on the same host too. Or abandon it (Step 5). |
| 10 | The same task failed its close or its review twice for one cause, or a defect is back after its issue was closed (Step 3) | Find which part is wrong before another run: the spec, the implementation, the environment, the data or the test. A wrong spec: abandon the task (Step 5), then Call MCP tool: `task_start` with the fixed spec and `replaces` naming the old task. A broken environment: row 1. Otherwise reopen it (row 9) with a note naming the cause. A defect that is back: its task is done, so nothing is reopened or replaced; plan a new task with the tmb-software-planning skill, whose criteria prove the fix in the running product, since the earlier proof was the wrong kind. Never weaken a criterion or a check to get a pass; one a reason shows to be wrong is corrected (row 12). |
| 11 | `task_close` refused because the doc review finds defects on doc lines the task changed | The refusal names each line and its finding. The task stays in progress: its owner fixes the lines as the doc review reference in tmb-review says, commits and closes again. |
| 12 | `task_close` kept the task in progress because an item of its checklist is marked not done: not actionable, or not finished | Judge the reason and settle the item yourself, as the tmb-software-planning skill's `references/acceptance.md` says. Call MCP tool: `task_start`, Parameters: reopen (the task), note (why the item changes), criteria (the whole list, corrected), files and checks when a scope changes, and intent when it changes: how to do a hard item goes in the criteria or the intent, because the next worker reads the spec and not the note. Then start a worker again. |
| 13 | A reviewer reported with no verdict: an item of the review's checklist could not be done, and nothing blocks | Remove what stopped it, such as a missing tool or an unclear spec, then start the reviewer again with the item named in its prompt. When you cannot remove it, tell the user what stays unreviewed and ask whether they waive the review. |
| 14 | A reviewer exited without finishing | Read `feature_brief` for the feature. A verdict on the current tip completes the review. If no verdict exists and replacement is authorized, start a reviewer with the same `feature=<name>` line and any findings already reported. The existing review at that tip keeps its test results. |
| 15 | A check fails on the base branch after a merge | Claim the failure with `change_claim`, so that no other session acts on it too. Confirm the cause: run the failed check again at that commit, and compare with the last commit that passed. One that passes again is flaky, and one that an outside service or a changed tool causes is not the merge's: fix those, and revert nothing. Otherwise start the fix on a new feature branch, with cause `failed_check`, then settle the lesson as in row 7. The fix has one hour from the first failed run since the base last passed, unless the user or the project's instructions set another limit or rule out reverts. It is in time when its pull request is open at the limit, whether its checks still run or it waits for its merge. With no open pull request by then, or once the checks of that one fail, revert: a `code` task on a new feature branch whose worker reverts the merge that caused the failure, with its review, checks and pull request as for any change, merged by whoever merges here. Say in the pull request and to the user what is reverted and why. When the revert conflicts with later merges, force nothing: tell the user which merges and ask. Once it merged, reopen the issue of the reverted change, untick the outcomes it no longer meets, and give the reason. |

Never end a run that is still working: a silent run is a judgment, not a timeout.

### Step 5: Abandon authorized work
A task in progress keeps its issue from closing and its feature branch from being abandoned, so report what it blocks and proceed when authorized. Confirm any associated run has terminated first.
Call MCP tool: `task_abandon`
Parameters: id, reason
For a feature branch nobody will merge, or whose work reached the base branch another way:
Call MCP tool: `feature_abandon`
Parameters: feature, reason (and where the work went)

## Examples

Example 1: the same failure twice
User says: "Diagnose the repeated discount failure and fix it using the agreed rounding rule."
Actions: `task_history` shows two closes refused on the same test, which expects a rounding the spec never asked for → `task_abandon` → `task_start` with the rounding in the criteria and `replaces` naming the old task.
Result: a new worker builds to the fixed spec, and the close passes.

Example 2: a status check
User says: "Is anything still running?"
Actions: `run_list` with state `stale` shows a worker with no end time, judged `quiet`. Report that status in chat and stop.

Example 3: an authorized recovery
User says: "If the worker exited and all that remains is closing the task, finish it."
Actions: the host confirms the worker exited. `task_brief` lists its commits, and the commit and recorded checks prove the checklist. Call `task_close` with the reason and evidence.

## Troubleshooting

Error: `the feature branch <name> has an open pull request (…), which GitHub could still merge; close the pull request first, …`
Cause: tmb never closes the user's pull request.
Solution: ask the user to close it, then abandon again.

Error: `the planner closes a worker's task only with a reason: pass reason, …`
Cause: you are closing a worker's task.
Solution: pass `reason` with why the worker did not.

Error: `the feature branch <name> has tasks still in progress or in review (…); close or abandon them first`
Cause: the branch still has work on it.
Solution: close or abandon that task first (Step 5).
