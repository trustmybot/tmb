---
name: tmb-planning
description: Plans a change from the user's request to its pull request - scope, spec, worker, review. Use before every new task, even a small one, whenever the user says "add", "build", "fix", "make it", "this is broken" or asks "is the worker done?", and at acceptance: "is it ready", "ready to merge?", "give me the delivery report", "will this design work", or a benchmark failing while the tests pass. Covers scoping from the code graph, a spec with provable criteria, checking on a running worker, the risk check that routes a system review, the review, the delivery report and the pull request. Do NOT use for a refused close, a failed review or a stalled run (use tmb-recovery instead), for writing a docs task once it is started (use tmb-docs instead), or for the review and pull request on GitHub Flow or trunk-based development, where each task gets its own (use tmb-truest instead).
metadata:
  mcp-server: tmb
---

# Planning a task, from request to pull request

The worker and the reviewer judge the work from the spec alone, not from this conversation, so a spec built on a guess sends them after the wrong thing. The phases run in order; each one ends where the next begins.

## Instructions

### Phase 1: Before the task

#### Step 1: Read the goal
At resume, before you act on an open feature branch the session start lists, tell the Human from the record what it is for, what is verified, what is blocked and the next action: `feature_brief` gives its review state and next step, `issue_get` the goal above each issue it serves. Never answer from memory of an earlier conversation.

