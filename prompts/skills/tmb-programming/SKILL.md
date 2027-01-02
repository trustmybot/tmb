---
name: tmb-programming
description: Writes and unit-tests the code for one task, before, while and after coding, through to its close. Use when a worker starts a code task from its brief, or the spec says "implement", "fix the bug", "add tests", or a test fails and it is unclear whether the code or the test is wrong. Covers reuse found through the code graph, a failing test first for a bug, the unit tests the task's checklist names, checking callers, and fixing a refused close. Do NOT use for planning or scoping a task (use tmb-software-planning instead) or a docs-only change (use tmb-docs instead).
metadata:
  mcp-server: tmb
---

# Writing and testing the code

Code is read far more often than it is written, by people and agents who never saw the spec. You own the code and its unit tests: the reviewer judges the whole branch later, but nobody writes the tests for you. A refused close of your own task is yours to fix too.

## Instructions

Beside the task's own checklist, copy this list into your working notes and tick each item as you finish it.

```markdown
- [ ] Brief read, each criterion actionable (Step 1)
- [ ] Reuse looked for before new code (Step 2)
- [ ] A defect: a test that failed first for the brief's reason (Step 3)
- [ ] The change checked against each rule (Step 4)
- [ ] The tests the brief names are written (Step 5); the criteria have proof (Step 6) and the close checks pass (Step 8)
- [ ] Committed, and each caller of a changed symbol checked (Step 7)
- [ ] Code within the task's scope, tests within the test scope, or raised to the planner (Step 8)
```

### Phase 1: Before you code

#### Step 1: Read the brief
Call MCP tool: `task_brief`
Parameters: id (the `task_id=` line at the head of your prompt), compact: true
Wait for: the intent, the files in scope, the success criteria, the checks and the worktree. The criteria are your checklist, numbered from 1 in the brief's order: the code items first, then the tests to write, each part ending with its scope. Each gets a mark in Step 8. The planner set both scopes with the full context: keep to them, and never widen one yourself. Verify first that each is actionable: one that is unclear, or that nothing could show is done, you mark not done with why at Step 8 before you write any code, then report it.

#### Step 2: Find what already does part of the work
Read the affected implementation at the brief's entry points. If the brief has `spec.scopeEvidence`, check `scopeEvidenceStatus` and whether the anchors still apply to the code in the worktree. Reuse current anchors. For stale or missing evidence and for each relevant gap, read the affected source or make one targeted lookup. For a missing dependency or an open question:
Call MCP tool: `code_graph_find`
Parameters: query (what the change needs, in plain words), task_id (from Step 1)
Wait for: the symbols and files that already do it, and the tests that cover them
Read the code around the change and follow its naming, layout, error handling, test runner and libraries. For incomplete or stale results, inspect the relevant source and references. Report a wrong or missing relationship with `code_graph_feedback` (lookup, query and detail). Empty results are recorded automatically.
Before you write a helper whose equivalent you have yet to rule out:
Call MCP tool: `code_graph_duplicates`
Parameters: by `name` or `signature`, area (the part of the project you work in), task_id (from Step 1)
Wait for: the groups of symbols that share a name or a signature. One that already does the helper's work: call it, do not add a copy.

#### Step 3: Reproduce a defect first
For a bug fix, write the unit test that shows the bug, then Run `<the project's test command> <that test file>` in the brief's project folder, which is the worktree unless the project sits below its repo's top. It must fail for the reason the brief gives; a test that passes does not show the bug, so fix the test before the code. When your shell's sandbox refuses that test (Step 6), its refusal is not the bug's failure: look for a test your shell can run that fails for the same behaviour. With none, go on, and say in the criterion's note that the failure before the fix was not seen and why.

### Phase 2: While you code

#### Step 4: Write the change by these rules
Before each commit, check the change against each row; a row it breaks is a change to make now.

| Rule | Example |
|---|---|
| New code goes where the spec says; when it is silent, in the folder of the functionality it serves, reached through its entry file, with imports one way | A refund rule goes in `billing/`, imported through `billing/index`, never imported back by `billing/` from `orders/` |
| Solve the general case: never special-case a test's inputs, hard-code its expected output, or edit a test so it passes | A threshold compares against the configured value, not against 50 |
| Build only what the task needs: no extra files, layers or options the spec did not ask for | One function, not a strategy class with one strategy |
| A module has a small interface that hides a lot; a class only for state or several implementations | `parseOrder(text)` hides the format's quirks |
| A name says what a thing is; a comment says why, never what the next line does | `freeShippingThreshold`, not `t` with a comment |
| Check input where it enters the program, and surface an error that says what failed and what to do | "price must be a number, got 'abc'" at the API edge |

### Phase 3: After you code, before you close

#### Step 5: Write the unit tests
Write and change the tests the checklist names, and no others; a case it does not list may join a test file it does name; where it says "Tests: none", none. Only a checklist with no tests part at all, as an older brief's, leaves them to you: one unit test or more for each success criterion, in the module it changes. Keep what a test needs beside it: a shared test helper changes only when the test scope names it, as a change to it reaches the tests of all its users. When a criterion's test passes, tick the criterion and keep the test's name as its proof. Assert what a caller sees, never private details. Cover the edge cases the change creates: the empty input, the boundary value, the error path. Where a rule takes many inputs or orders, write a property-based test with the project's own library for it.
When an existing test fails, decide which side is wrong before you touch either: a test asserting behaviour the spec changed is stale, so update it in this task when it is in the test scope, else raise it at Step 8; a test asserting behaviour the spec kept means your code is wrong.

