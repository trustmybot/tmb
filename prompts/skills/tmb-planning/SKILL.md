---
name: tmb-planning
description: Plans a task from request to pull request in three phases - before the task (goal, reuse or build, reproduce a defect, scope from tmb's code graph, a spec with sourced criteria and dry-run checks), while it runs (probe the worker's run), and after it (verify the close, record what the code graph should learn, review and the pull request). Use before every task_start, and whenever the Human asks for a change, a feature or a fix ("add", "build", "make it", "this is broken"), even when the task looks too small to plan; use it again to check on a running task ("is the worker done?"). Not for a task whose close or review failed, or a run that went silent: that is the tmb-recovery skill.
metadata:
  mcp-server: tmb
---

# Planning a task, from request to pull request

The worker and the reviewer judge the work from the spec alone, not from this conversation, so a spec built on a guess sends them after the wrong thing. The phases run in order; each one ends where the next begins.

## Instructions

### Phase 1: Before the task

#### Step 1: Read the goal
Call MCP tool: `issue_get`
Parameters: id (the issue the task serves)
Wait for: its text and decisions. The newest decision is the one in force and beats the issue's first text.
When the goal is vague, untestable or past what the Human asked, pin it down with the Human before you go on.

#### Step 2: Reuse or build
Decide whether something maintained already does the work.

| What you find | What you do |
|---|---|
| A package the project can depend on covers it | Still a build: the spec depends on that package and says so in its assumptions |
| The project already has code that does most of it | Build on it: name that code in the intent, from `graph_find` or `graph_symbol` |
| Nothing fits | Build it from scratch |

Call MCP tool: `discussion_append`
Parameters: issue_id (from Step 1), kind `decision`, body (the call and one line of why)

#### Step 3: A defect: reproduce it first
Reproduce it on the tip the fix lands on, the open feature branch or else the base branch, before `issue_create` or `task_start`.
Call MCP tool: `discussion_append`
Parameters: issue_id, kind `note`, body (the command and its output, or that it no longer happens and at which commit)
A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.

#### Step 4: Scope from the code graph
Load tmb's graph tools first if they are not loaded yet.
Call MCP tool: `graph_scope`
Parameters: objective, anchors (the symbols or files it is about), area or skip_areas such as `["tests"]`
Wait for: a draft of the files in scope, why each is there, and the tests that cover them. It reads the open feature branch.
Fill the gaps with `graph_map` (the layout), `graph_find` (where a thing lives) and `graph_symbol` (what calls, imports and tests it); pass `feature` to them to read the open feature branch, and `task_id` to read an open task's commit. Read a file only to settle what the graph cannot answer.
Each miss or wrong answer: Call MCP tool: `graph_miss`, Parameters: lookup, query, detail.
When the task adds a module, a file or a folder, say in the intent which existing folder it belongs to and why, from `graph_map`'s layout: the worker follows the project's layout and does not invent one.

#### Step 5: Write the spec

| `task_start` field | What goes in it |
|---|---|
| `intent` | What to change and why, in full, as the general rule the change implements and where each of the rule's values lives: a setting, a named constant or a data file, never a value a test happens to use. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. |
| `files` | The files and folders in scope, from Step 4's draft and your judgment. |
| `criteria` | 2 to 5 testable statements. Each ends with its source in brackets: the Human's words quoted, or the decision on the issue. A criterion with no source is an assumption: move it there or ask the Human. |
| `checks` | Commands this task adds to the project's checks: the tests for the paths it touches, and the type check or lint where the project has one. Prefer the project's own scripts. |

Split the task when it would pass 8 files, 8 checks, 5 criteria or about 5,000 characters of intent, so one worker run finishes it; each part's intent names the parts beside it. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal.

