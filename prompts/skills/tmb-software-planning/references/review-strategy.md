# The review strategy

A branch that changes only docs, prompts, skills or images gets independent doc review alone, without review tests, a Planner doc check or system review. Open it as usual and follow `docsOnly`.

| Strategy | Independent reviewer | Planner | Configured review tests |
|---|---|---|---|
| Standard | Diff and direct callers | Use the automatic changed-line doc check | Module tests (`pr_tests.command`) |
| Deep | Whole branch and transitive callers, high effort where available | Use tmb-review (references/doc-review.md) for touched rules before launch. Run the system review in tmb-review (references/system-review.md) after a pass, or earlier if it could change the plan. | Standard plus affected tests (`pr_tests.deep`) |
| Panel | Independent per host, with an answer round | Deep procedure and a ruling. User approval required. | Deep plus full suite (`pr_tests.panel`) |

Review tests block before merge. After merge, project checks may cover dependent modules left out by standard review. A failure calls for a fix or revert. Follow project policy for full suites outside panels. A full system review requires the user's request.

## Find the reach

Use [contract tracing](planning-details.md#trace-the-affected-contracts). A changed signature, result, error or stored format that another module sees makes the change cross-module. Stop tracing at an unchanged contract, such as a hub's command registry. Use the task's test scope for modules whose expectations change.

## Pick

Deep also fits a new subsystem, uncertain feasibility, costly or irreversible decisions, an unverified critical assumption, invalidated evidence, an unresolved review finding or repeated work without gain. Where practical, start with the cheapest experiment that could disprove the assumption. A local defect or external blocker alone does not raise the pick.

Check the actual reach at close and before delivery. For a changed pick, record the reason with `issue_note`, then reopen review. The effective pick is at least the strictest task pick and retains a Planner raise until changed. Raising to deep after a verdict calls for another whole-branch review.

## Open the review

For costly tests and a resumable local Reviewer, consider [a reading pass](#let-the-reviewer-read-first) before opening.

First [correct the docs](delivery.md#correct-the-docs). On a finished tip made by a close or a base merge, use `feature_brief` with `review`. If work is still open, intermediate delivery requires the user's waiver. Open again on a new tip. A later round judges the fix and carried findings. Keep independent work on its own branch.

Wait for the configured test suites. If the call times out, read the brief without `review`: `tests.refused` names the failures. With none and no accepted result, call again to join the run. Retry a suspected flake or fix a new failure in a task. In `tests`, `buildsOn` describes a run reusing an earlier clean result and `noTestsSet` indicates suites absent from config. Check `noCleanResult` for missing or failed suites and `failingSkippedOnBase` for tests skipped at the base and report unusable results such as `noTest`. The reviewer does not repeat these suites.

After opening, launch or resume the reviewer using the brief's `reviewLine` and `startOn`, or the host's Reviewer instructions. Follow `spawnNameHelp` when present. For alternate routing or to choose a model, see [host or model launch](planning-details.md#launch-on-a-host-or-model). For a quiet reviewer, use `run_list` with reviewer and stale filters. Wait for an active one and use tmb-recovery for a stalled one.

## Let the reviewer read first

When native reviewer sessions can resume and tests are costly, read `feature_brief` without `review`. The unopened brief may lack `reviewLine`, `startOn`, the review worktree and its checklist. For a locally available Reviewer, form the first prompt line as `feature=<name>` from the known feature name. Ask only for findings and fix blockers before opening. After the review opens, resume that reviewer to record a verdict. For another host, a panel or quick tests, open first.

## Run a panel

Get the user's approval for this branch, tip, hosts, cost and configured test scope. At least two hosts, closed tasks and a current base (or `lacksBase.reviewHolds`) are required. Record the approval on the issue and open with `feature_brief` using `review: "panel"` and `approval`. Hold PR opening and merging until your ruling, even with an earlier pass.

1. Start all `panel.starts` using `startOn` or the native `startLine`. Keep reviewers independent. Read the brief again when they report. Before the answer round, retry `missing` reports or proceed with at least two. Use `replacements` for dead runs.
2. Launch the answer starts and read `missingAnswers`. Read the current ruling checklist and `panel.notes`, following `answer_cut` and `next` to the end. Handle an unanswered item by launching it or recording why the host cannot answer. Reread after a launch or a refused ruling to catch late answers. A `baseMoved` notice waits for the ruling.
3. Judge findings on evidence in the brief's worktree without editing. Compare a suspected base defect at `mergeBase`. A defect introduced, widened or newly reached by the branch holds. Mark each settled item with a note starting “holds” or “does not hold” and the evidence. A holding finding blocks a pass. So does an unresolved one: present it to the user for a waiver or record the fail with its evidence.
4. Record the verdict via `feature_review` at the tip with the checklist, blocking findings and notes. Report it as the Planner's ruling. Name any overruled findings first, then all findings and answers, evidence and missing reports.

A new tip ends the panel. Use ordinary review or obtain a new panel approval. To drop a panel at the same tip, open standard or deep review. Carry unsettled blockers forward. If no independent review is available, report what stays uncertain and label a self-assessment.
