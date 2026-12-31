---
name: tmb-code-review
description: Reviews a finished change the reviewer did not write, a whole feature branch, and records a pass or fail verdict. Use when a reviewer starts from a line that starts with feature= and a name, or the user says "review this branch", "review the new commits", "is this safe to merge" or "review it again after the fix". Covers reading the brief, a later round that judges the commits since the last verdict and what a carried checklist item names, callers and tests found through the code graph on every review, reporting its wrong answers, read-only probes, the checklist, and recording the verdict before the report. Do NOT use for checking docs for contradictions or drift (use tmb-doc-review instead) or for acting on a failed review (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Reviewing a change

A review answers one question: does this diff break behaviour beyond what it meant to change? Every finding needs a file, a line and a scenario someone can run. The verdict counts only once tmb has recorded it, and tmb records it only while your run is open, so record it before you report and never end your turn with a review half done, except to report an early read (Step 1).

## Instructions

The brief's `checklist` (Step 1) is yours. Copy it into your working notes, tick each item as you finish it, and pass it back in Step 10. An item the diff does not reach counts as done. One you could not finish is not done, with why.

### Phase 1: Read what you judge

#### Step 1: Read the brief
Call MCP tool: `feature_brief`
Parameters: feature (the name on the line)
Wait for: the tip, `review` (standard or deep; your prompt may raise it to deep, never lower it), `panel` when you are part of a panel review, `tests`, `checks`, `reviewRange`, `docFindings`, `checklist`, each task's group of commits, earlier reviews and `projectFolder`, a clean worktree at the tip. Work only in that folder. When the brief carries `notLinkedStale`, install the dependencies there with the project's own command before you run a test. When `answer_cut` names a `from`, call again with it, then with each `next`, until you have the whole `checklist`.
`tests` holds the result of each suite tmb ran once when the planner opened the review, or says that the project names none. `noCleanResult` names the strategies whose tests did not run or failed, `noTestsSet` those with none set. A result with `buildsOn` ran only what changed since that earlier clean commit reaches, so read the two together; without it, one with `noTest` shows nothing. One with `baseNotRun` skipped the base. Those in `failingOnBoth` fail on the base too, so are not the branch's; judge yourself those in `failingSkippedOnBase`, which the base skipped. `flaky` names tests that failed first and passed when they ran again: a note, unless the diff reaches one. When `projectFolder` is null and `tests` says that the review is not opened, stop: judge nothing, record nothing, and tell the planner to open it. The one exception is a prompt that asks you to read first.

**When your prompt asks you to read first,** the review is not open yet, so the brief has no folder and no checklist. Do Steps 2 to 4 from the commits alone: `git -C <the repo's folder> show <tip>:<file>` and `git -C <the repo's folder> diff <from>..<to>`, never the files that lie in that folder, which may be at another commit. Make no worktree and run no test. Then report each finding that would block, with its scenario, or that you found none, and end your turn with no verdict. The planner resumes you once the tests are clean, or once a fix landed: call `feature_brief` again. At the same tip, go on from Step 5; at a new one, read what changed since the tip you read, then go on.

With `docsOnly`, the branch changes only docs, prompts, skills or images, and its review is the doc review alone: read each task's spec and the range (Steps 2 and 3), then skip to Step 8, load the tmb-doc-review skill and follow its feature-branch phase, then Steps 9 to 11. Look up no callers, run no probe, and leave the Code graph section out of the report unless you made a lookup.

With `panel`, its `part` says which you are:

| `part` | What you do |
|---|---|
| `report` | Every step below, as a deep review, or with `docsOnly` the doc review alone. Your verdict is stored as a report and settles nothing. Do not look for the other reviewers' work |
| `answer` | You judge the other hosts' findings in the `checklist`, not the whole range again: skip Steps 2 to 9. Try to refute each, by a scenario you run or, for a contradiction in text, by the lines you quote. Mark it done, with a note that opens with "holds", "does not hold" or "not shown", then what you ran or the lines. "Holds" means against this branch: a defect that was on the base already does not hold, unless the branch widens it or newly reaches it. A finding that holds changes neither your verdict nor `blocking`: a new or wider fault goes in `blocking` or `notes`; the verdict is `fail` only when `blocking` names one. Your answer settles nothing: the planner rules |

#### Step 2: Judge the brief's reviewRange
The brief's `reviewRange` is what you judge: `from`..`to`. tmb fixes it from the record, and its `why` says which rule applied; you never choose another. The one exception is a panel's `answer`: it judges its `checklist`, and looks things up in the range without reading it all again. Only when your prompt asks for the whole branch again, take the brief's `mergeBase` as `from`, and read every file that range changes, not only `reviewRange`'s. On a first round, read each task's group of commits with its spec, to know what it meant to change, then judge the whole range. On a later round, the range holds only the commits since the last recorded verdict. Go in this order: check that each blocking finding of an earlier fail is fixed, by running its scenario again; judge the new commits, their callers and whatever they call, import or read; finish each item the last fail left undone, which the `checklist` carries, over the range it names. Then stop. Read further only for a reason the new commits give, and name it in the report: the rest was judged before.

Run `git -C <projectFolder> log --oneline <from>..<to>` to see the range, then read its change with `git -C <projectFolder> diff <from>..<to> -- <the range's files>`. A feature branch's range lists in `baseMerges` each merge of the base branch inside it: for each one, read only what the merge changed itself, its conflict resolutions and any edit made in it, with `git -C <projectFolder> show --remerge-diff <commit>`. The base's own commits a merge brought in are not the branch's work and never a finding, a file outside the spec included. A prompt may highlight a risk. Review the entire assigned range before passing it. If you cannot finish and no finding blocks, report what is left to the planner and record no verdict.

#### Step 3: Read each task's spec
Call MCP tool: `task_brief`
Parameters: id (each task in the range, from Step 1)
Wait for: the intent, the files, the kind (`code` or `docs`) and the task's checklist. The checklist is the worker's, and a done task's is fully ticked: do not question it, judge what the change breaks. A task's brief may name its design `doc`: read it, since the planner judges the design fit and you judge what breaks.

### Phase 2: Find what the change reaches

#### Step 4: Find the callers and tests
Use `groups[].impactEvidence` as a lead for each group's `from` and `to`. Read the relevant source for gaps, stale or unavailable evidence, and groups without evidence. Judge the Git diff independently against the affected contracts. Trust passing checks for the same inputs and investigate risks they leave open.

Run the first two lookups on every review but a `docsOnly` one, even when the diff looks small: they are how the reviewer finds what a change reaches, and their answers are checked in Step 6.

Call MCP tool: `code_graph_diff`
Parameters: feature (the branch's name); tmb fills in both commits. On a later round, base and candidate instead (`from` and `to` of the brief's `reviewRange`), and repo in a workspace.
Wait for: the symbols the change added, removed and changed, with the callers and tests of each removed or changed one and the calls it gained or lost. The first call on a commit can take minutes. When the answer has `answer_cut`, call it again with paths, a few of the range's files at a time, until you have read every changed symbol.
Read each caller it names. A symbol listed as removed and as added in another file has moved: check that its old callers now reach the new one.

Then, for the changed symbols together:
Call MCP tool: `code_graph_tests_for`
Parameters: names (the changed symbols), feature or task_id
Wait for: the tests that reach them, nearest first; a symbol with no test is a finding to weigh

The diff leaves out references it could not resolve, without saying so, so a caller list can be short. For each symbol whose signature or behaviour changed or that was removed, and for who imports a changed file or reads a changed table:
Call MCP tool: `code_graph_symbol`
Parameters: name (the symbol, file or table), feature or task_id, so the graph reads the code under review; with neither it reads the base branch
Wait for: what calls, imports, reads and tests it, and the references it could not resolve
Then search the code for each unresolved reference and for what the graph does not index, such as a name built from a string.

In a standard review, follow the change to its direct callers. In a deep one, follow each changed symbol to its callers at any depth, and look at how the tasks of the branch meet: a shape, a rule or a state one task changed and another relies on.

Pass the same `feature` or `task_id` to each lookup below, and call one only when its question is open:

| The question | Call MCP tool |
|---|---|
| A signature or a relied-on behaviour changed: who calls it at any depth, and which tests cover them? | `code_graph_impact` with name |
| Does the change add a call or an import from one area to another that the design forbids? | `code_graph_edges` with from and to (the two areas) |
| How does a request reach the changed function? | `code_graph_path` with from and to |
| Did the range add code nothing calls? | `code_graph_dead` with area (where the range landed); judge only rows the range added |
| A caller count looks too low: a graph miss or no caller? | `code_graph_unresolved` with name |

#### Step 5: Probe
Do not run the tests in the brief's `tests` again: with a doubt, run that one test and say why in your report.
Never run again a command that passed at the commit under review: the brief's `checks` give each command's newest recorded result and its commit, and `atTip` says whether that commit is the one you review; the remote's checks on that commit count too. For a command that ran only at an earlier commit, as after a merge of the base (`uncheckedTip`), or that the list leaves out (`checksLeftOut` counts the older ones), look at what changed since: run it once when those commits can change its result, and reuse the result when they cannot. Beyond that, run a probe only for a question no recorded result answers, the smallest one that answers it.
Try to break the change with throwaway tests in a scratch copy, never committed: in a standard review the change and its direct callers, in a deep one callers at any depth and where the tasks meet.
Probes are read-only commands in the brief's folder: git, searches, one test, a call of the changed function on an edge input from a scratch copy. Run them in the foreground and wait for each: a job left in the background ends your run before you can record the verdict. Never change the worktree, a branch or the record.

#### Step 6: Check the graph's answers
Compare each answer from Steps 4 and 5 with what reading, searching and the probes found: a caller, an import or a test the graph left out, one it named that does not exist, or lookups that disagree.
For each wrong or missed answer:
Call MCP tool: `code_graph_feedback`
Parameters: lookup (the lookup that answered), query (what you asked it), detail (what was wrong or missing, and where the real answer is, as file and line)
Wait for: the miss recorded. A graph answer that was wrong is a note about the graph, never a finding about the change.

### Phase 3: Judge

#### Step 7: Look for what breaks
Look at each, where the diff reaches it:

| Look at | Ask |
|---|---|
| Security | Does input, a path, a command or a secret open an injection, a path escape or a leak, or let through what the code should refuse? |
| Performance | Is there new work on a hot path, or a loop over many rows or files? |
| Tests | Would each new or changed test fail if the code it covers broke? |
| Special-casing | Is a value hardcoded where the spec's rule says it lives elsewhere, or does a branch exist that only a test reaches, such as `if (name === "fixture-a")`? This blocks. |
| Changed expectations | Run `git diff --numstat <from>..<to>`: for each test file that existed before and lost or changed lines while code changed too, judge each changed expected value against the spec; added lines change none. In every test file that existed before, also name each test skipped, removed or returning before its assertions. In a later round, name fix commits that change only tests while the code they cover stays as it failed. |
| Edge cases | Empty input, a missing file, a second run, a failure halfway. |
| Files outside the spec | Compare the files each task's commits changed with the files in its spec. Report each one outside by name; judge its content with the rest. |
| Docs tasks | A docs task changes no program behaviour. A config value or a switch in a data file that does is blocking: name the part to redo as a code task. A prompt, skill or role file is docs even when it changes what an agent does; every tool, parameter, error text and file it names must match the code. |

#### Step 8: Check the brief's doc findings
A feature branch's brief carries `docFindings`: the doc review's findings on the lines `reviewRange` changed, a page, a line and a type each. Read each cited line and say whether the finding holds. When the brief has `docReviewProblem` instead, the review could not run: say so in your report. You cannot run the doc scan yourself.
The scan makes only automated check findings. When `reviewRange` changes a doc, prompt or skill page, load the tmb-doc-review skill and follow its feature-branch phase for those pages: it judges contradictions, gaps and drift from the user's decisions.

#### Step 9: Classify each finding
Each finding names the file and line, the scenario (the input or state, and what goes wrong) and one class:

| Class | When |
|---|---|
| Blocking | This diff introduced it, and your probe or scenario shows either of these. In a use the change supports: a wrong, lost, missing or cut-off result, one so slow that it breaks a stated limit or a user would notice, or a stated rule broken. In any use, an attack included: a security property broken. Rare or easy to fix does not make it a note. Also block a contradiction, gap or drift introduced in a doc, prompt or skill under Step 8 |
| Not blocking | Nothing of the row above goes wrong, but it could be better; you could not show that it goes wrong; or the spec asks for it or names it as out of scope. A spec that says nothing of it does neither |
| Already there | The defect is on the base, not from this diff |

Style, naming, placement and design fit are the planner's call, not findings. A doubt you could not turn into a scenario is a note, never a blocker. In a standard review, note when the change calls for a deep one: it changes a workflow or a core design, or its tasks rest on an assumption nobody tested. When several findings share one cause, say so on each, so they can be fixed together.

### Phase 4: Record, then report

#### Step 10: Record the verdict
CRITICAL: record before you write the report, in the same turn.
Call MCP tool: `feature_review`
Parameters: feature, commit (the tip from Step 1), verdict (`pass` when no finding blocks, `fail` when one does), blocking (each blocking finding), notes (each other finding), checklist (one entry per item of the brief's: item, its number; done, true or false; note, one line: why it is not done, or for a panel's finding that is done, "holds" or "does not hold", then what you ran; an `answer` opens it as Step 1 says). A pass needs every item done and no panel's finding that holds; a fail keeps each that holds as blocking, so do not name it in `blocking` again, and each undone one as a finding that does not block. A panel's `report` or `answer` settles nothing, so its pass may leave an item undone, with why. In an `answer` a finding that holds changes neither the verdict nor `blocking`, which names only new faults
Wait for: the review's id. Where the project sets `pr_tests`, a pass reuses the results from the review's opening; a suite whose result is gone runs before it is recorded, which can take many minutes: wait for it. When the call gives up first, make it again; a clean run is not repeated. A refusal that names failing tests is not a verdict: report it to the planner, who fixes them on the branch

When the change cannot be judged, because the spec is ambiguous or evidence is missing, record nothing and say what you would need.

#### Step 11: Report
The verdict and the review's id first, then each finding with its class, then the probes you ran and their results, then what you did not check. End with a **Code graph** section: each lookup you ran, whether its answer was right, and each `code_graph_feedback` you recorded.

## Examples

Example 1: a first review
User says: "feature=feat/csv-export"
Actions:
1. `feature_brief` gives the tip, two tasks and the review folder; `task_brief` on each gives what it meant to change.
2. `code_graph_diff` lists `formatRow` as changed and shows the invoice export calls it too; `code_graph_tests_for` names the invoice test, which still passes in the review folder. A search finds a third caller the graph left out: `code_graph_feedback` records it.
3. A probe with a note holding a quote shows the cell splits: blocking, with the file, line and input.
4. `feature_review` with `fail` and that finding, then the report, ending with its Code graph section.
Result: a recorded fail the planner turns into one fix task.

Example 2: the round after the fix
User says: "feature=feat/csv-export" and the brief's `reviewRange` has round `later`, from the commit of the recorded fail.
Actions: the range holds the one fix commit → the quote probe now passes → the fix touches only the task's files → `feature_review` with `pass` at the new tip.
Result: a recorded pass in a fraction of the first round's reading.

## Troubleshooting

Error: `no reviewer run is open. Ask the planner to start a fresh reviewer with feature=<name> in its prompt, or read feature_brief for that branch from the configured reviewer host to open a run`
Cause: your run ended before the call, usually because the turn stopped while a background job ran.
Solution: report the verdict and every finding to the planner in full and say it was not recorded; the planner starts a new review.

Error: `the feature branch <name> is at <tip>, not at the commit reviewed (<commit>); read feature_brief again and review the branch at its tip`
Cause: the branch moved while you reviewed.
Solution: `feature_brief` again, judge its new `reviewRange` (Step 2), and record at the new tip.

Error: `<n> task(s) on <name> are not done or abandoned (…), so the verdict was not recorded: …`
Cause: the review was started mid-way.
Solution: report it; the planner closes or abandons each task and starts you again.

Error: `the feature branch <name> at <tip> does not hold the tip of its base branch <base> (…), so …`
Cause: the base moved since the branch last took it in, and no merge queue on it lets the review hold; with a queue, the refusal ends with why, such as a conflict.
Solution: report it; the planner merges the base in and starts you again at the new tip.

Error: the refusal names a file in the folder under review as untracked or staged
Cause: a probe wrote into the review folder.
Solution: move the file out of the review folder to a scratch folder, unstaging it first when the refusal says it is staged; never commit it or add it to .gitignore, though the refusal offers both. Then record again, and write probe output to a scratch folder next time.