#### Step 6: Dry-run the checks
CRITICAL: Run the spec's checks through `check_dry_run` before `task_start`.
Call MCP tool: `check_dry_run`
Parameters: commands (the spec's checks), feature (the branch the task is cut from)
Wait for: each command runs and fails only for the missing work. A typo, a missing tool or a wrong path fails for a reason the worker cannot fix: correct the command and dry-run again.

#### Step 7: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind (`code` or `docs`), feature, intent, files, criteria, checks (from Step 5), replaces (a dropped task this one takes over)
Wait for: the task id, its worktree, and the open tasks that share a file with this one, as information: git settles an overlap at the fold.
A code task: start the worker with the brief's `task_id=<id>` line at the head of its prompt. A docs task: write it yourself with the tmb-docs skill.

### Phase 2: While the task runs

#### Step 8: Probe the run
Call MCP tool: `run_list`
Parameters: state `running`, task_id (from Step 7)
Wait for: the worker's run and its start time.
Call MCP tool: `task_history`
Parameters: id (the task)
Wait for: each close attempt, its check results, and the runs.
Whether the worker is still active is the host's to tell: use the host's own view of its agents. A close attempt that failed is the worker's to fix; wait for its next one. A run that went silent: the tmb-recovery skill.

### Phase 3: After the task

#### Step 9: Verify the close
The worker closes its own task; you close docs tasks. `task_close` passes only when every check passes on the commit.
Read its answer: a file changed outside the spec → decide whether the task should have touched it. The main folder changed since the start → report each file, whether it was added, changed or deleted, and the command that puts it back to the Human; never put it back yourself.

#### Step 10: Record what the code graph should learn
When the task taught you a flow or a rule across files, or added a folder in no area, follow the tmb-code-graph-knowledge skill.

#### Step 11: Review and the pull request
At the milestone:
1. Call MCP tool: `feature_update`, Parameters: feature. Wait for: the base branch brought in; a conflict changes nothing and names the files.
2. Call MCP tool: `feature_brief`, Parameters: feature. Start the reviewer with its `feature=<name>` line at the head of its prompt.
3. A fail: one task per blocking finding (back to Phase 1), then review again.
4. Call MCP tool: `feature_pr`, Parameters: feature, title, body. Wait for: the pull request's link, which you give the Human.

## Examples

Example 1: a feature
User says: "add a CSV download to the orders report"
Actions:
1. Phase 1: `issue_get` → `graph_find` shows the project already depends on a CSV library → `discussion_append` decision "build on the CSV library" → `graph_scope` drafts `src/reports/orders/` and its tests → `check_dry_run` → `task_start` → worker.
2. Phase 2: `run_list` shows the run open and `task_history` no close attempt yet: wait.
3. Phase 3: the close passes → `feature_update` → reviewer → `feature_pr`.
Result: one pull request with the button and its tests, from this spec:

```text
intent: Add a "Download CSV" button to the orders report, so finance can open the rows in a spreadsheet. The file holds the rows the report shows, with its current filters, one column per visible column, in the same order.
  Assumptions: use the CSV library the project already depends on; the file name is orders-<YYYY-MM-DD>.csv.
  Out of scope: other reports, scheduled exports, Excel files.
files: src/reports/orders/, tests/reports/orders/
criteria:
  - The button downloads a CSV of exactly the filtered rows shown on the page ["export what I'm looking at", the Human].
  - Columns and their order match the visible table [decision on the issue: same columns as the screen].
  - A value holding a comma or a quote opens as one cell in a spreadsheet [decision on the issue: reuse the CSV library].
checks:
  - npm test -- tests/reports/orders
  - npm run typecheck
```

Example 2: a defect that will not reproduce
User says: "login is broken on Safari"
Actions: the login test run on the feature branch's tip passes in every browser it covers → `discussion_append` note with the run → no task.
Result: you ask the Human for the steps and the Safari version that fail.

Example 3: checking on a worker
User says: "is the export task done yet?"
Actions: `run_list` state `running` shows the worker's run open → `task_history` shows one close refused on lint, then a second attempt in progress.
Result: you tell the Human the worker is fixing a lint failure; no action yet.

## Troubleshooting

Error: `check_dry_run`: command not found
Cause: the tool is not installed in the main folder, or the script name is wrong.
Solution: use the project's own script, or install the dependency in the main folder.

Error: `check_dry_run`: a check passes already
Cause: it does not test the new work.
Solution: point it at the test the worker will write, or add a criterion it proves.

Error: `task_start` refused on a field
Cause: the refusal names the field.
Solution: fix that field and call again.

Error: `task_start` refused: the review mode is not set
Cause: onboarding is not done.
Solution: the tmb-onboarding skill.

Error: `task_close` or the review fails
Cause: a check, a conflict or a blocking finding.
Solution: the tmb-recovery skill.
