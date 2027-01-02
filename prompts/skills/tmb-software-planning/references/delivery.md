# Verify, review and deliver the feature

Read after a task closes or on return to a branch awaiting review, a PR or merge.

## Verify the close

Trust the completed checklist and integrated range. Resolve new callers, evidence gaps or out-of-scope files reported by close. Verify design and product fit without rerunning Worker checks or repeating the review. For unfinished criteria, see [the task checklist](acceptance.md#the-tasks-checklist). If the main folder changed, tell the user which files, how, and the command to restore them. Leave restoration to the user. Bring new areas or concepts to tmb-code-graph-knowledge.

## Correct the docs

Do this in every strategy once the code tasks are in, before opening the review, and again after a fix that changed behavior.

Search the docs, prompts and skills at the feature tip for the names, values, states and rules the branch changed, with `code_graph_find` and a text search. Include pages workers reported. Correct what the branch made false in one [docs task](planning-details.md#docs-tasks) on the same branch. With nothing false, start none.

## Integrate and review

Bring in the base when it moves and before review, unless `lacksBase.reviewHolds` allows review without it. Push before the first review. Once a pass or waiver has covered the branch, wait for one on the new tip before pushing. Use tmb-recovery for conflicts or failed reviews.

Follow [review opening and launch](review-strategy.md#open-the-review). With explicit approval for multiple independent reviewers, [run the panel](review-strategy.md#run-a-panel). On a pass, judge the integrated change against the task design docs or issue decisions. Fix a misfit as a failed review. On a deep path, run the system review in tmb-review (references/system-review.md) after a pass unless the branch changes only docs. Run the [product check](acceptance.md#the-product-check) before recommending delivery.

## Open and merge the pull request

Before opening or merging, including on resume, refresh issue intent and run the [product check](acceptance.md#the-product-check). Reuse current evidence and resolve missing or stale evidence without rerunning successful Worker checks.

Before opening, including on resume, read the repo's effective `required` via `settings_get`. Check sidebar metadata and fill applicable labels, types, fields and milestones, assignees, projects and links. Resolve `lacks` from the remote or tmb. Ask before creating labels or milestones.

Open one PR per feature branch into the fetched base. The pushed tip must have the base or `lacksBase.reviewHolds`, and must satisfy the Planner's review gate. Set its [title](titles.md). Give the merge method the remote allows, defaulting to squash. For open outcomes, cite the issue without a closing keyword. For queued issues, sync and retrieve the remote number with `issue_get`. Link the PR and give the [delivery report](acceptance.md#the-delivery-report).

If CODEOWNERS requested nobody, request review from the first effective `account`. If that person opened the PR, report GitHub's author restriction. Read back an assignee or review request you set and report if it did not stick.

Use check results from the next prompt or startup. On failure, plan a fix on the feature branch. Merge only after green checks at the reviewed or waived commit, subject to the Planner's merge permission. With a merge queue, report queued until GitHub confirms merge. If dropped, read the timeline and fix the cause before requeueing. Follow [after a merge](acceptance.md#after-a-merge) when either the user or Planner merges.
