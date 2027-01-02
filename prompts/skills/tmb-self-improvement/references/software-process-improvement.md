# Improve software delivery

Use historical evidence to find where defects first become visible and where prevention would cost least. Use tmb-review for a current branch verdict.

## Reconstruct the first attempt

Start with local history, recorded outcomes and logs for the earlier period. Apply the same method to the reserved period only after fixing the proposal. State dates, time zone, repository, eligible cohort, exclusions and observation time. Keep retries and fixes separate from first attempts.

| Stage | Unit and first-pass outcome | Evidence |
|---|---|---|
| Task close | Task passes its first close | `task_history` by task id for attempts, commands and duration |
| Review | Branch passes its first verdict | `feature_list` and `feature_brief` by feature for branches and rounds, `failed_review_list` for blockers |
| Pull request CI | First submitted revision passes all required jobs on the first run | Check runs and job logs for that revision |
| Merge queue | First queue entry passes required integration checks | Queue events and checks on the integration commit |
| Post-merge | Merge passes its first base branch checks | Base branch runs and linked merges. Also count regressions over a fixed follow-up window |

Use dated records to establish eligibility. `feature_list` has no period filter and may truncate. For large sets, set a limit before fetching individual histories or briefs. Sample by date across the period without looking at outcomes. Include every observed first outcome in the sample rate. Exclude extra failures selected to investigate causes from both the numerator and denominator. Label sample results and report the selection method, cap and coverage. Never query the raw database.

Use `failed_review_list` and `failed_check_list` with since and until, paging by offset within the limit and recording totals. Check the latter's ranOn and commit. Use escaped_review true to investigate failures after a passing review. Missing failure details are unknown. State which remote records are unavailable.

For each stage show passes / known first outcomes, percentage, failures, unknowns and time to result. Reconcile these counts to eligible units. Separate skipped, pending and canceled work. Explain differences between stages by linking tasks, branches, pull requests and merges, including shared queue batches. Failure lists alone supply no success denominator. Report counts only when totals are missing.

For regressions, search `issue_search` by merge, pull request and symptoms. Read candidate bugs with `issue_get` by id. Attribute only with an explicit causal link or evidence such as a bisect. Report uncertain links and incomplete follow-up as unknown.

Compare next-stage first outcomes for reworked branches versus those that passed immediately. Check the diff from the last tested revision to the failing one before calling a failure an escape. Separate faults introduced later and flag missing revision evidence.

Verify which checks were enabled at the time against historical settings, workflow triggers, required jobs and actual commands. Compare current `settings_get` checks and pr_tests with what ran. Distinguish absent checks from skipped jobs and checks that passed despite the fault.

## Explain repeated failures

Read the finding, fix and subsequent outcome together. Exclude overturned findings. Count each root cause once per branch across findings and rounds. Separate defects introduced by fixes and common failures of a shared base. Show unclassified branches and explain overlapping cause counts.

Compare failure rates within similar change sizes and kinds of work before attributing a difference to a process. Check files and lines changed, scope, risk and changes in the mix over time. Sparse or unmatched groups leave causality uncertain. Compare escapes alongside review failures in case detection weakened.

## Rank prevention

Identify the earliest stage with enough information to detect each cause. For test gaps use the [test guide](test-process-improvement.md).

Rank project fixes separately from shared TMB changes by preventable repeats and time saved after cost. Prefer local configuration for local gaps. Identify evidence of a common mechanism before proposing shared behavior through tmb-feedback. Route approved software work through tmb-software-planning and skill changes through tmb-prompt-engineering.

When authorized, verify a proposed check fails on the failing revision and passes on its fix. Count false positives on good revisions too. Report predicted catches separately. For judgment changes compare independent assessments with and without the change and report variation.
