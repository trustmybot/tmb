# The review strategy

Read from the tmb-software-planning skill, Steps 1, 4, 9 and 12. You pick how a change is reviewed while you plan it, before `task_start`, and say why. The user's explicit ask wins. Standard and deep need no permission. A panel, one reviewer on each host set up, each answering the others, and then your ruling, needs the user's yes each time.

**A branch that changes only docs, prompts, skills or images gets the doc review alone**, whatever was picked: no code review, no system review, no tests and no doc review of your own before it. Open the review as usual ("Open the review"): the brief says `docsOnly`, and the reviewer does the doc review. One file of any other type, a data file such as `package.json` or a `.txt` file such as `requirements.txt` included, brings the picked review back at the next tip. For every other branch:

| | Standard review | Deep review |
|---|---|---|
| Reach ("Find the reach") | The change stays in its modules | What another module gets changes |
| For | A bug fix, an established pattern | A long-lived feature branch, any change to the code of the workflow or the core design whatever its size, or a risk below |
| tmb-code-review, by the reviewer | The diff and its direct callers | The whole branch, callers at any depth, how the tasks meet; start the reviewer at high effort where the host lets you |
| tmb-doc-review, by you | The automatic check of the changed lines | The rules the change touches, on every page that states one, before the reviewer starts |
| Tests tmb runs, as the project's `pr_tests` names them | Its `command`: the module tests | That, then `deep`: the affected tests; a panel then runs `panel` too: the full suite |
| tmb-system-review | None | Always: you start it without asking, an independent one included, on the tip once the code review passes, or earlier when a risk can change the plan |

The project's own commands decide what each part runs, and a part it does not set adds none. Under every strategy, write one end-to-end example per outcome of the issue at planning, and run it before the pull request. The worker's checks at each close are the same in both. A Full system review, across the whole system, runs only when the user asks.

## Three scopes, two stages
Each scope holds the one before it:

| Scope | Its tests |
|---|---|
| Module tests | Those of the modules the change touches |
| Affected tests | Those, and the tests in other modules that depend on what changed |
| Full suite | Every test, whatever changed |

1. **Before the merge, and it blocks.** The task's own tests at its close, then the scope of the review you picked.
2. **After the merge, and it blocks nothing.** The affected tests a standard review left out, on the remote. The project's own remote checks run them: tmb starts none, and tells you when one fails (`references/acceptance.md`, "Look at the base branch's checks"). A failure is a fix task or a revert, whichever is sooner, for the merge that changed what the failed test depends on. A project with no such run learns of a break in another module only at its next full suite: weigh that in the pick.

When a full suite runs without a panel, such as at a release, is the project's own rule. Never add one to the base branch's checks unasked.

## Find the reach
Do it while you scope the task (tmb-software-planning, Step 4), before you write the spec. For each symbol or file the task will change, `code_graph_impact` lists its callers and the tests that reach them; `code_graph_edges` shows which modules depend on which. For stored data, such as a table or a file's format, search the code for its name too: the graph may show no reader of it.

| What you find | Reach | Review | Tests in the task's checklist |
|---|---|---|---|
| No caller in another module | Local | Standard | The module's |
| Callers in another module, and what they get stays the same | Local | Standard | The module's; theirs run after the merge, where the project has such a run |
| Callers in another module, and what they get changes: a signature, a result, an error, stored data | Crosses modules | Deep | The module's, and the tests of those callers |

- **Stop at a hub.** Some code reaches nearly everything, such as a table that lists every command. Count the callers before it. Behind it the list says nothing about your change, unless the hub itself changes, which crosses modules.
- **Say it in the spec.** `review_reason` names the reach and the modules it crosses into.
- **A risk below raises the pick**, however small the reach.
- **The close corrects the plan.** Compare the real change with it: `code_graph_diff` with the feature branch. When another module gets something else that you did not plan for, change the pick, and give its tests to a task when they need a change.
- **Doubt.** A graph that cannot tell, as for a call made by name, counts as crossing when a break there would cost much.

## Pick
Give the pick and its reason to `task_start` as `review` and `review_reason`; the reviewer's brief shows them. A pull request gets the strictest review picked for any of its tasks, or the one you opened when that is stricter. Start from the reach, then look for a risk. Judge from evidence; no scores or thresholds.

