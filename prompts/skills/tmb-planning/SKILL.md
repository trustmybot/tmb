---
name: tmb-planning
description: Plans a change from the user's request to its pull request - scope, spec, worker, review. Use before every new task, even a small one, whenever the user says "add", "build", "fix", "make it", "this is broken" or asks "is the worker done?", and at acceptance: "is it ready", "ready to merge?", "give me the delivery report", "will this design work", or a benchmark failing while the tests pass. Covers scoping from the code graph, a spec with provable criteria, checking on a running worker, the pick of a standard or deep review, the review, the delivery report and the pull request. Do NOT use for a refused close, a failed review or a stalled run (use tmb-recovery instead) or for writing a docs task once it is started (use tmb-docs instead).
metadata:
  mcp-server: tmb
---

# Planning a task, from request to pull request

The worker and the reviewer judge the work from the spec alone, not from this conversation, so a spec built on a guess sends them after the wrong thing. The phases run in order; each one ends where the next begins.

## Instructions

### Phase 1: Before the task

#### Step 1: Read the goal
At resume, before you act on an open feature branch the session start lists, tell the Human from the record what it is for, what is verified, what is blocked and the next action: `feature_brief` gives its review state and next step, `issue_get` the goal above each issue it serves. Never answer from memory.

When the goal has no issue yet, agree its text in chat, then record it (unattended: at once, as your reading):
Call MCP tool: `issue_form_list`
Parameters: none
Wait for: the project's issue forms and their fields
Call MCP tool: `issue_create`
Parameters: title (as agreed); form and fields (the form that fits, answered by field id), or body when the project has no form or none fits
Wait for: the new issue's id. A required field you cannot answer stays empty: the issue is marked for triage.
An issue created on GitHub gets its type there too, one its organization defines.
Before you file an issue or open a pull request, read what `required` asks of the repo with `settings_get` and fill it, with any tool, from the project's existing labels, types, fields and milestones; ask the Human before you make a new label or milestone. When an answer has `lacks`, fill those.
An issue's status is GitHub's, not a task's state. tmb moves it: in_progress when a task starts, in_review when the pull request opens, done at the close, backlog when every task is abandoned. Set one yourself only for what tmb cannot see, such as todo for work chosen next or not_planned for work given up: a local issue's with `issue_update`, a remote's issue on the remote, with whatever you have.

Call MCP tool: `issue_get`
Parameters: id (the issue the task serves)
Wait for: its text, its decisions, its `intent` and each `author`: whose decision an issue's or a parent's text carries. The goal above the issue comes from `intent`: each parent issue's body and every decision on it, nearest parent first, and the milestone's description. A decision stays in force until a later one says it replaces it, within the scope it names: an unrelated newer decision leaves an older constraint standing; an assumption a planner recorded never counts as the Human's intent. A later decision that conflicts with an earlier one without saying so is a question for the Human, never settled by date. A decision in force beats the issue's first text.
When the goal is vague, untestable or past what the Human asked, pin it down with them first.
Assign an unassigned issue you file or take to `account` (`settings_get`; any in a list is ours: assign the first) or to whom the Human names: a remote's on the remote, a local one with `issue_update`. `account` unset: ask the Human once and store it; until then assign nobody. Change an assignee or review request only when the Human asks.
Record how issues relate as links, not prose: tmb's intent and integration order read only links. An issue that serves a larger goal gets `issue_update` with link kind `parent`; one that cannot land before another gets `blocked_by`, with its stage (implementation, validation or integration) when known. Read `intent` again before you dispatch a task and before you accept the work.
For a new issue with required outcomes, keep them in one section of its body, the form tmb's automatic closure reads (below). Before committing substantial implementation, read `references/review-strategy.md` and pick a standard or a deep review.
Keep provenance, quoting no chat: what the Human agreed is theirs; your reading, assumption or recommendation is marked yours. End a remote post with the session start's attribution line, if any: the Human's when they agreed the text or asked for it posted, else yours, with the `decision/needs-human` label when the decision was theirs to make. A recommendation may become a reversible default within the work you were given, never a change of scope, an acceptance threshold, a budget or anything left to the Human. A default applied when no one can answer is a note marked as your assumption, with origin, scope and reason, never a decision. A clear replacement by the Human needs no second confirmation: record what it replaces. Only the Human replaces a requirement of theirs.
Reuse the evidence workers and check runs recorded while its revision, inputs and environment still apply; repeat only a check that is missing, stale, contradictory or challenged. Revisit the design when several tasks bring no improvement. An abandoned task leaves its outcome open unless another task covers it or the Human removes it.

