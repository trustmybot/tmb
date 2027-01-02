# Checklists and product acceptance

## The issue's checklist

Use one section titled `## Required outcomes`. Each `- [ ]` line says what someone can see or run to verify it, and needs a task criterion on the issue or a named follow-up task.

- Tick only with current evidence for all contributing criteria, citing its revision. Untick when it goes stale. Update an outcome that a recorded user decision replaces.
- Strike an outcome only on the user's recorded removal. An abandoned task leaves it owed. tmb keeps the issue open while any outcome is unticked.

## The task spec

Use the [main spec procedure](../SKILL.md#step-5-write-the-spec). Split work that can deliver, roll back or verify independently, or would exceed one Worker run. Keep findings with one root cause and rollback boundary together. Document how the parts fit.

## The task's checklist

Narrow the test scope from `code_graph_scope` and `code_graph_tests_for`. Include another module's tests when its contract changes, and shared helpers when several modules need the helper change. Project and task checks always run at close. Review uses its own tests.

The closer marks each criterion with evidence or a reason it is unfinished. An unclear criterion stays undone before work starts. For items left open at close, clarify a difficult item in the spec, correct or remove a wrong one, and widen the scope or assign separate work when needed. Reopen with the full corrected criteria and changed spec fields, explain the change in the note and dispatch again. Removed task criteria leave their issue outcomes owed.

## The product check

Run at the first stable slice and before claiming an outcome, even after a review waiver. Before ticking outcomes, refresh `issue_get`, and read `intent` and every Required outcome. Check parent decisions since dispatch even if the child issue is unchanged. Reuse evidence that applies to the current revision, inputs and environment. Run only the missing representative checks. Read the current remote issue body immediately before updating its ticks.

Name unmet outcomes early and plan a fix task. If an outcome fails despite passing unit tests, explain the gap and revisit [review depth](review-strategy.md#pick). An intermediate PR may deliver a valid slice with open outcomes. State which are open.

## The delivery report

At a PR or significant slice, give one conclusion with the user's goal, evidence, remaining limitations and a recommendation. Name the review and reason, any change in depth, and the result in `tests` or the absence of configured `pr_tests`. For doc-only changes, report doc review alone. After deep review give the system review's mode, status, revision and material findings. For routine fixes, keep the conclusion to about three sentences.

## After a merge

- Settle every issue the branch served, adding missing checklists, ticking verified outcomes and recording where any open work goes. Verify externally ticked outcomes before `issue_confirm_ticks`.
- Read base branch check results when reported or by the next PR. Claim a shared failure before starting a fix on a new branch or reverting the offending merge.
- Refresh code graph areas and concepts from the latest base. Fetch if there is a remote. Run `tmb index [<repo>] --commits <range>` for your merge, or `tmb index [<repo>] --new --area <area>` for others' commits in the areas your tasks changed. Include new files with concepts in your merge diff even if the index omits them. Use tmb-code-graph-knowledge, and run the list's `--done` command only after all entries are settled. An empty list counts automatically. Split a long range if needed. Report failures. The index holds up no other work.
