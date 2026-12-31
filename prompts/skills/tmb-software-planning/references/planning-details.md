# Task planning details

Read for a consequential design choice, an incomplete graph, a check dry-run failure, or a launch that needs host-specific routing. Read the [task spec field guide](acceptance.md#the-task-spec) for detailed checklist and scope rules. Read the [review strategy](review-strategy.md#find-the-reach) when scoping substantial work or choosing a review beyond the routine case.

## Evaluate a consequential choice

For substantial choices, seek current alternatives by outcome and evidence against the proposal, and compare direct adoption, integration, building and doing nothing, including maintenance and ownership costs. Try a representative workflow when safe and authorized, or examine independent user reports. Record the decision and its reason with `issue_note` as a decision.


## Trace the affected contracts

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

Then settle the task's reach, which sets its test scope and review ([review strategy](review-strategy.md), "Find the reach").

Something you learned here that no concept says: record it now (tmb-code-graph-knowledge).

Check the proposed scope against the user’s outcome, design and decisions. Resolve architecture changes before assigning work. Keep the intended change and affected contracts in the intent. Put the relevant observed entry points and gaps in `scope_evidence` at task start. Read the source needed to settle what the graph cannot answer. For each miss or wrong answer:
Call MCP tool: `code_graph_feedback`
Parameters: lookup, query, detail (what was wrong)
Wait for: the miss recorded

For a new file or folder, say in the intent which existing folder it belongs to and why.

For `scope_evidence`, use the full commit read as `base` (`freshness.feature.commit` for a feature graph or `freshness.commit` for the base graph) and name the lookup in `source`. Include up to eight short file or symbol pointers in `anchors` and up to eight known `gaps`, such as relevant `unresolvedAnchors` or limits named in `freshness`. Omit the field when the observations have no known commit.

## Launch on a host or model

Use the launch fields from the full brief. When a brief or `team_role_list` has `startOn`, run its command in its folder in the background. When only a particular start needs another host or model, use `tmb role start` in its folder with `--host` and `--model` if named. Use the full model ID and report if another ran. Change persistent `role_hosts` only when the user asks. With a native subagent use the session's host instructions. After a failed launch, read the full brief before retrying. Process exit alone does not close a task.

## Docs tasks

Load tmb-docs and work in the docs task's worktree. Follow the same goal, spec and close gates. Close it yourself with evidence for each criterion. If the whole branch changes only docs, prompts, skills or images, use the [doc-only review path](review-strategy.md#the-review-strategy).

## Example spec

Example 1: a feature
User says: "add a CSV download to the orders report"
Actions:
1. Phase 1: `issue_get` → `code_graph_find` shows the project already depends on a CSV library → `issue_note` decision "build on the CSV library" → `code_graph_scope` drafts `src/reports/orders/` and its tests → dry-run the checks → `task_start` → worker.
2. Phase 2: `task_brief({id, status: true})` shows the task in progress with an active run: wait.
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
