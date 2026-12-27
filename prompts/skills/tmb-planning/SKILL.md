---
name: tmb-planning
description: Plans a change from the user's request to its pull request - scope, spec, worker, review. Use before every new task, even a small one, whenever the user says "add", "build", "fix", "make it", "this is broken" or asks "is the worker done?", and at acceptance, as in "is it ready", "ready to merge?", "give me the delivery report", "will this design work", or a benchmark failing while the tests pass. Covers scoping from the code graph, a spec with provable criteria, checking on a running worker, the pick of a standard or deep review, the review, the delivery report and the pull request. Do NOT use for a refused close, a failed review or a stalled run (use tmb-recovery instead) or for writing a docs task once it is started (use tmb-docs instead).
metadata:
  mcp-server: tmb
---

# Planning a task, from request to pull request

The worker and the reviewer know the work from the spec alone, so a spec built on a guess misleads them. The phases run in order.

## Instructions

### Phase 1: Before the task

#### Step 1: Read the goal
At resume, before you act on an open feature branch the session start lists, tell the user from the record what it is for, what is verified, what is blocked and the next action: `feature_brief` gives its review state and next step, `issue_get` the goal above each issue it serves. Never answer from memory.

When the goal has no issue yet, agree its text in chat, then record it (unattended: at once, as your reading):
Call MCP tool: `issue_form_list`
Parameters: none
Wait for: the project's issue forms and their fields
Call MCP tool: `issue_create`
Parameters: title (as agreed, by `references/titles.md`); form and fields (the form that fits, answered by field id), or body when the project has no form or none fits
Wait for: the new issue's id. A required field you cannot answer stays empty: the issue is marked for triage.
An issue's title states the problem; a task's and a pull request's starts with a verb; 3 to 7 words each: `references/titles.md`.

With `posting` in the answer, tmb creates it on GitHub: don't. One you create there gets a type its organization defines.
Before you file an issue or open a pull request, read the repo's `required` with `settings_get` and fill it, with any tool, from the project's labels, types, fields and milestones; ask the user before you make a new label or milestone. When an answer has `lacks`, fill those.
An issue's status is GitHub's, not a task's state. tmb moves it: in_progress when a task starts, in_review when the pull request opens, done at the close, backlog when every task is abandoned. Set one yourself only for what tmb cannot see, such as todo for work chosen next or not_planned for work given up: a local issue's with `issue_update`, a remote's issue on the remote.

