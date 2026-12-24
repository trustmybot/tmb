# The review strategy

Read from the tmb-planning skill, Steps 1, 5, 9 and 12. You pick how a change is reviewed while you plan it, before `task_start`, and say why. The Human's explicit ask wins. Standard and deep need no permission.

| | Standard review | Deep review |
|---|---|---|
| For | A bug fix, a docs change, an established pattern | A long-lived feature branch, any change to the workflow or the core design whatever its size, or a risk below |
| tmb-code-review, by the reviewer | The diff and its direct callers | The whole branch, callers at any depth, how the tasks meet; start the reviewer at high effort where the host lets you |
| tmb-doc-review, by you | The automatic check of the changed lines | The rules the change touches, on every page that states one, before the reviewer starts |
| Acceptance test | The worker's own tests | Where a test can state the behaviour from the spec: written by another worker who does not see the work (below) |
| tmb-system-review | None | Always: you start it without asking, an independent one included, on the tip once the code review passes, or earlier when a risk can change the plan |

The worker's checks at each close are the same in both. A Full system review, across the whole system, runs only when the Human asks.

## Pick
Give the pick and its reason to `task_start` as `review` and `review_reason`; the reviewer's brief shows them. A pull request gets the strictest review picked for any of its tasks. Judge from evidence; no scores or thresholds.

These risks call for a deep review:
- **At planning:** a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **After a close:** a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is none, and neither is work blocked by an external dependency: record the blocker.
- **Before you recommend delivery:** an untested critical assumption, a conclusion resting only on component tests, a known limitation affecting the intended use, an open finding of an earlier review, the reviewer's note that the change calls for a deep review, or a later change that invalidates earlier evidence.

## The acceptance test in a deep review
A worker who writes both the code and its tests can pass a wrong reading of the spec. In a deep review, for a task whose behaviour a test can state from the spec alone, have another worker write that test without seeing the work. A refactoring or a docs change gets none.

1. Start two code tasks from the same tip of the feature branch: the implementing task, and a test task whose `files` are the new test files only and whose `checks` run them. The test task's intent quotes the behaviour and the interface from the implementing spec, and says to write no implementation, to commit, and to report without closing. Start a different worker on each; neither worktree holds the other's change.
2. Once the implementing task has closed, close the test task yourself with `task_close` and a `reason`. The close rebases the test onto the work and runs the project's checks with the test's own command among them, so the test runs against code its author never saw.
3. A refused close means the test and the work disagree. Read both against the spec: wrong work gets a fix task, a wrong test goes back to its author, and a wrong spec is yours to correct before either is redone.

## Change the pick
Change it as the work turns out. Note the new one and why on the issue with `issue_note`, and name it in the reviewer's start prompt: it replaces the picks in the brief. Raised to deep after a verdict: ask the reviewer there to judge the whole branch again, since a later round reads only the new commits.

## When the independent review cannot run
Say so in the delivery report: why it is needed, the doubt it leaves open, and whether your recommendation depends on it. Never call a self-assessment independent.
