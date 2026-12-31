---
name: tmb-software-planning
description: Plans repository changes through tasks, review and pull requests. Use for software implementation, fixes, repository changes and delivery acceptance. Do not load for everyday advice or nontechnical planning.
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
Parameters: title (as agreed, by the [title guide](references/titles.md)); form and fields (the form that fits, answered by field id), or body when the project has no form or none fits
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
Keep provenance, quoting no chat: what the user agreed is theirs; your reading, assumption or recommendation is marked yours. End an issue, note, decision and, only where the session start says so, a remote post with its attribution line: the user's when they agreed or asked for it, else yours, with the `decision/needs-human` label when the decision was theirs to make. A recommendation may become a reversible default within the work you were given, never a change of scope, an acceptance threshold, a budget or anything left to the user. A clear replacement by the user needs no second confirmation: record what it replaces. Only the user replaces a requirement of theirs.
Reuse the evidence workers and check runs recorded while its revision, inputs and environment still apply; repeat only a check that is missing, stale, contradictory or challenged. Revisit the design when several tasks bring no improvement. An abandoned task leaves its outcome open unless another task covers it or the user removes it.

#### Step 2: Evaluate the means

Separate the requested outcome and explicit constraints from proposed technology. Check existing code with `code_graph_find` and the dependency file. For routine changes, reuse the local implementation and continue.

For substantial choices, follow your role's general advice: seek current alternatives by outcome and evidence against the proposal, and compare direct adoption, integration, building and doing nothing, including maintenance and ownership costs. Try a representative workflow when safe and authorized, or examine independent user reports. Record the decision and its reason with `issue_note` as a decision.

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

Then settle the task's reach, which sets its test scope and review (`references/review-strategy.md`, "Find the reach").

Something you learned here that no concept says: record it now (tmb-code-graph-knowledge).

Check the proposed scope against the user’s outcome, design and decisions. Resolve architecture changes before assigning work. Keep the intended change and affected contracts in the intent. Put the relevant observed entry points and gaps in `scope_evidence` at task start. Read the source needed to settle what the graph cannot answer. For each miss or wrong answer:
Call MCP tool: `code_graph_feedback`
Parameters: lookup, query, detail (what was wrong)
Wait for: the miss recorded

For a new file or folder, say in the intent which existing folder it belongs to and why.

#### Step 5: Write the spec