These risks call for a deep review:
- **At planning:** a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **After a close:** a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is none, and neither is work blocked by an external dependency: record the blocker.
- **Before you recommend delivery:** an untested critical assumption, a conclusion resting only on component tests, a known limitation affecting the intended use, an open finding of an earlier review, the reviewer's note that the change calls for a deep review, or a later change that invalidates earlier evidence.

## Open the review
Every review, standard, deep or panel, opens with your `feature_brief` call with `review`: the strictest one picked for the branch's tasks, or the one you changed it to. Open it anew at each new tip.
- **tmb remembers it.** The standard or deep you last asked for stays the branch's at every later tip, also when its tests refused the opening: the brief's `review`, the start and the pass go by the stricter of it and the tasks' picks. Asking for standard again takes a raise back, never a task's pick.
- **The tests run once, before any verdict.** tmb runs that strategy's suites in order at the tip, and at its base only when that is not clean, which can take many minutes: wait. When the call gives up, make it again: it joins a run going on and repeats no clean one.
- **A new failure stops the review.** The refusal names the tests. When one looks flaky, open the review again, which runs the tip's tests anew; otherwise fix them in a task on the branch, then open it again.
- **Every brief shows the results** in `tests`, one per suite with the strategy that adds it. `noCleanResult` names the strategies whose tests did not run or failed, and `noTestsSet` those the project sets none for. A result with `buildsOn` ran only the tests that what changed since that earlier clean commit reaches: its count is small, or none, because tmb builds only on a run with no failure. `buildsOn.passed` counts that commit's run, and `buildsOn.start`, when there, the run from the base that the chain began with, which shows the size of the whole suite. Any other result with `noTest` came from a report that held no test, so it shows nothing: tell the user. Look yourself at a test in `failingSkippedOnBase`: the base skipped it, so nothing says whether the branch broke it. A reviewer does not run the tests again, and a pass reuses the results or runs the suites again if they are missing.
- **Reading runs nothing.** Without `review`, the call reads the brief without running tests. While the tests have no clean result, it says to open the review to get the checklist and review worktree. A Codex planner can use the ordinary brief’s `spawnName` to start a reviewer for reading in the meantime.

## Let the reviewer read first
A fault found by reading costs minutes; found after the tests, it costs their run again. So where the host lets you resume a subagent, start the reviewer before you open the review:
1. Head its prompt with a `feature=<name>` line, then name the work and say to read first and record no verdict. In Codex, read `feature_brief` for its `spawnName` and pass that as `task_name`. If the brief has `spawnNameHelp`, pass a concise ASCII display title as `spawn_alias` to `feature_brief` and use the returned `spawnName`. After a failed launch read the brief again for the retry name. In Claude Code, put the review title in the Agent call's `description`.
2. It names a fault that would block: check the finding as you do a verdict's, then fix it in a task on the branch. Open the review only then: one call runs the standard and the deep tests with no stop between.
3. The review is open and its tests are clean: resume the same reviewer with the same first line and say so. It records the verdict.

A brief with `startOn` starts a program you cannot resume: open the review first there. So does a panel. For a small change whose tests take a minute or two, open the review first too.

## Keep a review short
- **Open it when the branch's work is done.** Each new commit is another round.
- **After a pass, put on the branch only a fix for a failed check or a review comment, and work that builds on what the branch holds.** Each is another round. Work that can stand alone gets its own branch.
- **A later round judges the fix, not the branch again.** Do not ask for more in the reviewer's prompt unless you have a reason, and name it there.

## Check on a running reviewer
A reviewer that died says nothing, and the branch waits. When no report came in the usual time:
Call MCP tool: `run_list`
Parameters: state `stale`, run_role `reviewer`
Wait for: the reviewer's run. With no `stall`, it is within the usual time of the project's reviewers (p75 of their finished runs): wait. With one, go by its `judgment`: `slow` is alive, so wait; `quiet` or `unknown`: the tmb-recovery skill, "A run never ended".

## Change the pick
Change it as the work turns out. Note the new one and why on the issue with `issue_note`, and open the review again under it: at the same tip only the tests it adds run. The brief then shows a stricter one in `review.opened`, and the reviewer goes by the brief. A lower one takes back only a raise of yours: a task's stricter pick stays, whatever the reviewer's prompt says. Raised to deep after a verdict: ask the reviewer there to judge the whole branch again, since a later round reads only the new commits and what a carried checklist item names.