The required outcomes, one section per issue:

```markdown
## Required outcomes

- [ ] An observable outcome, in the Human's terms
```

- **Met.** Tick an item only with its evidence and the revision it applies to, on the item or in a note it cites.
- **Removed.** Strike it (`~~...~~`) only on the Human's recorded removal, citing that decision.
- **Changed.** When its evidence goes stale or a replacement changes it, untick or replace the line and note why.
- **Recorded, not verified.** A ticked box is a record; the product check still looks at the evidence. tmb keeps the issue open while any item in any such section is unticked, and flags a second section: keep one.

#### Step 2: Reuse or build
Decide whether something maintained already does the work.

| What you find | What you do |
|---|---|
| A package the project can depend on covers it | Still a build: the spec depends on that package and says so in its assumptions |
| The project already has code that does most of it | Build on it: name that code in the intent, from `code_graph_find` or `code_graph_symbol` |
| Nothing fits | Build it from scratch |

Look with `code_graph_find` for the project's own code and with the project's dependency file for packages; stop at the first row that fits, or after one search each finds nothing.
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
Load tmb's graph tools first if they are not loaded yet.
Call MCP tool: `code_graph_scope`
Parameters: objective, feature (always: the branch the task goes on), anchors (the symbols, files or folders it is about), area or skip_areas such as `["tests"]`
Wait for: a draft of the files in scope, why each is there, and the tests that cover them.

Fill each gap the draft leaves with one lookup, passing `feature` to read the open feature branch and `task_id` to read an open task's commit:

| To learn | Call MCP tool |
|---|---|
| The project's layout | `code_graph_map` |
| Which areas depend on which: the calls and imports between them | `code_graph_edges` |
| Where a thing lives | `code_graph_find` |
| What calls, imports and tests a symbol or file | `code_graph_symbol` |
| What a change to a symbol or file may break: its callers at every depth and the tests that cover them | `code_graph_impact` |
| The tests to run for the symbols a change touches, for the spec's checks | `code_graph_tests_for` |
| How far to trust the graph for this repo, when an answer looks thin | `code_graph_stats` |

Read a file only to settle what the graph cannot answer. For each miss or wrong answer:
Call MCP tool: `code_graph_feedback`
Parameters: lookup, query, detail (what was wrong)
Wait for: the miss recorded

When the task adds a module, a file or a folder, say in the intent which existing folder it belongs to and why, from `code_graph_map`'s layout: the worker follows the project's layout and does not invent one.

#### Step 5: Write the spec

| `task_start` field | What goes in it |
|---|---|
| `intent` | What to change and why, in full, as the general rule the change implements and where each of the rule's values lives: a setting, a named constant or a data file, never a value a test happens to use. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. The first line is one short sentence that stands alone: it is the task's title. Each error or edge case the intent names has a reason: a reproduced defect, a stated requirement, data loss, a security exposure, or a serious failure in ordinary use. An unsupported input that can be refused safely gets a clear refusal; a low-impact hypothetical goes under Out of scope. |
| `files` | The files and folders in scope, from Step 4's draft and your judgment. |
| `criteria` | 2 to 5 testable statements. Each ends with its source in brackets: an outcome or decision on the issue. Your own interpretation is not a source. A criterion with no source is an assumption: move it there or ask the Human. |
| `doc` | The design doc the task implements, from `doc` with action `list`, when the record holds one. The worker and the reviewer read it, and you judge design fit against it. |
| `checks` | Commands this task adds to the project's checks: the tests for the paths it touches, the tests Step 4's draft and `code_graph_symbol` name as covering each symbol or file it changes, wherever they live, and the type check or lint where the project has one. Prefer the project's own scripts. Example: a change to the settings parser runs the settings tests and the integration test that lists every setting, not only the parser's folder. |
| `review`, `review_reason` | The review you picked, `standard` or `deep`, and why in one line (`references/review-strategy.md`). |