Use [The task spec](references/acceptance.md#the-task-spec) field guide. Trace each part of the goal to a criterion or an out-of-scope line before starting the task.

#### Step 6: Dry-run the checks
Call MCP tool: `check_dry_run`
Parameters: feature (the task's feature branch; leave it out for the base branch), commands (Step 5's checks)
Wait for: each command's exit code and its output's end
The project's checks pass on the tip, and each new test check runs and fails only for the missing work; a type check or lint passes on the tip. A typo, a missing tool or a wrong path is a failure the worker cannot fix: correct the command and dry-run again.

#### Step 7: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind (`code` or `docs`), feature, title (by the [title guide](references/titles.md)), intent, files, criteria, checks, doc, review, review_reason (from Step 5), scope_evidence (when Step 4 produced grounded observations), replaces (an abandoned task this one takes over), and for rework cause and cause_ref (`references/rework-cause.md`)
Wait for: the task id, its worktree, and the open tasks that share a file with this one: git settles overlaps at the merge.

For `scope_evidence`, use the full commit read as `base` (`freshness.feature.commit` for a feature graph or `freshness.commit` for the base graph) and name the lookup in `source`. Include up to eight short file or symbol pointers in `anchors` and up to eight known `gaps`, such as relevant `unresolvedAnchors` or limits named in `freshness`. Leave the field out when the observations have no known commit.
Leave `repo` out, and always name `feature`: without it a task may land on another. An open pull request on the branch grows with the reviewed tip: say so; never ask whether to stack.
A code task's worktree links the main folder's dependencies. Keep them installed and current. Start the worker's prompt with the brief's `task_id=<id>` line, then give the task title and work. Use work titles in progress and completion reports. Write docs tasks yourself (tmb-docs).

For workers and reviewers, run the brief's `startOn` command when present. If the user names a model for a start on another host, add `--model` with its full id and report if another ran. For subagents, use the session's host-specific launch instructions. Follow any `spawnNameHelp` in the brief to supply a short ASCII display title. After a failed launch, read the brief again before retrying.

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
Trust the completed checklist. Before acceptance, resolve any new caller or gap the close revealed. Use the integrated range and existing evidence, then assign targeted follow-up for any remaining risk. Verify that the combined work meets the user’s outcome and fits the design without rerunning Worker checks or repeating the diff review. An item the worker could not finish keeps the task in progress, with its reason: judge that and settle the item yourself (`references/acceptance.md`).
Read its answer: a file changed outside the spec → decide whether the task should have touched it. Then check the review you picked against what the close showed (`references/review-strategy.md`). The main folder changed since the start → report it to the user like a merge conflict: each file, how it changed, and the command that puts it back. Never put a file back yourself: the change may be the user's own.

#### Step 10: Record what the code graph should learn
A folder the task added in no area: the tmb-code-graph-knowledge skill.

#### Step 11: Bring the base branch in
When the topic is done, and earlier whenever the base moved, merge it into the feature branch and push; with a merge queue on it, only when the brief's `lacksBase.reviewHolds` is false. Once a pass or a waiver covered a commit of the branch since it was made or reopened, push only once one covers the new tip. A conflict: the tmb-recovery skill.
The review takes only a tip a task's close or a base merge made.

#### Step 12: Review the branch
Call MCP tool: `feature_brief`
Parameters: feature, review (your pick)
Wait for: its tests, then the `feature=<name>` line (`references/review-strategy.md`, "Open the review"; before it, "Let the reviewer read first"); with `docsOnly`, skip the deep-review parts
Use Step 7's launch instructions and start the reviewer's prompt with that line, then name the work and any raised review pick. In a deep review, check the rules the change touches with the tmb-doc-review skill before you start it. A fail: the tmb-recovery skill. No report: "Check on a running reviewer" there. Review when the topic is done, never mid-way, and again at each new tip after a fail or a base merge. With a task open it is refused: an early pull request needs the user's waiver.
On a pass, judge the design fit: each group in the brief names its task's design `doc`; read it and check the task's commits follow it. With no doc, judge a task against its issue's decisions. Fix misfits like a fail.
In a deep review, run the system review now (tmb-system-review).
A panel review takes the user's yes and your ruling: `references/review-strategy.md`, "Run a panel".
Then verify the issue's checklist, item by item, with the product check (`references/acceptance.md`), check the pick again, and give the user the delivery report with the pull request.

#### Step 13: Get the pull request open, and merged when the project allows
One pull request per feature branch. Unless the user or the contributing guide says otherwise, you group tasks and decide when it opens, into the base branch, once you fetched it, the pushed tip holds it (or `lacksBase.reviewHolds`) and a pass or the user's waiver covers that tip. Its title follows the [title guide](references/titles.md). Its body says how to merge it (as the remote allows, else squash), names no record id and, unless every outcome is met, names an issue by plain reference, not closing keyword. A queued issue gets its number by `tmb sync`, then `issue_get`. Give the user its link.
When it opens with nobody asked for a review (CODEOWNERS asks by itself), ask `account` (a list's first); GitHub refuses its author: if they opened it, tell the user nobody is asked. Read back an assignee or request you wrote; tell the user if the remote did not keep it.
tmb tells you each check's result at your next prompt or session start; do not poll pending ones. On a fail, start a fix task on the branch for the failing check.
The user merges. You merge only if `pr_merger` is `planner` (a repo's wins), once every check passed, at the commit a pass or waiver covers.
With a merge queue a merge only queues. Once merged, settle its issues, look at the base branch's checks, then, as after a pull or when a session start asks, run `tmb index` and settle its list (`references/acceptance.md`, "After a merge").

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
