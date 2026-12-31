# The checklists, the product check and the delivery report

Use the checklist guidance in Steps 1 and 5 of tmb-software-planning. For close, review and delivery, see [delivery](delivery.md). You write two checklists. The issue's is yours: it says when the goal is met, and you tick it. A task's is its worker's: it breaks down part of the issue's, and the worker ticks it at the close. One issue often has several tasks, so the issue's list is the wider one, and it depends on theirs: every item of it needs a task item that serves it.

## The issue's checklist
Write it when you create the issue, one section per issue, in the form tmb's automatic closure reads. When the issue form has no place for it, add the section to the body right after.

```markdown
## Required outcomes

- [ ] An observable outcome, in the user's terms
```

Each item says what someone can see or run to tell it is met, never the work to do: "The CSV holds the rows the page shows", not "Add the export".

- **Met.** Tick an item only once every task item that serves it is ticked, with its evidence and the revision it applies to, on the item or in a note it cites.
- **Removed.** Strike it (`~~...~~`) only on the user's recorded removal, citing that decision.
- **Changed.** When its evidence goes stale or a replacement changes it, untick or replace the line and note why.
- **Recorded, not verified.** A ticked box is a record; the product check still looks at the evidence. tmb keeps the issue open while any item in any such section is unticked, and flags a second section: keep one.

## The task spec