Call MCP tool: `issue_get`
Parameters: id (the issue the task serves)
Wait for: its text, its decisions, its `intent` and each `author`: whose decision an issue's or a parent's text carries. The goal above the issue comes from `intent`: each parent issue's body and every decision on it, nearest parent first, and the milestone's description. A decision stays in force until a later one says it replaces it, within the scope it names: an unrelated newer decision leaves an older constraint standing; an assumption a planner recorded never counts as the user's intent. A later decision that conflicts with an earlier one without saying so is a question for the user, never settled by date. A decision in force beats the issue's first text.
When the goal is vague, untestable or past what the user asked, pin it down with them first.
Assign an unassigned issue you file or take to `account` (`settings_get`; a repo's wins; any listed is ours: assign the first) or to whom the user names: a remote's on the remote, a local one with `issue_update`. `account` unset: ask the user once and store it; till then assign nobody. Change an assignee or review request only when the user asks.
Record how issues relate as links, not prose: tmb's intent and integration order read only links. An issue that serves a larger goal gets `issue_update` with link kind `parent`; one that cannot land before another gets `blocked_by`, with its stage (implementation, validation or integration) when known. Read `intent` again before you dispatch a task and before you accept the work.
Every issue gets a checklist when you create it, and one you take without a checklist gets it before its first task: a `## Required outcomes` section of `- [ ]` items in the body, written as `references/acceptance.md` says. Before committing substantial implementation, read `references/review-strategy.md` and pick a standard or a deep review.
Keep provenance, quoting no chat: what the user agreed is theirs; your reading, assumption or recommendation is marked yours. End an issue, note, decision and, only where the session start says so, a remote post with its attribution line: the user's when they agreed or asked for it, else yours, with the `decision/needs-human` label when the decision was theirs to make. A recommendation may become a reversible default within the work you were given, never a change of scope, an acceptance threshold, a budget or anything left to the user. A default applied when no one can answer is a note marked your assumption, with origin, scope and reason, never a decision. A clear replacement by the user needs no second confirmation: record what it replaces. Only the user replaces a requirement of theirs.
Reuse the evidence workers and check runs recorded while its revision, inputs and environment still apply; repeat only a check that is missing, stale, contradictory or challenged. Revisit the design when several tasks bring no improvement. An abandoned task leaves its outcome open unless another task covers it or the user removes it.

#### Step 2: Reuse or build
| What you find | What you do |
|---|---|
| A maintained package the project can depend on covers it | Still a build: the spec depends on that package and says so in its assumptions |
| The project already has code that does most of it | Build on it: name that code in the intent, from `code_graph_find` or `code_graph_symbol` |
| Nothing fits | Build it from scratch |

Look with `code_graph_find` for the project's own code and in its dependency file for packages; stop at the first row that fits, or after one search each finds nothing.
Call MCP tool: `issue_note`
Parameters: issue_id (from Step 1), kind `decision`, body (the call and one line of why)
Wait for: the decision on the issue

#### Step 3: A defect: search the record, then reproduce it
Call MCP tool: `issue_search`
Parameters: queries (the symptom in the reporter's words and two other phrasings)
Wait for: earlier issues on it. One that called it fixed: read it (`issue_get`, its tasks' `task_history`), note on the new issue why that fix did not hold, and have the criteria prove the fix in the running product, not by the kind of test that passed before.
Reproduce it on the tip the fix lands on, the open feature branch or else the base branch, before `task_start`.
Call MCP tool: `issue_note`
Parameters: issue_id, kind `note`, body (the command and its output, or that it no longer happens and at which commit)
A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.

#### Step 4: Scope from the code graph
Load tmb's graph tools first if not yet loaded.
Call MCP tool: `code_graph_scope`
Parameters: objective, feature (always: the branch the task goes on), anchors (the symbols, files or folders it is about), area or skip_areas such as `["tests"]`
Wait for: a draft of the files in scope, why each is there, and the tests that cover them.

Fill each gap the draft leaves with one lookup, passing `feature` to read the open feature branch and `task_id` to read an open task's commit:

| To learn | Call MCP tool |
|---|---|
| The project's layout | `code_graph_map` |
| Which areas depend on which, by calls and imports | `code_graph_edges` |
| How something works, or which part does it | `code_search`, `queries` in two or three different wordings |
| Where a thing lives | `code_graph_find` |
| What calls, imports and tests a symbol or file | `code_graph_symbol` |
| What a change may break: callers at every depth and their tests | `code_graph_impact` |
| The tests to run for a change | `code_graph_tests_for` |
| How far to trust a thin answer | `code_graph_stats` |

Something you learned here that no concept says: record it now (tmb-code-graph-knowledge).

Read a file only to settle what the graph cannot answer. For each miss or wrong answer:
Call MCP tool: `code_graph_feedback`
Parameters: lookup, query, detail (what was wrong)
Wait for: the miss recorded

When the task adds a file or a folder, say in the intent which existing folder it belongs to and why, from `code_graph_map`'s layout.

#### Step 5: Write the spec

| `task_start` field | What goes in it |
|---|---|
| `title` | The task's title, by `references/titles.md`. |
| `intent` | What to change and why, in full, as the general rule the change implements and where each of the rule's values lives: a setting, a named constant or a data file, never a value a test happens to use. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. Each error or edge case the intent names has a reason: a reproduced defect, a stated requirement, data loss, a security exposure, or a serious failure in ordinary use. An unsupported input that can be refused safely gets a clear refusal; a low-impact hypothetical goes under Out of scope. |
| `files` | The files and folders in scope, from Step 4's draft and your judgment. |
| `criteria` | The task's checklist, ticked by the worker at its close, in two parts (`references/acceptance.md`). **Code:** 2 to 5 testable statements, then "Scope: only ... changed". **Tests:** "Tests: <file>: <cases>", then "Test scope: only ... written, changed or run". Each scope is an item of its own. Each statement breaks down an item of the issue's checklist and ends with its source in brackets: that item, or a decision on the issue. Your own interpretation is not a source. A criterion with no source is an assumption: move it there or ask the user. |
| `doc` | The design doc the task implements, from `doc` with action `list`, when the record holds one. The worker and the reviewer read it. |
| `checks` | Commands this task adds to the project's checks: the test files the checklist's tests part names, and the type check or lint where the project has one. Never the whole suite. Prefer the project's own scripts. |
| `review`, `review_reason` | The review you picked, `standard` or `deep`, and why in one line (`references/review-strategy.md`). |

Treat 8 files, 8 checks, 5 code criteria and about 5,000 characters of intent as signals to split, not targets. Split where the parts deliver value, roll back or verify on their own, run usefully in parallel, or would not fit one worker run; each part's intent names the parts beside it. Fixes that share one root cause, module and rollback boundary go in one task whose criteria name each finding. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal. Each item of the issue's checklist is served by some task's criteria, this one's or a later one's you name on the issue.

#### Step 6: Dry-run the checks
Call MCP tool: `check_dry_run`
Parameters: feature (the task's feature branch; leave it out for the base branch), commands (Step 5's checks)
Wait for: each command's exit code and its output's end
The project's checks pass on the tip, and each new test check runs and fails only for the missing work; a type check or lint passes on the tip. A typo, a missing tool or a wrong path is a failure the worker cannot fix: correct the command and dry-run again.

#### Step 7: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind (`code` or `docs`), feature, title, intent, files, criteria, checks, doc, review, review_reason (from Step 5), replaces (an abandoned task this one takes over), and for rework cause and cause_ref (`references/rework-cause.md`)
Wait for: the task id, its worktree, and the open tasks that share a file with this one: git settles overlaps at the merge.
Leave `repo` out, and always name `feature`: without it a task may land on another. An open pull request on the branch grows with the reviewed tip: say so; never ask whether to stack.
A code task: its worktree links the main folder's dependencies, so keep them installed and current. Start the worker with the brief's `task_id=<id>` line at the head of its prompt; a brief carrying `startOn` is started by running its command instead. If the user names a model for any start on another host, add `--model` with its full id (an alias may mean an older one); tell them if another ran. A docs task: write it yourself (tmb-docs).

### Phase 2: While the task runs

#### Step 8: Probe the task
Call MCP tool: `task_brief`
Parameters: id (from Step 7)
Wait for: the task's state and its commit, if any
Call MCP tool: `run_list`
Parameters: task_id
Wait for: the task's runs and whether each still runs
A run still going: wait for the worker's report; a close it is still fixing is the worker's. No run going and the task still open: the tmb-recovery skill. Never read the worker's files by hand.

### Phase 3: After the task

#### Step 9: Verify the close
The worker closes its own task; you close docs tasks. `task_close` passes only when every item of the task's checklist is ticked and every check passes on the commit.
Every item ticked: take the task as done, and check none of them again. An item the worker could not finish keeps the task in progress, with the reason beside it: judge the reason and settle the item yourself (`references/acceptance.md`).
Read its answer: a file changed outside the spec → decide whether the task should have touched it. Then check the review you picked against what the close showed (`references/review-strategy.md`). The main folder changed since the start → report it to the user like a merge conflict: each file, whether it was added, changed or deleted, and the command that puts it back. Never put a file back yourself: the change may be the user's own.

#### Step 10: Record what the code graph should learn
A folder the task added in no area: the tmb-code-graph-knowledge skill.

#### Step 11: Bring the base branch in
When the topic is done, and earlier whenever the base moved, so the review judges a tip that holds it: merge the base branch into the feature branch and push it; once a pass or a waiver covered a commit of it (since it was made or reopened), push only once one covers the new tip. A conflict: the tmb-recovery skill.
The review takes only a tip that a task's close or a merge of the base made: any other commit put on the branch fails it.

#### Step 12: Review the branch
Call MCP tool: `feature_brief`
Parameters: feature, review (your pick)
Wait for: its tests, then the `feature=<name>` line (`references/review-strategy.md`, "Open the review"); with `docsOnly`, skip the deep-review parts
Start the reviewer with that line at the head of its prompt; for a brief carrying `startOn`, run its command instead. Name a raised pick in a subagent's prompt. In a deep review, check the rules the change touches with the tmb-doc-review skill before you start it. A fail: the tmb-recovery skill. The reviewer judges the branch when the topic is done, never mid-way, and again at each new tip after a fail or a base merge. `feature_review` is refused while a task is open, so an early pull request then needs the user's waiver.
On a pass, judge the design fit: each group in the brief names its task's design `doc`; read it and check the task's commits follow it. Judge a task with no doc against its issue's decisions. Fix misfits one task per root cause, like a fail.
In a deep review, run the system review now (tmb-system-review).
A panel review takes the user's yes and your ruling: `references/review-strategy.md`, "Run a panel".
Then verify the issue's checklist, item by item, with the product check (`references/acceptance.md`), check the pick again, and give the user the delivery report with the pull request.

#### Step 13: Get the pull request open, and merged when the project allows
One pull request per feature branch. Unless the user or the contributing guide says otherwise, you group tasks and decide when it opens, into the base branch, once you fetched it, the pushed tip holds it and a pass or the user's waiver covers that tip. Its title follows `references/titles.md`. Its body says how to merge it (as the remote allows, else squash), names no record id and, unless every outcome is met, names an issue by plain reference, not closing keyword. A queued issue gets its number by `tmb sync`, then `issue_get`. Give the user its link.
When it opens with nobody asked for a review (CODEOWNERS asks by itself), ask `account` (a list's first); GitHub refuses its author: if they opened it, tell the user nobody is asked. Read back an assignee or request you wrote; tell the user if the remote did not keep it.
tmb tells you each check's result at your next prompt or session start; do not poll pending ones. On a fail, start a fix task on the branch for the failing check.
The user merges. You merge only if `pr_merger` is `planner` (a repo's wins), once every check passed, at the commit a pass or waiver covers.
On a base with a merge queue a merge only queues it: report it queued, and merged only once GitHub says so. When it leaves unmerged, say why, from its timeline on GitHub, then fix that and queue it again.
After each merge, yours or the user's, settle each issue it served, then run `tmb index` without asking, both as `references/acceptance.md`, "After a merge", says.

### The product check and the delivery report
Read `references/acceptance.md` before you report a goal met or recommend delivery or merge.

## Examples

Example 1: a feature
User says: "add a CSV download to the orders report"
Actions:
1. Phase 1: `issue_get` → `code_graph_find` shows the project already depends on a CSV library → `issue_note` decision "build on the CSV library" → `code_graph_scope` drafts `src/reports/orders/` and its tests → dry-run the checks → `task_start` → worker.
2. Phase 2: `task_brief` shows the task in progress with no commit yet: wait.
3. Phase 3: the close passes → the base merged in → reviewer → pull request.
Result: one pull request with the button and its tests, from this spec:

```text
title: Add CSV download to orders report
intent: Add a "Download CSV" button to the orders report, so finance can open the rows in a spreadsheet. The file holds the rows the report shows, with its current filters, one column per visible column, in the same order.
  Assumptions: use the CSV library the project already depends on; the file name is orders-<YYYY-MM-DD>.csv.
  Out of scope: other reports, scheduled exports, Excel files.
files: src/reports/orders/, tests/reports/orders/
criteria:
  - The button downloads a CSV of exactly the filtered rows shown on the page [outcome on the issue: the file matches the page].
  - Columns and their order match the visible table [decision on the issue: same columns as the screen].
  - Scope: only src/reports/orders/ changed.
  - Tests: tests/reports/orders/csv.test.ts: the filter, the column order, an empty report.
  - Test scope: only tests/reports/orders/ written, changed or run.
checks:
  - npm test -- tests/reports/orders
  - npm run typecheck
```

Example 2: a defect that will not reproduce
User says: "login is broken on Safari"
Actions: the login test run on the feature branch's tip passes in every browser it covers → `issue_note` note with the run → no task.
Result: you ask the user for the steps and the Safari version that fail.

## Troubleshooting

Error: a `check_dry_run` command exits 127 (command not found)
Cause: the tool is not installed in the main folder, or the script name is wrong.
Solution: use the project's own script, or install the dependency in the main folder.

Error: a new test check passes already in `check_dry_run`
Cause: it does not test the new work. A type check or lint is meant to pass.
Solution: point it at the test the worker will write, or add a criterion it proves.

Error: `no feature branch is open, and every task is cut from one; …`
Cause: `task_start` with no open feature branch.
Solution: `feature_start` with a name for the work, then start the task.

Error: `<n> feature branches are open (<names>); name the one this task belongs to with feature`
Cause: `task_start` named none.
Solution: pass `feature`; a request that adds to an open branch's work goes on that branch.