When the goal has no issue yet, record it first:
Call MCP tool: `issue_form_list`
Parameters: none
Wait for: the project's issue forms and their fields
Call MCP tool: `issue_create`
Parameters: title (in the Human's words); form and fields (the form that fits, answered by field id), or body when the project has no form or none fits
Wait for: the new issue's id. A required field you cannot answer stays empty: the issue is marked for triage.

Call MCP tool: `issue_get`
Parameters: id (the issue the task serves)
Wait for: its text, its decisions and its `intent`. The goal above the issue comes from `intent`: each parent issue's body and every decision on it, nearest parent first, and the milestone's description. Read an earlier decision as still in force unless a later one says it replaces it: an unrelated newer decision leaves an older constraint standing; an assumption a planner recorded never counts as the Human's intent. A decision stays in force until a later one says it replaces it, within the scope it names; a later decision that conflicts with an earlier one without saying so is a question for the Human, never settled by date. A decision in force beats the issue's first text.
When the goal is vague, untestable or past what the Human asked, pin it down with the Human before you go on.
Record how issues relate as links, not prose: tmb's intent and integration order read only links. An issue that serves a larger goal gets `issue_update` with link kind `parent`; one that cannot land before another gets `blocked_by`, with its stage (implementation, validation or integration) when known. Read `intent` again before you dispatch a task and before you accept the work.
For a new issue with required outcomes, keep them in one section of its body, the form tmb's automatic closure reads (below). Before committing substantial implementation, run the risk check below (its planning checkpoint).
Keep the record's provenance: a quote is the Human's; your interpretation, assumption or recommendation is yours. A recommendation may become a reversible default within the work you were given, never a change of scope, an acceptance threshold, a budget or anything left to the Human. A default applied when no one can answer is a note marked as your assumption, with origin, scope and reason, never a decision. A clear replacement by the Human needs no second confirmation: record which decision it replaces. A decision that conflicts with an original Human requirement needs the Human's authority to replace it. Decisions on different scopes both stand.
Reuse the evidence workers and check runs recorded while its revision, inputs and environment still apply; repeat only a check that is missing, stale, contradictory or challenged. Revisit the design when a run of tasks brings no improvement. An abandoned task leaves its outcome open unless another task covers it or the Human removes it.

The required outcomes, one section per issue:

```markdown
## Required outcomes

- [ ] An observable outcome, in the Human's terms
```

- **Met.** Tick an item only with its evidence and the revision it applies to, on the item or in a note it cites.
- **Removed.** Strike it (`~~...~~`) only on the Human's recorded removal, citing that decision.
- **Changed.** When its evidence goes stale or a replacement changes it, untick or replace the line and note why.
- **Recorded, not verified.** A ticked box is a record; the product check still looks at the evidence. tmb keeps the issue open while any item in any such section is unticked, and flags a second section: keep one.
- **Older issues** without the section keep the old closure, which knows no outcomes: note any outcome still unmet before the last task lands, and add no section unasked.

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

#### Step 3: A defect: reproduce it first
Reproduce it on the tip the fix lands on, the open feature branch or else the base branch, before `task_start`.
Call MCP tool: `issue_note`
Parameters: issue_id, kind `note`, body (the command and its output, or that it no longer happens and at which commit)
A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.

#### Step 4: Scope from the code graph
Load tmb's graph tools first if they are not loaded yet.
Call MCP tool: `code_graph_scope`
Parameters: objective, anchors (the symbols or files it is about), area or skip_areas such as `["tests"]`
Wait for: a draft of the files in scope, why each is there, and the tests that cover them. It reads the open feature branch.

Fill each gap the draft leaves with one lookup, passing `feature` to read the open feature branch and `task_id` to read an open task's commit:

| To learn | Call MCP tool |
|---|---|
| The project's layout | `code_graph_map` |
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
| `criteria` | 2 to 5 testable statements. Each ends with its source in brackets: the Human's words quoted, or the decision on the issue. Your own interpretation is not a source. A criterion with no source is an assumption: move it there or ask the Human. |
| `doc` | The design doc the task implements, from `doc` with action `list`, when the record holds one. The worker and the reviewer read it, and you judge design fit against it. |
| `checks` | Commands this task adds to the project's checks: the tests for the paths it touches, and the type check or lint where the project has one. Prefer the project's own scripts. |

Treat 8 files, 8 checks, 5 criteria and about 5,000 characters of intent as signals to split, not targets. Split where the parts deliver value, roll back or verify on their own, run usefully in parallel, or would not fit one worker run; each part's intent names the parts beside it. Fixes that share one root cause, module and rollback boundary go in one task whose criteria name each finding. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal.

#### Step 6: Dry-run the checks
Call MCP tool: `check_dry_run`
Parameters: feature (the branch the task is cut from; leave it out for the base branch), commands (the spec's checks, from Step 5)
Wait for: each command's exit code and the end of its output
The project's checks pass on the tip, and each new test check runs and fails only for the missing work; a type check or lint passes on the tip. A typo, a missing tool or a wrong path fails for a reason the worker cannot fix: correct the command and dry-run again.

#### Step 7: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind (`code` or `docs`), feature, intent, files, criteria, checks, doc (from Step 5), replaces (an abandoned task this one takes over)
Wait for: the task id, its worktree, and the open tasks that share a file with this one, as information: git settles an overlap at the fast-forward merge.
Leave `repo` out: the task works in its feature branch's repo; with several branches open, name it. An open pull request on the branch changes nothing: `feature_pr` updates it, so say the pull request grows and don't ask whether to stack.
A code task: its worktree links the main folder's dependency folders, so keep those installed and current, after onboarding and after a merge that changed them. Start the worker with the brief's `task_id=<id>` line at the head of its prompt. A docs task: write it yourself with the tmb-docs skill. Steps 11 to 13 are for the Feature branch strategy; on GitHub Flow or trunk-based development, follow the tmb-truest skill from here.

### Phase 2: While the task runs

#### Step 8: Probe the task
Call MCP tool: `task_brief`
Parameters: id (from Step 7)
Wait for: the task's state and its commit, if any.
Call MCP tool: `run_list`
Parameters: task_id (from Step 7)
Wait for: the task's runs and whether each is still running
A run still going: wait for the worker's report; a close it is still fixing is the worker's. No run going and the task still open: the tmb-recovery skill. Never read the worker's files by hand.

### Phase 3: After the task

#### Step 9: Verify the close
The worker closes its own task; you close docs tasks. `task_close` passes only when every check passes on the commit.
Read its answer: a file changed outside the spec → decide whether the task should have touched it. Then run the risk check below on the evidence the close produced (its close checkpoint). The main folder changed since the start → report it to the Human like a merge conflict: each file, whether it was added, changed or deleted, and the command that puts it back. The Human settles it; never put a file back yourself, since the change may be the Human's own.

#### Step 10: Record what the code graph should learn
When the task taught you a flow or a rule across files, or added a folder in no area, follow the tmb-code-graph-knowledge skill.

#### Step 11: Bring the base branch in
When the topic is done, and earlier whenever the base moved, so the review judges a tip that holds it:
Call MCP tool: `feature_update`
Parameters: feature
Wait for: the base branch brought in; a conflict changes nothing and names the files (tmb-recovery)

#### Step 12: Review the branch
Call MCP tool: `feature_brief`
Parameters: feature
Wait for: the `feature=<name>` line
Start the reviewer with that line at the head of its prompt. A fail: the tmb-recovery skill. The reviewer judges the branch when the topic is done, never mid-way, and again at each new tip after a fail or a base merge. `feature_review` is refused while a task is open, so an early pull request with a task still open needs the Human's waiver.
On a pass, judge the design fit: each group in the brief names its task's design `doc`; read it and check the task's commits follow it. A task that names no doc is judged against its issue's decisions. Misfits are fixed one task per root cause, like a fail.
Then run the product check and the risk check below (its acceptance checkpoint), and give the Human the delivery report with the pull request.

#### Step 13: Open the pull request
One pull request per topic: when the topic is done and a pass, or a waiver the Human recorded, holds the tip; earlier only when another branch needs this one's code, named in `needed_by`:
Call MCP tool: `feature_pr`
Parameters: feature, title, body, needed_by (when opened early)
Wait for: the pull request's link, which you give the Human

### The product check
Every delivery path runs it before the planner reports a goal met: this skill's Step 12, tmb-truest Step 5, and after a review the Human waived; a waiver covers the review, never an outcome.
- **When.** Once at the first stable slice that shows an outcome, so a wrong assumption surfaces early, and again before reporting completion.
- **What.** Each outcome the issue requires has current evidence that it is met, or the Human has removed it. Reuse the evidence workers and check runs recorded while it still applies to the commit; run only the product check it lacks, such as a representative run or a benchmark.
- **An intermediate pull request** delivers a slice. Say which outcomes it leaves open: it claims no goal met, and open outcomes do not hold it back.
- **On a failure.** An unmet outcome goes to the Human before you report completion, as what is unmet and why; its fix is a new task, like a review fail. An outcome failing while every unit test passes is a risk-check trigger: explain the gap before you expand the work.

### The risk check
Yours, at three checkpoints; it decides whether tmb-system-review runs, and that skill decides how. Assessing is mandatory there; a review is not. Judge from evidence; no scores or thresholds. Workers and the reviewer never run it.
- **Planning**, before committing substantial implementation: a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a consequential dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **A close or a meaningful checkpoint**, on what it showed: a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is no trigger. Work blocked by an external dependency: record the blocker; the missing dependency alone is no design concern.
- **Feature acceptance**, before you recommend delivery or merge: whether the original outcome is met, critical assumptions tested, conclusions resting only on component tests, representative end-to-end evidence present, known limitations affecting the intended use, earlier review findings still open, or later changes invalidating earlier evidence.

| What the check finds | What you do |
|---|---|
| Nothing above, or applicable review evidence already covers it: a routine fix, an established pattern, a minor docs change, no effect on the design | Skip, and give the reason in one line of the delivery report |
| A bounded design question you can settle from the evidence at hand | A Focused review with tmb-system-review, labelled a self-assessment |
| A high-impact assumption, a benchmark failure pointing at the design, an expensive direction of uncertain feasibility, repeated investment with no gain, your own part in the design risking confirmation bias, or a consequential delivery with open architecture-level doubt | An Independent review: start it when the Human authorized it or a project setting allows it; otherwise recommend it |
| The Human asks for a full audit | A Full review, its surfaces and cost agreed first |

Recommending one you may not start: name it an independent review, and say why, the uncertainty it would resolve, its scope and expected cost when known, and whether your delivery recommendation depends on it. Never skip a material risk for want of authorization, and never call a self-assessment independent; a design you shaped in this conversation and judged here is a self-assessment.
Reuse an earlier review while its evidence, scope, assumptions and conclusions still apply; a new commit alone does not reopen it. Reassess only the affected part when the Human changes a governing requirement, a material dependency or a benchmark's inputs change, a critical assumption fails, a new result contradicts a conclusion, or the reviewed implementation changes materially, and say which conclusions still stand. Each layer answers its own question: worker checks, that the implementation behaves; code review, that the diff breaks nothing; your product check, that the outcome is shown; a system review, that the design and its assumptions hold. Repeat a check across layers only for a named evidence gap.
A finding that changes the plan is noted on the issue and taken to the Human when it changes scope; then return to the step you interrupted.

### The delivery report
At a significant delivery, such as a feature branch's pull request or a slice that meets or changes an outcome, give the Human one integrated conclusion in their explanation style. A routine fix gets at most three sentences: the outcome and its evidence; "System review: skipped" and why; the recommendation. Follow-up ideas belong in a note, not this report. Tasks done, tests passed and branches pushed are a progress report, not this.
- **Product acceptance.** The Human's original objective; the outcomes shown, with their evidence; the outcomes unmet, untested, blocked or removed by the Human; material limitations and risks.
- **System review.** One status: independent review completed; focused self-assessment completed; existing review reused; independent review recommended, awaiting authorization; review pending; or review skipped, with the reason. When one ran: its material findings, assumptions and limits, and the revision it judged.
- **Recommendation.** One, explicit: ready for final acceptance, ready for intermediate delivery, further validation required, architecture reassessment recommended, blocked by an external dependency, or stop or redirect.

An intermediate delivery names the outcomes it leaves open: it claims no goal met, and open outcomes do not hold back a valid slice. Specs, docs, issue notes and prompts to agents keep precise terms whatever the Human's style.

## Examples

Example 1: a feature
User says: "add a CSV download to the orders report"
Actions:
1. Phase 1: `issue_get` → `code_graph_find` shows the project already depends on a CSV library → `issue_note` decision "build on the CSV library" → `code_graph_scope` drafts `src/reports/orders/` and its tests → `code_graph_impact` on the report's query shows two callers, both in scope → dry-run the checks → `task_start` → worker.
2. Phase 2: `task_brief` shows the task in progress with no commit yet: wait.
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
Actions: the login test run on the feature branch's tip passes in every browser it covers → `issue_note` note with the run → no task.
Result: you ask the Human for the steps and the Safari version that fail.

Example 3: checking on a worker
User says: "is the export task done yet?"
Actions: `task_brief` shows the task in progress with no commit; `run_list` shows its worker's run still going.
Result: you tell the Human it is in progress; no action yet.

## Troubleshooting

Error: a `check_dry_run` command exits 127 (command not found)
Cause: the tool is not installed in the main folder, or the script name is wrong.
Solution: use the project's own script, or install the dependency in the main folder.

Error: a new test check passes already in `check_dry_run`
Cause: it does not test the new work. A type check or lint is meant to pass.
Solution: point it at the test the worker will write, or add a criterion it proves.

Error: `no feature branch is open, and every task is cut from one; …`
Cause: `task_start` under a branching strategy with feature branches, and no open feature branch.
Solution: `feature_start` with a name for the work, then start the task.

Error: `<n> feature branches are open (<names>); name the one this task belongs to with feature`
Cause: more than one branch is open and `task_start` named none.
Solution: pass `feature`; a request that adds to an open branch's work goes on that branch.

Error: `feature_pr` is refused: `<n> task(s) on <feature> are not done yet`
Cause: the topic is not done; a pull request opens when it is.
Solution: wait for the tasks, or, when another branch needs this one's code now, pass `needed_by` with that branch's name. The tip still needs a pass or the Human's waiver; with a task open, only the waiver can hold it.

Error: `feature_start` is refused: `this session already has the open feature branch <name> in <repo>`
Cause: one planner session carries one topic at a time in each repo.
Solution: add the work to that branch as its next task, or finish it first; separate work in parallel goes to another session.

Error: `no branching strategy is set; …`
Cause: onboarding is not done.
Solution: the tmb-onboarding skill.

Error: `task_close` or the review fails
Cause: a check, a conflict or a blocking finding.
Solution: the tmb-recovery skill.
