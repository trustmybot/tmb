# The review strategy

Read from the tmb-planning skill, Steps 1, 5, 9 and 12. You pick how a change is reviewed while you plan it, before `task_start`, and say why. The Human's explicit ask wins. Standard and deep need no permission.

| | Standard review | Deep review |
|---|---|---|
| For | A bug fix, a docs change, an established pattern | A long-lived feature branch, any change to the workflow or the core design whatever its size, or a risk below |
| tmb-code-review, by the reviewer | The diff and its direct callers | The whole branch, callers at any depth, how the tasks meet; start the reviewer at high effort where the host lets you |
| tmb-doc-review, by you | The automatic check of the changed lines | The rules the change touches: its focused check |
| tmb-system-review | None | Always: you start it without asking, an independent one included |

The worker's checks at each close are the same in both. A Full system review, across the whole system, runs only when the Human asks.

## Pick
Give the pick and its reason to `task_start` as `review` and `review_reason`; the reviewer's brief shows them. A pull request gets the strictest review picked for any of its tasks. Judge from evidence; no scores or thresholds. Workers and the reviewer never pick.

These risks call for a deep review:
- **At planning:** a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **After a close:** a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is none, and neither is work blocked by an external dependency: record the blocker.
- **Before you recommend delivery:** an untested critical assumption, a conclusion resting only on component tests, a known limitation affecting the intended use, an open finding of an earlier review, or a later change that invalidates earlier evidence.

Change the pick as the work turns out: name the new one and why in the reviewer's start prompt and the delivery report. It replaces the picks in the brief.

## The system review in a deep review
Run it on the branch's tip once the code review passes, before the pull request; earlier when a risk can change the plan. That skill decides how: a Focused one, a self-assessment, for a bounded question you can settle from the evidence at hand; an Independent one for a change to the workflow or the core design, a high-impact assumption, a failed benchmark, or a design you shaped yourself.
Reuse an earlier review while its evidence, scope and assumptions still apply; a new commit alone does not reopen it. Reassess only what a changed requirement, dependency, input, assumption or implementation touches, and say which conclusions still stand.
Never call a self-assessment independent. When no separate context is available for an independent review, say so in the delivery report, with the doubt it leaves open.
A finding that changes the plan is noted on the issue and taken to the Human when it changes scope; then return to the step you interrupted.

## Recorded results
Never run again a command that passed at the same commit, whether a close, a worker or the remote's checks ran it: check the commit and reuse the result. Repeat a check across layers only for a named gap: worker checks show that the implementation behaves; code review, that the diff breaks nothing; your product check, that the outcome is shown; a system review, that the design and its assumptions hold.
