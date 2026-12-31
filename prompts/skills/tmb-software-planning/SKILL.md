---
name: tmb-software-planning
description: Plans repository changes through tasks, review and pull requests. Use for software implementation, fixes, repository changes and delivery acceptance. Do not load for everyday advice or nontechnical planning.
metadata:
  mcp-server: tmb
---

# Plan and start a repository task

Settle the goal, scope and proof before dispatch. Read references only when their conditions apply.

## Step 1. Read the goal

On resume, use `feature_brief` and `issue_get` to report the goal, evidence, blockers and next action. Search the record before planning. Open each issue with `issue_get`. Read `intent` for parent goals and the milestone, and check decision authors and scope. An in-force decision governs the initial issue text. Only an explicit scoped replacement supersedes it. Ask the user about unresolved conflict, vague goals and possible scope changes. Record assumptions as yours and read `intent` again before dispatch and acceptance.

For issue filing, missing metadata, assignment or links, use [issue setup](references/issue-setup.md). Agree a missing goal with the user first. Unattended, record it as your reading. Before the first task, the issue needs one `## Required outcomes` checklist of observable results. For checklist questions or product acceptance, see the [acceptance guide](references/acceptance.md). Reuse evidence while its revision, inputs and environment still apply. An abandoned task leaves the outcome open unless another task covers it or the user removes it. Revisit a design when several tasks deliver little gain.

## Step 2. Evaluate the means

Separate the requested outcome and constraints from any proposed technology. Use `code_graph_find` and the dependency file. Reuse a proven local implementation for routine changes. For consequential choices, use [planning details](references/planning-details.md#evaluate-a-consequential-choice) and record the decision and reason with `issue_note`.

## Step 3. Reproduce a reported defect

For a reported defect, read [defect investigation](references/defects.md). Search prior fixes and reproduce the symptom at the target tip before a fix task. If it does not reproduce, record the result and ask for the missing step.

## Step 4. Scope the change and choose the review

Check `feature_list`; if needed, use `feature_start`. Every task has a feature branch. Keep related work together and independent fixes separate unless the user or contributing guide says otherwise.

Use `code_graph_scope` with objective, feature, anchors, and area or skip_areas. Read its draft files, reasons and tests. Check affected contracts, callers and tests against the goal, design and decisions. Resolve gaps with targeted lookups and source reads, and settle architecture changes before assignment. If the graph leaves reach uncertain, use [planning details](references/planning-details.md#trace-the-affected-contracts).

Pick standard for routine local changes, deep for cross-module contract changes, workflow or core design changes, or material risk. Give the reason. Docs-only branches get doc review. The user's review request wins. A panel needs their approval and your ruling. For substantial changes, uncertain reach or a raised pick, consult [review strategy](references/review-strategy.md). Plan a pre-PR end-to-end example for each outcome.

## Step 5. Write the spec

Use 3–7 words for a task or PR title and start it with a verb. Name the problem in an issue title. For title exceptions, see the [title guide](references/titles.md).

- `intent`: state the full rule, why it matters, affected contracts and where its values live. Name assumptions and explicit out-of-scope work. Name error and edge cases grounded in the outcome or a material risk. Explain where any new file belongs.
- `files`: list only permitted code and test paths from the scope and your judgment.
- `criteria`: 2–5 observable code criteria, each sourced to an issue outcome or decision in brackets, then "Scope: only … changed". Add "Tests: <file>: <cases>" or "Tests: none" with why, followed by "Test scope: only … written, changed or run". Name a failing-first test for a bug. Widen test scope only where a changed contract reaches those tests.
- `doc`: name the design doc when one applies.
- `checks`: prefer project scripts and targeted tests. Add commands the project's checks do not already cover. Leave wider tests to review.
- `review`, `review_reason`: record the pick and why.

Trace the goal to criteria or explicit exclusions. Split separately verifiable work when scope threatens a single worker run. For unusual scope, checklist or edge cases, see the [task spec guide](references/acceptance.md#the-task-spec).

## Step 6. Dry-run the checks

Use `check_dry_run` with feature and commands. Existing checks should pass at the tip, and a new test should run and fail for the missing behavior. Correct a missing tool, typo or wrong path before dispatch. If a dry run fails, see [troubleshooting](references/planning-details.md#troubleshooting).

## Step 7. Start and dispatch the task

Call `task_start` with issue_id, kind (`code` for code, `docs` for docs or prompts without behavior changes), feature, title, intent, files, criteria, checks, doc, review and review_reason. Leave repo out. Set `replaces` for an abandoned task. For rework, record `cause` and `cause_ref` per [rework cause](references/rework-cause.md). Read the worktree and overlaps. For [docs work](references/planning-details.md#docs-tasks), use tmb-docs and close it yourself. Code dependencies are linked from the main folder.

In `scope_evidence`, set `base` to the full commit observed (`freshness.feature.commit` for a feature graph, else `freshness.commit`), `source` to the lookup name (e.g. `code_graph_scope`, up to 80 characters), and `anchors` to the relevant file or symbol pointers. Add optional `gaps` for known limits such as relevant `unresolvedAnchors`. Use up to eight entries each in `anchors` and `gaps`, one line per entry (up to 160 characters). Omit the field when the revision is unknown.

Launch from the brief returned by `task_start`. Read full `task_brief` if launch fields are missing or stale. Use `startOn` when present, running its command in its folder. Otherwise follow the host's Worker instructions. Start the prompt with the brief's `task_id=<id>` line, then give the task title and work. Follow `spawnNameHelp` when present. For alternate routing or launch failures, see [host or model launch](references/planning-details.md#launch-on-a-host-or-model).

## While it runs

Use `task_brief({id, status: true})`. Follow `next`. Start a Worker on a new code task and handle docs tasks yourself. The Worker handles a refused close on its task. An unended run only records a start. Check in if progress is unclear. If progress remains unclear, use `run_list({task_id: id, state: "stale"})` and tmb-recovery. Wait while progress is confirmed. Use the full brief when launch fields or details are needed and `feature_brief` for branch readiness. Leave Worker files to the Worker.

## After a close

Use [verify, review and deliver](references/delivery.md) for close evidence, base integration, review and the pull request. Reuse applicable evidence and resolve callers or gaps the close surfaced. Check design fit and run the [product check](references/acceptance.md#the-product-check) before reporting an outcome, even after a user waiver. Use tmb-recovery for refusals, failed reviews, conflicts and stalled work. The user's merge and waiver boundaries remain in force.