## Run a panel
For a change whose miss would cost far more than several reviews. Ask the user first, naming the branch, the hosts and the cost: one whole review per host, a shorter run per host to answer the others, and another review after any fix. When `pr_tests` has no `panel` part, tell the user before their yes which tests will run, or that none will, and that this setting names them. It takes at least two hosts set up, every task on the branch closed, and the base merged in unless the brief's `lacksBase.reviewHolds` is true. An earlier pass at the tip keeps covering it until your ruling: open or merge no pull request meanwhile. `task_start`'s `review` stays standard or deep; the doc and system reviews go as in a deep one, except on a `docsOnly` branch.

1. Call MCP tool: `issue_note`
   Parameters: issue_id, kind `decision`, body (the user's yes to this panel: the branch, the commit, the hosts)
   Wait for: the decision on the issue
   Call MCP tool: `feature_brief`
   Parameters: feature, review `panel`, approval (the user's yes, in one line)
   Wait for: `panel`, whose `starts` holds one start per host. The review's tests run first ("Open the review"): a refusal opens no panel.
2. Start every one at once: a start with `startOn` by running its command in the background, one with `startLine` as a reviewer subagent whose prompt starts with that line and names the work. Use the start's `spawnName` in Codex and the review title as the Agent `description` in Claude Code. Give none of them another's findings, or your own.
3. When each has ended, call `feature_brief` again with the feature alone. `waitsFor` says what is still missing, and `missing` names each host with no report and why. Start a missing report again, or go on without it once two reported: do either before you start an answer, since no report from a later run is taken after. A run whose host died stays open and holds the panel: once you know it is dead, run its start in `replacements`, which ends it.
4. With the reports in, `starts` holds one `answer` per host that has another's finding to answer, and a missing report's start until an answer begins. Start them as in step 2, then call `feature_brief` again when each has ended; `missingAnswers` names each host with none and why. `baseMoved` stops nothing: go on, and do what it says once you ruled, since a new tip ends the panel.
5. Rule once the brief's `checklist` is not empty. It has one item per host that owed an answer: read one handed in; one never started, start it, or mark the item done with why the host cannot answer, since no ruling is taken without. After you start an answer, or when a ruling is refused, call `feature_brief` again and mark its list anew: a late answer adds items at the end. Each blocking finding has an item, with who found it and what the others answered; `panel.notes` holds the rest. When `answer_cut` names a `from`, call `feature_brief` with it, then with each `next`, until you read every item and note.
   - Judge from the evidence, not the count of votes.
   - Run what is still open yourself, in the brief's `projectFolder`, and edit nothing there.
   - Settle what is clear: one shown to hold blocks, one shown not to hold is a note. "Holds" means that it holds against this branch: a true defect that was on the base already, or that a later commit fixed, does not hold, and the note says so. Show the first by running its scenario at the brief's `mergeBase`; a base defect that the branch widens or newly reaches holds. Mark either done, with a note that opens with "holds" or "does not hold", then what was run. A pass with one that holds is refused; a fail keeps each as blocking, with who found it and the answers.
   - One shown neither way is not done, so no pass: put it to the user, with who found it, what the others answered and what was run. Either they accept the risk with a waiver, or you fail the branch, with `blocking` naming the finding and that the user decided it.
   Call MCP tool: `feature_review`
   Parameters: feature, commit (the tip), verdict, blocking (each other finding that blocks, with the hosts that found it; not one marked as holding), notes, checklist (one mark per item)
   Wait for: the review's id. Your ruling is the branch's verdict.
6. Tell the user that the ruling is your own, not an independent verdict. List first each finding where you overruled a host, then every other one, dismissed ones too, with who found it, what the others answered and what was run. Name each missing report or answer with why; for a host that never started, its command's own output says why.

A new tip ends the panel: a fix is then judged by an ordinary review, or by a new panel with a new yes. Blocking findings no verdict settled go on that review's checklist. To drop a panel at the same tip, call `feature_brief` with review `standard` or `deep`.

## When the independent review cannot run
Say so in the delivery report: why it is needed, the doubt it leaves open, and whether your recommendation depends on it. Never call a self-assessment independent.
