# Reviewing a change

A review answers one question: does this diff break behaviour beyond what it meant to change? Every finding needs a file, a line and a scenario someone can run. An authorized TMB reviewer with an open run records the official verdict before reporting (Step 10). For ordinary review advice, read the requested Git range and any available task and check evidence, then report findings in chat. Do Steps 2 to 9 as applicable without opening a reviewer run or recording a verdict.

## Instructions

The brief's `checklist` (Step 1) is yours. Copy it into your working notes, tick each item as you finish it, and pass it back in Step 10. An item the diff does not reach counts as done. One you could not finish is not done, with why.

### Phase 1: Read what you judge

#### Step 1: Read the brief
Call MCP tool: `feature_brief`
Parameters: feature (the name on the line)
Work only in the clean `projectFolder` at the tip. Check `notLinkedStale` before probing. Use the brief's `review` level unless raised to deep. Follow `answer_cut.from` and each `next` for the complete checklist. With no open review, stop and ask the planner to open it unless asked to read first.

Inspect `tests` from opening. Flag `noCleanResult`, `noTestsSet` and `baseNotRun`. Combine `buildsOn` with its earlier results. A standalone `noTest` proves nothing. Exclude `failingOnBoth`, investigate `failingSkippedOnBase` and note `flaky` unless touched.

**When your prompt asks you to read first,** the review is not open yet, so the brief has no folder and no checklist. Do Steps 2 to 4 from the commits alone: `git -C <the repo's folder> show <tip>:<file>` and `git -C <the repo's folder> diff <from>..<to>`, never the files that lie in that folder, which may be at another commit. Make no worktree and run no test. Then report each finding that would block, with its scenario, or that you found none, and end your turn with no verdict. The planner resumes you once the tests are clean, or once a fix landed: call `feature_brief` again. At the same tip, go on from Step 5; at a new one, read what changed since the tip you read, then go on.

With `docsOnly`, the branch changes only docs, prompts, skills or images, and its review is the doc review alone: read each task's spec and the range (Steps 2 and 3), then skip to Step 8, read [Doc review](doc-review.md) and follow its feature-branch phase, then Steps 9 to 11. Look up no callers, run no probe, and leave the Code graph section out of the report unless you made a lookup.

With `panel`, its `part` says which you are:

| `part` | What you do |
|---|---|
| `report` | Every step below, as a deep review, or with `docsOnly` the doc review alone. Your verdict is stored as a report and settles nothing. Do not look for the other reviewers' work |
| `answer` | You judge the other hosts' findings in the `checklist`, not the whole range again: skip Steps 2 to 9. Try to refute each, by a scenario you run or, for a contradiction in text, by the lines you quote. Mark it done, with a note that opens with "holds", "does not hold" or "not shown", then what you ran or the lines. "Holds" means against this branch: a defect that was on the base already does not hold, unless the branch widens it or newly reaches it. A finding that holds changes neither your verdict nor `blocking`: a new or wider fault goes in `blocking` or `notes`; the verdict is `fail` only when `blocking` names one. Your answer settles nothing: the planner rules |

#### Step 2: Judge the brief's reviewRange
The brief's `reviewRange` is what you judge: `from`..`to`. tmb fixes it from the record, and its `why` says which rule applied; you never choose another. The one exception is a panel's `answer`: it judges its `checklist`, and looks things up in the range without reading it all again. Only when your prompt asks for the whole branch again, take the brief's `mergeBase` as `from`, and read every file that range changes, not only `reviewRange`'s. On a first round, read each task's group of commits with its spec, to know what it meant to change, then judge the whole range. On a later round, the range holds only the commits since the last recorded verdict. Go in this order: check each earlier blocking finding against its scenario, reusing current results or running a read-only probe if needed; judge the new commits, their callers and whatever they call, import or read; finish each item the last fail left undone, which the `checklist` carries, over the range it names. Then stop. Read further only for a reason the new commits give, and name it in the report: the rest was judged before.

Run `git -C <projectFolder> log --oneline <from>..<to>` to see the range, then read its change with `git -C <projectFolder> diff <from>..<to> -- <the range's files>`. A feature branch's range lists in `baseMerges` each merge of the base branch inside it: for each one, read only what the merge changed itself, its conflict resolutions and any edit made in it, with `git -C <projectFolder> show --remerge-diff <commit>`. The base's own commits a merge brought in are not the branch's work and never a finding, a file outside the spec included. A prompt may highlight a risk. Review the entire assigned range before passing it. If you cannot finish and no finding blocks, report what is left to the planner and record no verdict.

#### Step 3: Read each task's spec
Call MCP tool: `task_brief`
Parameters: id (each task in the range, from Step 1)
Wait for: the intent, the files, the kind (`code` or `docs`) and the task's checklist. The checklist is the worker's, and a done task's is fully ticked: do not question it, judge what the change breaks. A task's brief may name its design `doc`: read it, since the planner judges the design fit and you judge what breaks.

### Phase 2: Find what the change reaches