#### Step 6: Prove the criteria
Run `<the project's test command> <the named test files>` in the brief's project folder for proof still needed. Reuse passing results for unchanged inputs. Stay within the test scope. Leave the full set of required checks to `task_close`, which runs them on the commit regardless of test scope. Never claim a pending check passed.
A pass exits 0. Fix every failure before you close; one whose fix lies outside your scopes you raise at Step 8. A failure from the environment, not the code, such as a dependency that does not resolve, is not yours to work around: call `task_close` with `failed` `environment_broken` and a `detail` naming what failed, then report. Never weaken a test to get past it.
Your shell's sandbox may refuse what a test needs, such as a local port, a browser or the process list. When one of the brief's `checks` runs that test, commit and call `task_close` with the criterion marked done and the note "proved by the check `<command>` at the close; my shell refused it". An item marked not done would keep the check from running. tmb runs the checks outside your shell, and a failing one refuses the close and shows what to fix. When none does, use `failed` `environment_broken` with the exact test command in `detail`, so the planner can add it as a check.

#### Step 7: Commit and check the callers
In the worktree, use `git status --short` and `git diff -- <intended paths>` to verify the intended paths against the brief. Stage with `git add -- <intended paths>` (use patch staging for files with unrelated changes). Review `git diff --cached` and verify every staged path and hunk belongs to the task before committing. Use the project's commit convention as shown by `git log`.
Then, once:
Call MCP tool: `code_graph_diff`
Parameters: task_id (from Step 1)
Wait for: the symbols your commit added, removed and changed, each removed or changed one with its callers and tests
Each caller must still work. One that needs a change or a test outside your scopes is the planner's to decide: raise it at Step 8. For a symbol whose signature or behaviour changed, or to see its importers:
Call MCP tool: `code_graph_symbol`
Parameters: name (the symbol or file), task_id (from Step 1)
Wait for: its callers, importers and tests, and the count of its unresolved references
The graph links a reference only on proof, and the diff can leave out one it could not resolve without saying so: search the code for those.
When a changed contract can affect indirect callers, trace its impact. Read the callers that depend on the change. Stop along a path when the contract exposed to the next caller stays the same.
Call MCP tool: `code_graph_impact`
Parameters: name (the symbol or file), task_id (from Step 1)
Wait for: its callers at every depth, nearest first, and the tests that cover the symbol or any caller

#### Step 8: Close the task
Call MCP tool: `task_close`
Parameters: id (from Step 1), compact: true, checklist (one entry per criterion: item, its number; done, true or false; note, one line: the test or output that proves it, or why it could not be finished)
Wait for: the checks to pass and the task to land: fast-forward merged into the feature branch
A refusal is yours: read it (see Troubleshooting), fix, commit and close again. Before you tick a scope item, compare it with `git diff --name-only <the brief's base commit>`, whose paths start at the repo's top. When the work needs a file or a test outside a scope, do not touch it: commit what is within, mark that scope's item not done, and name in the note what is needed and why. An item marked not done keeps the task in progress with your marks: report it to the planner, who answers or changes the spec, instead of closing again. After a successful close, compare `callers` and `notes` with Step 7. When `fold.rebased` is true, a sibling may have introduced a caller since your check. Report newly unverified callers, omitted results and graph gaps to the planner with the affected contract. The worktree may already be gone. Leave changes to a follow-up task. Include what changed and explain any file outside the spec. Name each doc, prompt or skill page you saw that your change makes false and the spec does not list: the planner corrects it before the review.

## Examples

Example 1: a threshold rule
User says: "Orders over $50 ship free" (the spec); the criterion is "an order over $50 has no shipping cost".
Actions:
1. `task_brief`, then `code_graph_find` "shipping cost" finds the shipping rule and its test file; `code_graph_duplicates` shows no second threshold helper.
2. Change the threshold logic.
3. The unit tests the checklist names, beside the existing ones: $50.01 ships free, $50.00 and $49.99 do not.
4. Run the boundary tests, commit, `code_graph_diff` shows the invoice calls the changed rule, whose behaviour changed, so `code_graph_symbol` on it; the invoice's test, which the test scope names for that reason, still passes, `task_close`.
Result: a comparison against the configured threshold, three tests that pin the boundary, and a close whose checklist names them as the criterion's proof.

Example 2: a bug fix
User says: "Exporting an order with a comma in its note splits the row" (the spec).
Actions: a unit test exporting a note "a, b" fails with two cells → the export quotes the field through the CSV library the project already uses → the test passes → checks, commit, callers, close.
Result: the failing-first test is the proof of the fix; no new export framework.

## Troubleshooting

Error: `` `<command>` exited <code>, so task <id> stays in progress. `` followed by the end of its output
Cause: a test, the typecheck or the lint fails on the committed work.
Solution: the refusal gives each check's command, exit code and output tail; `task_history` with your task id shows every close attempt. Fix the code or the stale test (Step 5), commit, close again; a fix outside your scopes you raise instead (Step 8). When the same approach has failed three times, stop and report what you tried.

Error: `git could not rebase the task onto <branch> at <tip>: …`
Cause: the feature branch changed the same lines since your task started; the rebase is undone.
Solution: settle the named files in your worktree, keeping both changes' intent, commit, and close again.

Error: a test fails and the code looks right
Cause: the test may be stale, or the spec may be wrong.
Solution: when the spec changed that behaviour, update the test when it is in the test scope, else raise it (Step 8). When it did not, leave both and report which side you think is wrong, with the evidence.