| `task_start` field | What goes in it |
|---|---|
| `title` | The task's title, by the [title guide](titles.md). |
| `intent` | What to change and why, in full, as the general rule the change implements and where each of the rule's values lives: a setting, a named constant or a data file, never a value a test happens to use. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. Each error or edge case the intent names has a reason: a reproduced defect, a stated requirement, data loss, a security exposure, or a serious failure in ordinary use. An unsupported input that can be refused safely gets a clear refusal; a low-impact hypothetical goes under Out of scope. |
| `files` | The files and folders in scope, from Step 4's draft and your judgment. |
| `criteria` | The task's checklist, ticked by the worker at its close, in two parts (see [The task's checklist](#the-tasks-checklist)). **Code:** 2 to 5 testable statements, then "Scope: only ... changed". **Tests:** "Tests: <file>: <cases>", then "Test scope: only ... written, changed or run". Each scope is an item of its own. Each statement breaks down an item of the issue's checklist and ends with its source in brackets: that item, or a decision on the issue. Your own interpretation is not a source. A criterion with no source is an assumption: move it there or ask the user. |
| `doc` | The design doc the task implements, from `doc` with action `list`, when the record holds one. The worker and the reviewer read it. |
| `checks` | Add only commands the project checks do not already cover. Include the checklist’s test files and any missing type check or lint. Never the whole suite. Prefer the project's own scripts. |
| `review`, `review_reason` | `standard` or `deep`, and why in one line: the reach or the risk. |

Treat 8 files, 8 checks, 5 code criteria and about 5,000 characters of intent as signals to split, not targets. Split where the parts deliver value, roll back or verify on their own, run usefully in parallel, or would not fit one worker run; each part's intent names the parts beside it. Fixes that share one root cause, module and rollback boundary go in one task whose criteria name each finding. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal. Each item of the issue's checklist is served by some task's criteria, this one's or a later one's you name on the issue.

## The task's checklist
It is the spec's `criteria`, written at Step 5. You set the task's scope and its test scope in advance, as only you have the full context: your judgment and the code graph say what the change needs. The worker keeps to both and asks you when they do not fit. The list has two parts, in this order:

| Part | Its items | Its last item |
|---|---|---|
| Code | What the change must do, each with its source | "Scope: only <the spec's files that are no tests> changed" |
| Tests | "Tests: <test file>: <the cases to write or change>", one item per file or module, or "Tests: none", with why | "Test scope: only <test files or folders> written, changed or run" |

- **Draw the test scope from the graph.** Start with the unit tests of the modules the task changes, narrowed to the files `code_graph_scope` and `code_graph_tests_for` name. Add another module's test only when the change alters what that module gets, and say why in the item. A shared test helper is in scope only when tests of several modules need the change, as it reaches the tests of all of them.
- **A bug fix names its failing test.** The worker writes it first.
- **The checks are not the test scope.** The project's checks and the task's always run at the close, whatever tests they hold, and never count against it.
- **What the review runs is not the task's.** Leave the wider tests to the review's own (`pr_tests`).

Whoever closes the task marks each item done, with one line of proof, or not done, with why.

- **All done.** The task is done, and nobody questions its list. Go on to the issue's checklist.
- **An item not actionable, or not done.** The worker marks either one not done with `task_close`, the first before it codes. Either way nothing was merged and the task stays in progress. Judge the reason:

| The reason shows | What you do |
|---|---|
| The item is unclear, or nothing could show it is done | Rewrite it so both are plain |
| The item is wrong, impossible or not needed | Change or remove it |
| The code or a test it needs lies outside the scope | Widen that scope, with `files` and `checks` to match, or give the work to another task |
| The item belongs to other work | Remove it here and give it to another task |
| Only that it is hard or was left out | Keep it, and write how to do it into the item or the intent: the next worker reads the spec, not the note |

Then Call MCP tool: `task_start`
Parameters: reopen (the task), criteria (the whole list, corrected), intent, files and checks (each when it changed), note (what changed and why)
Wait for: the task's brief, then start a worker again.

What the issue's checklist still needs of a changed or removed item stays owed: another task takes it. Only the user removes it from the issue.

## The product check
Every delivery path runs the product check before the planner reports a goal met, including after a review the user waived. Review waivers apply only to the review.
- **When.** Once at the first stable slice that shows an outcome, so a wrong assumption surfaces early, and again before reporting completion.
- **What.** Go down the issue's checklist, its Required outcomes: each item has current evidence that it is met, or the user has removed it. Ticked tasks do not tick it: a task's checklist is a part of the issue's, and only this check sees the parts together. Reuse the evidence workers and check runs recorded while it still applies to the commit; run only the product check it lacks, such as a representative run or a benchmark.
- **Ticking on the remote.** Read the body again right before you write it with the tick. The remote takes a body whole, so one written from an older copy undoes what the user changed since, and nobody is asked.
- **An intermediate pull request** delivers a slice. Say which outcomes it leaves open: it claims no goal met, and open outcomes do not hold it back.
- **On a failure.** An unmet outcome goes to the user before you report completion, as what is unmet and why; its fix is a new task, like a review fail. An outcome failing while every unit test passes calls for a deep review ([review strategy](review-strategy.md)): explain the gap before you expand the work.

## Before you open the pull request
Tick each in your working notes; the delivery report names one you could not tick, with why.

```markdown
- [ ] Every task on the branch done or abandoned, its unfinished items settled
- [ ] The base branch merged in, or the brief's `lacksBase.reviewHolds` true, and a pass or the user's waiver on the pushed tip
- [ ] The design fit judged; in a deep review of a branch that is not `docsOnly`, the system review run
- [ ] Each item of the issue's checklist ticked with evidence, or named as left open
- [ ] The docs say what the branch now does
```

## The delivery report
At a significant delivery, such as a feature branch's pull request or a slice that meets or changes an outcome, give the user one integrated conclusion in their explanation style. A routine fix gets at most three sentences: the outcome and its evidence; "Standard review" and why, or "Doc review"; the recommendation. Follow-up ideas belong in a note, not this report. Tasks done, tests passed and branches pushed are a progress report, not this.
- **Product acceptance.** The user's original objective; the outcomes shown, with their evidence; the outcomes unmet, untested, blocked or removed by the user; material limitations and risks.
- **Review.** Standard or deep, with the reason, and a change of the pick with its own; for a `docsOnly` branch, "Doc review" alone, and none of the rest. The review's tests: the result in the brief's `tests`, or that none ran because the project sets none for it in `pr_tests`. After a deep one, the system review's status: independent review completed, focused self-assessment completed, existing review reused, or review pending; its material findings, assumptions and limits, and the revision it judged.
- **Recommendation.** One, explicit: ready for final acceptance, ready for intermediate delivery, further validation required, architecture reassessment recommended, blocked by an external dependency, or stop or redirect.

An intermediate delivery names the outcomes it leaves open: it claims no goal met, and open outcomes do not hold back a valid slice. Specs, docs, issue notes and prompts to agents keep precise terms whatever the user's style.

## After a merge

On a base with a merge queue, a merge only queues the pull request: report it queued, and merged only once GitHub says so. When it leaves unmerged, say why, from its timeline on GitHub, then fix that and queue it again.

Do these steps after each merge of a feature branch into the base branch, whether you or the user merged it.

### Settle each issue the branch served

- Write the issue's checklist if it has none, from its own goal, undone parts included.
- Tick each item you verified, with its evidence.
- Move work left to a new issue, or note why it stays open. Strike its outcome only on the user's recorded removal.

tmb closes the issue once every outcome is ticked or struck out. One that somebody else ticked on GitHub also needs a confirmation: check its evidence, then call `issue_confirm_ticks`.

### Look at the base branch's checks

Some projects run more tests on the base branch after a merge, or on a schedule. While tmb syncs the repo's pull requests, it tells every open planner session when one fails there and when it passes again, among the changes made outside this chat; without that, look at the result once the run ends, at the latest before your next pull request. When several sessions were told, claim the failure first. It is a fix task on a new feature branch, or a revert: [review strategy](review-strategy.md), "Three scopes, two stages".

### Update the code graph's areas and concepts

A merge that changes, moves or removes code can leave the areas and concepts that name it outdated. A code file it adds may have no concept at all. No lookup settles either, and no other agent does: you planned the change, so its code is in your context. Do it after your own merge, and after a pull that brings others' commits.

1. Run `git fetch` in the repo: the graph is read at the newest base commit the clone holds. With no remote there is nothing to fetch: skip this.
2. Run `tmb index`, with the repo's name in a workspace. Do not ask the user first.

| After | Run | Update |
|---|---|---|
| Your own merge | `tmb index [<repo>] --commits <merge commit>`; for a merge that landed as several commits, `<base before it>..<its last commit>` | Every entry and new file it lists, those in other areas too: they come from your merge |
| A pull of others' commits, or a session start that counts commits not compared yet | `tmb index [<repo>] --new --area <your area>`, once for each of your areas | Every entry and new file it lists. The rest are counted, and are their planners' |

Your areas are those of the code graph whose files your work changes: `code_graph_area_list` names them all, and they need not match the issue labels. A nested area is covered by a run for the one around it. No area is yours: take those your last tasks changed, or leave the count to the others. Leave `--area` out only for your own merge: for the commits of others it lists the entries of every area.

3. Update or remove each listed entry with the tmb-code-graph-knowledge skill, from the final diff.
4. Read each file listed under "New files with no concept", and write a concept with the same skill for each that does something of its own; leave the others. New prompts, CI workflows and other files that are not code are never listed: look in the merge's own diff for those that decide something, and write theirs too.
5. Once every listed entry and new file is settled, run the command the list ended with: the same range and area with `--done`. Only then do those commits count as compared. It listed nothing: tmb counts them by itself, and you are done. It failed: tell the user the reason it gives.

A list too long for one go: compare a part, `--commits <old>..<new>` with a shorter range from the oldest commit on, settle it, run its `--done`, then take the next part. An entry updated in between says so in its reason.

This holds up no other work. tmb never runs the command by itself: when you skip it, a concept whose code changed in place stays wrong, and the next session start counts the commits again. Never run `--done` for entries or new files you did not settle: a concept whose code changed in place, or a new file, is not named a second time.