Treat 8 files, 8 checks, 5 criteria and about 5,000 characters of intent as signals to split, not targets. Split where the parts deliver value, roll back or verify on their own, run usefully in parallel, or would not fit one worker run; each part's intent names the parts beside it. Fixes that share one root cause, module and rollback boundary go in one task whose criteria name each finding. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal.

#### Step 6: Dry-run the checks
Call MCP tool: `check_dry_run`
Parameters: feature (the branch the task is cut from; leave it out for the base branch), commands (the spec's checks, from Step 5)
Wait for: each command's exit code and the end of its output
The project's checks pass on the tip, and each new test check runs and fails only for the missing work; a type check or lint passes on the tip. A typo, a missing tool or a wrong path fails for a reason the worker cannot fix: correct the command and dry-run again.

#### Step 7: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind (`code` or `docs`), feature, intent, files, criteria, checks, doc, review, review_reason (from Step 5), replaces (an abandoned task this one takes over), and for rework cause and cause_ref (`references/rework-cause.md`)
Wait for: the task id, its worktree, and the open tasks that share a file with this one, as information: git settles an overlap at the fast-forward merge.
Leave `repo` out: the task works in its feature branch's repo; always name that branch in `feature`, since one left out may land on another. An open pull request on the branch changes nothing: the reviewed tip, pushed, updates it, so say the pull request grows and don't ask whether to stack.
A code task: its worktree links the main folder's dependency folders, so keep those installed and current, after onboarding and after a merge that changed them. Start the worker with the brief's `task_id=<id>` line at the head of its prompt. A docs task: write it yourself with the tmb-docs skill.

### Phase 2: While the task runs

#### Step 8: Probe the task
Call MCP tool: `task_brief`
Parameters: id (from Step 7)
Wait for: the task's state and its commit, if any.
Call MCP tool: `run_list`
Parameters: task_id (from Step 7)
Wait for: the task's runs and whether each is still running
A run still going: wait for the worker's report; a close it is still fixing is the worker's. No run going and the task still open: the tmb-recovery skill, unless it is a test task you hold open (`references/review-strategy.md`). Never read the worker's files by hand.

### Phase 3: After the task

#### Step 9: Verify the close
The worker closes its own task; you close docs tasks, and a deep review's held test task (`references/review-strategy.md`). `task_close` passes only when every check passes on the commit.
Read its answer: a file changed outside the spec → decide whether the task should have touched it. Then check the review you picked against what the close showed (`references/review-strategy.md`). The main folder changed since the start → report it to the Human like a merge conflict: each file, whether it was added, changed or deleted, and the command that puts it back. The Human settles it; never put a file back yourself, since the change may be the Human's own.

#### Step 10: Record what the code graph should learn
When the task taught you a flow or a rule across files, or added a folder in no area, follow the tmb-code-graph-knowledge skill.

#### Step 11: Bring the base branch in
When the topic is done, and earlier whenever the base moved, so the review judges a tip that holds it: merge the base branch into the feature branch and push it; once a pass or a waiver covered a commit of it (since it was made or reopened), push only once one covers the new tip. A conflict: the tmb-recovery skill.
The review takes only a tip that a task's close or a merge of the base made: any other commit put on the branch fails it.

#### Step 12: Review the branch
Call MCP tool: `feature_brief`
Parameters: feature
Wait for: the `feature=<name>` line and `review`, the strictest review picked for its tasks
Start the reviewer with that line at the head of its prompt; name the review there too when you changed the pick, with the reason. In a deep review, check the rules the change touches with the tmb-doc-review skill before you start it. A fail: the tmb-recovery skill. The reviewer judges the branch when the topic is done, never mid-way, and again at each new tip after a fail or a base merge. `feature_review` is refused while a task is open, so an early pull request with a task still open needs the Human's waiver.
On a pass, judge the design fit: each group in the brief names its task's design `doc`; read it and check the task's commits follow it. A task that names no doc is judged against its issue's decisions. Misfits are fixed one task per root cause, like a fail.
In a deep review, run the system review now, with the tmb-system-review skill.
Then run the product check in `references/acceptance.md`, check the pick once more, and give the Human the delivery report with the pull request.

#### Step 13: Get the pull request open, and merged when the project allows
One pull request per feature branch. Unless the Human or the contributing guide says otherwise, you group tasks and decide when it opens, into the base branch, once a pass or the Human's waiver holds the pushed tip. Its body says how to merge it (as the remote allows, else squash), names no record id and, unless every outcome is met, names an issue by plain reference, not closing keyword. Give the Human its link.
When it opens with nobody asked for a review (CODEOWNERS asks by itself), ask `account` (a list's first); GitHub refuses its author: if they opened it, tell the Human nobody is asked. Read back an assignee or request you wrote; tell the Human if the remote did not keep it.
tmb tells you each check's result at your next prompt or session start; do not poll pending ones. On a fail, start a fix task on the branch for the failing check.
The Human merges it. You merge it only when `settings_get` shows `pr_merger` as `planner`, once every check passed, at the commit a pass or waiver covers. After a merge, settle each issue: list its required outcomes if it has none, from its own goal, undone parts included; tick each met one, with evidence; move work left to a new issue (strike its outcome only on the Human's recorded removal), or note why it stays open. tmb closes it once every outcome is ticked or struck out.

### The product check and the delivery report
Read `references/acceptance.md` before you report a goal met or recommend delivery or merge.

## Examples

Example 1: a feature
User says: "add a CSV download to the orders report"
Actions:
1. Phase 1: `issue_get` → `code_graph_find` shows the project already depends on a CSV library → `issue_note` decision "build on the CSV library" → `code_graph_scope` drafts `src/reports/orders/` and its tests → `code_graph_impact` on the report's query shows two callers, both in scope → dry-run the checks → `task_start` → worker.
2. Phase 2: `task_brief` shows the task in progress with no commit yet: wait.
3. Phase 3: the close passes → the base merged in → reviewer → pull request.
Result: one pull request with the button and its tests, from this spec:

```text
intent: Add a "Download CSV" button to the orders report, so finance can open the rows in a spreadsheet. The file holds the rows the report shows, with its current filters, one column per visible column, in the same order.
  Assumptions: use the CSV library the project already depends on; the file name is orders-<YYYY-MM-DD>.csv.
  Out of scope: other reports, scheduled exports, Excel files.
files: src/reports/orders/, tests/reports/orders/
criteria:
  - The button downloads a CSV of exactly the filtered rows shown on the page [outcome on the issue: the file matches the page].
  - Columns and their order match the visible table [decision on the issue: same columns as the screen].
  - A value holding a comma or a quote opens as one cell in a spreadsheet [decision on the issue: reuse the CSV library].
checks:
  - npm test -- tests/reports/orders
  - npm run typecheck
```

Example 2: a defect that will not reproduce
User says: "login is broken on Safari"
Actions: the login test run on the feature branch's tip passes in every browser it covers → `issue_note` note with the run → no task.
Result: you ask the Human for the steps and the Safari version that fail.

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
Cause: more than one branch is open and `task_start` named none.
Solution: pass `feature`; a request that adds to an open branch's work goes on that branch.
