# The review strategy

Read from the tmb-planning skill, Steps 1, 5, 9 and 12. You pick how a change is reviewed while you plan it, before `task_start`, and say why. The Human's explicit ask wins. Standard and deep need no permission. A panel, one reviewer on each host set up and then a last one, needs the Human's yes each time.

| | Standard review | Deep review |
|---|---|---|
| For | A bug fix, a docs change, an established pattern | A long-lived feature branch, any change to the workflow or the core design whatever its size, or a risk below |
| tmb-code-review, by the reviewer | The diff and its direct callers | The whole branch, callers at any depth, how the tasks meet; start the reviewer at high effort where the host lets you |
| tmb-doc-review, by you | The automatic check of the changed lines | The rules the change touches, on every page that states one, before the reviewer starts |
| tmb-system-review | None | Always: you start it without asking, an independent one included, on the tip once the code review passes, or earlier when a risk can change the plan |

The worker's checks at each close are the same in both. A Full system review, across the whole system, runs only when the Human asks.

## Pick
Give the pick and its reason to `task_start` as `review` and `review_reason`; the reviewer's brief shows them. A pull request gets the strictest review picked for any of its tasks. Judge from evidence; no scores or thresholds.

These risks call for a deep review:
- **At planning:** a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **After a close:** a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is none, and neither is work blocked by an external dependency: record the blocker.
- **Before you recommend delivery:** an untested critical assumption, a conclusion resting only on component tests, a known limitation affecting the intended use, an open finding of an earlier review, the reviewer's note that the change calls for a deep review, or a later change that invalidates earlier evidence.

## Change the pick
Change it as the work turns out. Note the new one and why on the issue with `issue_note`, and name it in the reviewer's start prompt: it replaces the picks in the brief. Raised to deep after a verdict: ask the reviewer there to judge the whole branch again, since a later round reads only the new commits and what a carried checklist item names.

## Run a panel
For a change whose miss would cost far more than several reviews. Ask the Human first, naming the branch, the hosts and that each runs its own review. It takes at least two hosts set up. `task_start`'s `review` stays standard or deep; the doc and system reviews go as in a deep one.

1. Call MCP tool: `feature_brief`
   Parameters: feature, review `panel`, approval (the Human's yes, in one line)
   Wait for: `panel`, whose `starts` holds one start per host.
2. Start every one at once: a start with `startOn` by running its command in the background, one with `startLine` as a reviewer subagent with that line at the head of its prompt. Give none of them another's findings, or your own.
3. When each has ended, call `feature_brief` again with the feature alone. `waitsFor` says what is still missing, and `missing` names each host with no report and why. Start a missing one again, or go on without it once two reported.
4. `starts` then holds the last reviewer's. Start it: its verdict alone passes or fails the branch.
5. Tell the Human the verdict, which host found each blocking finding, and each missing host with why.

A new tip ends the panel: a fix is then judged by an ordinary review, or by a new panel with a new yes. To drop a panel at the same tip, call `feature_brief` with review `standard` or `deep`.

## When the independent review cannot run
Say so in the delivery report: why it is needed, the doubt it leaves open, and whether your recommendation depends on it. Never call a self-assessment independent.