#### Step 4: Find the callers and tests
Read the Git diff and judge it against the affected contracts. When the official checklist requires graph evidence, find and read the callers and tests of each changed symbol through the code graph. Reuse complete `impactEvidence` where `from` and `to` match the range under review. Query gaps, including `moreCallers` and stale or missing evidence. For ordinary advice, use the graph for open material questions and fall back to direct source when needed.

Use `code_graph_diff` with base and candidate for an uncovered range, `code_graph_tests_for` for missing test links, and `code_graph_symbol` for missing call or import links. Set `feature` or `task_id` and, in a workspace, `repo` as needed. Match the graph's layer commit to the revision under review using freshness.feature.commit, freshness.task.commit or freshness.commit as applicable. Read source to verify the links and check references the graph cannot resolve. Withhold an official pass if required graph evidence remains missing.

`filesWithoutEvidence` in the answer of `code_graph_diff` names each changed file it gives no symbols for, with `why` and what is `missing`. For an official review, read it for the whole range, also when `impactEvidence` is complete, which does not list these files. Ask again with `paths` while its `total` is above the files listed. A skipped file is not a reviewed one. Read each file the graph skipped, could not read or left out in full, as source, or leave the item open; for any other `why`, read what `missing` names. Two kinds of file need less: of a lockfile, read the diff and match it to the manifest's change; of a file the change deletes, check that nothing at the tip loads it. A file that the change presents as a built artifact, whatever its `why` and a compiled binary too, is judged by its provenance instead, and needs all three:

| Evidence | What counts |
|---|---|
| Provenance | The recorded output of a command that ran the build: a check run, whose output `task_history` holds, or a CI run or attestation. It names the build command, the source revision and the artifact's digest, or the digest of a manifest at the tip that lists each file's. Compute the digest of the file at the commit under review, such as `git -C <projectFolder> show <to>:<file> \| shasum -a 256`: the two are equal, so the build need not have run at that commit. For an unmodified third-party file, a recorded comparison with the published package, naming its version and digest, stands in for the build. Text that somebody wrote is a claim and no provenance, even with the right digest: a note of a worker or the planner, the file's own header, a pull request |
| Entry points | Each file that loads the artifact at the tip, found by text search and read. The path it loads exists there |
| Tests | Those of the source at that revision, or of the built result at the tip, that cover what changed |

A private source is named by its revision and digest: never ask for it to be published. With all three, the checklist item is done and its note names them. With one missing, name which, ask the planner for it and withhold the pass.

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
Use read-only Git, source searches and probes that can run with the available dependencies and without writing files. Run probes in the foreground. A review requires no installs, scratch writes or file moves. Ask the planner for material evidence that needs those actions, and withhold approval until the evidence is available.

#### Step 6: Check the graph's answers
Compare each answer from Steps 4 and 5 with what reading, searching and the probes found: a caller, an import or a test the graph left out, one it named that does not exist, or lookups that disagree.
When authorized to record graph feedback, report each wrong or missed answer:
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
The scan makes only automated check findings. When `reviewRange` changes a doc, prompt or skill page, read [Doc review](doc-review.md) and follow its feature-branch phase for those pages: it judges contradictions, gaps and drift from the user's decisions.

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
For an official TMB review with `review.record` and an open reviewer run, record before you write the report, in the same turn. For ordinary advice or a read-first review, proceed directly to Step 11.
Call MCP tool: `feature_review`
Parameters: feature, commit (the tip from Step 1), verdict (`pass` when no finding blocks, `fail` when one does), blocking (each blocking finding), notes (each other finding), checklist (one entry per item of the brief's: item, its number; done, true or false; note, one line: why it is not done, or for a panel's finding that is done, "holds" or "does not hold", then what you ran; an `answer` opens it as Step 1 says). A pass needs every item done and no panel's finding that holds; a fail keeps each that holds as blocking, so do not name it in `blocking` again, and each undone one as a finding that does not block. A panel's `report` or `answer` settles nothing, so its pass may leave an item undone, with why. In an `answer` a finding that holds changes neither the verdict nor `blocking`, which names only new faults
Wait for: the review's id. Where the project sets `pr_tests`, a pass reuses the results from the review's opening; a suite whose result is gone runs before it is recorded, which can take many minutes: wait for it. When the call gives up first, make it again; a clean run is not repeated. A refusal that names failing tests is not a verdict: report it to the planner, who fixes them on the branch

When the change cannot be judged, because the spec is ambiguous or evidence is missing, record nothing and say what you would need.

#### Step 11: Report
Give the feature title and verdict if recorded, then each finding with its class. Name the evidence reused, probes run, material gaps and graph issues that affected the review.

## Examples

For a CSV fix, replay the failing quoted-field scenario. On a later round, inspect the fix range and carried items. Record a pass only when all required checks hold.

## Troubleshooting

If the tip moved, refresh `feature_brief` and judge the new range. For a closed run, unfinished tasks, a stale base or a dirty review folder, report the refusal and findings to the planner for recovery. Leave the worktree unchanged.
