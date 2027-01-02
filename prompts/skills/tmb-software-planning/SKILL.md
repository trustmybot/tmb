---
name: tmb-software-planning
description: Plans repository changes through tasks, review and pull requests. Use for software implementation, fixes, repository changes and delivery acceptance. Do not load for everyday advice or nontechnical planning.
metadata:
  mcp-server: tmb
---

# Plan and start a repository task

## Step 1. Read the goal

Open each issue with `issue_get`. On resume, also read `feature_brief` and identify current evidence, blockers and the next action. Read `intent` for parent goals and the milestone, checking decision authors and scope. Before you change a decision, [trace what rests on it](references/planning-details.md#change-a-decision). Resolve material uncertainty with the user when the record and prior direction leave it open.

Before the first task, write one `## Required outcomes` checklist of observable results in the issue. For issue filing, missing fields, assignment or links, see [issue setup](references/issue-setup.md). For checklist exceptions, see the [issue checklist](references/acceptance.md#the-issues-checklist).

## Step 2. Evaluate the means

Separate the outcome and constraints from the proposed technology. Use `code_graph_find` and the dependency file to find a proven local implementation. For consequential choices, [evaluate the alternatives](references/planning-details.md#evaluate-a-consequential-choice).

## Step 3. Reproduce a reported defect

For a reported defect, follow [defect investigation](references/defects.md) before scoping a fix.

## Step 4. Scope the change and choose the review

Use `feature_list` before `feature_start`. Group related work on one feature branch and give independent fixes their own, subject to the user's or project's convention.

Use `code_graph_scope` with the objective, feature, anchors, and area or skip_areas. Check its draft files, reasons and tests against the design and affected contracts. Fill gaps with targeted lookups and source reads. Report wrong or missed results with `code_graph_feedback`. Settle architecture before dispatch. For uncertain reach, [trace affected contracts](references/planning-details.md#trace-the-affected-contracts).

Choose standard for routine local changes and deep for cross-module contract changes, workflow or core design changes, or material risk. Docs-only branches get doc review. The user's explicit review request governs within the role's gates. For substantial work, [check cross-module reach](references/review-strategy.md#find-the-reach) and [review risks](references/review-strategy.md#pick). Plan an end-to-end example per outcome for delivery.

## Step 5. Write the spec

Use a verb-led task title of 3–7 words. For exceptions, see the [title guide](references/titles.md).

- `intent` gives the general rule, why, affected contracts, where values live, assumptions and exclusions. Name material errors and edge cases and the home for new files.
- `files` names permitted paths. `criteria` lists 2–5 observable code criteria with issue outcomes or decisions in brackets, then “Scope: only … changed”. Add “Tests: <file>: <cases>” or “Tests: none” with why, then “Test scope: only … written, changed or run”. Name the failing-first test for a bug.
- `doc` identifies the design doc when applicable. `checks` adds targeted commands beyond project checks. Use project scripts. Include each test the criteria need that opens a local port, drives a browser or lists processes: a Worker's shell sandbox can refuse it, and the close runs it outside that shell. `review` and `review_reason` record the pick and why.

Trace every outcome to criteria or an explicit exclusion. For unusual test reach, scope or criteria, see the [task spec guide](references/acceptance.md#the-task-spec).

## Step 6. Dry-run the checks

Use `check_dry_run` on the feature tip before dispatch. Existing checks should pass. For a test the Worker will write, validate the available test command now. The Worker adds the test and proves it fails for the reported behavior before the fix. When only a test the Worker's shell can refuse shows the bug, reproduce it yourself first and give the command and its output in `intent`, as the Worker cannot show that failure. For a failed dry run, see [troubleshooting](references/planning-details.md#troubleshooting).

## Step 7. Start and dispatch the task

Read `intent` again. Use `task_start` with `issue_id`, `kind` and the spec on its feature. Use `code` for program changes. Leave `repo` out. Use `replaces` for an abandoned task. For rework, [record the cause](references/rework-cause.md). For docs or prompts without program changes, follow [docs tasks](references/planning-details.md#docs-tasks).

In `scope_evidence`, use the observed full commit as `base` (`freshness.feature.commit` or `freshness.commit`), the lookup as `source`, and relevant file or symbol pointers as `anchors`. Include known `gaps`. Use up to eight entries of each, one line per entry. Omit `scope_evidence` when the revision is unknown.

Inspect the top-level `sharedFiles` and `areaWarnings` for overlap. Check both dependency notices before launch.

- `notLinked` lists shared folders absent from the main folder. Resolve missing setup when those dependencies are needed.
- `notLinkedStale` means a lockfile differs. Tell the Worker which dependencies require an install inside the worktree.

Launch from the brief returned by `task_start`. Read the full `task_brief` when launch fields are missing or stale. Use `startOn` in its folder if supplied, else follow the host's Worker instructions. Begin with the brief's `task_id=<id>` line, then the title and work. Follow `spawnNameHelp` when present. For alternate routing or a failed launch, or to choose a model, see [host or model launch](references/planning-details.md#launch-on-a-host-or-model).

## While it runs

Use `task_brief({id, status: true})` and follow `next`. Use the full brief for launch or details, and `feature_brief` for branch readiness. An unended run records a start. Check in if progress is unclear. If still unclear, use `run_list` with `state: "stale"` and the task ID. Use tmb-recovery if the run appears stalled. Wait while progress is confirmed. The Worker handles a refused close on their task. You handle docs tasks.

## After a close

Read [delivery](references/delivery.md) for close evidence, review and the pull request. Before reporting an outcome, do the [product check](references/acceptance.md#the-product-check). Use tmb-recovery for blocked or failed workflow steps.
