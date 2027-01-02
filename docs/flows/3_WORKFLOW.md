# The feature branch

How a done task reaches the base branch: through its feature branch, which is reviewed and then merged by one pull request. This is flow 3.9 in [FLOWS.md](FLOWS.md). A task's steps up to its close are in [3_TASKS.md](3_TASKS.md), and branches, worktrees and the push gate are in [3_GIT.md](3_GIT.md).

```mermaid
flowchart TD
    S["A task closes on its checklist and checks"] --> A1["Fast-forward merged into the feature branch, no review of its own"]
    A1 --> A2["Topic done: one review of the whole branch"]
    A2 --> A3["One pull request per feature branch"]
    A3 --> H["User merges, or the planner when pr_merger is planner"]
```

## Feature branch

**Every task goes on a feature branch, and the branch is reviewed once.** A pull request with one task is a feature branch that holds one task. Each task closes on its checklist and its checks, with no review, and is fast-forward merged into the branch locally. The checks replace the per-task review and CI run.

The planner decides, unless the user says otherwise, which tasks share a branch and when its pull request opens. A team's own rule, such as one task per pull request, is read from its contributing guide or the user's words; no code enforces it. A milestone, such as a release, can hold many branches.

A task from before every task went on a feature branch keeps its old reviews, and its close puts it on a feature branch of its own.

### The feature branch

**One feature branch collects the tasks that share its pull request.**

```mermaid
flowchart TD
    A["User names a topic"] --> B["Planner names the feature branch and its scope"]
    B --> C["Engine cuts the feature branch from a fresh base branch"]
    C --> D["Engine cuts each task branch from the feature branch's tip"]
    D --> E["Task closes on its checklist and checks and is fast-forward merged into the feature branch locally"]
    E --> F["Engine pushes the feature branch as a backup, with no pull request"]
    F --> D
    F --> T["The user tries the feature branch in a separate worktree"]
    F --> M["Topic done: the base branch is brought in where the review asks for it, then the branch is reviewed"]
    M --> P["One pull request into the base branch"]
    P --> Z["User merges, or the planner when pr_merger is planner; tmb records the branch as merged"]
```

- **No approval.** The planner names the branch and starts it without asking.
- **Pushed only as a backup.** No pull request opens before the review, so no CI runs on the branch.
- **One pull request per branch.** The reviewer judges the branch when the topic is done and the base is brought in where [the review asks for it](#when-the-base-moved), and again at each new tip after a fail or a base merge; never mid-way. An early pull request still needs a pass or the user's waiver at the tip; `feature_review` is refused while a task on the branch is not done or abandoned, so an early pull request with such a task is covered by the user's waiver.
- **Several branches can be open.** A session may have several branches open, each with its own topic, and `task_start` then names one.
- **A branch's area is information.** `feature_start` records the code graph area given as `area`, and refuses one the graph does not list, naming the areas. A reopened branch keeps its area.
- **`task_start` warns about another branch's area.** When the main area of a file in the task's `files` is held by another feature branch of the repo, open, its pull request open or approved, the answer's `areaWarnings` names the area and that branch, as information. The task still starts. The `tests` area never warns, and no code graph, or one that cannot be read, adds nothing.
- **The base branch is brought in before the review.** The planner does it when the topic is done, and earlier whenever the base moved ([3_GIT.md](3_GIT.md#keeping-the-base-fresh)). With a merge queue on the base, it does so only when tmb asks for it ([When the base moved](#when-the-base-moved)).
- **How it ends.** Merged, closed or abandoned ([Merge gate](#merge-gate)). tmb never deletes the branch. `feature_start` on a merged or closed one reopens the same branch for a new round: it takes the base branch in (a conflict refuses and names the files). A merged one whose tip is still its pull request's merged head holds no unmerged work, so it moves to the base tip instead of merging: after a squash merge the base holds that work as a new commit, and a merge would conflict. The next pull request is a new one; the old one no longer moves the branch. `feature_start` still refuses an abandoned branch (a new name is needed), one still open, with its pull request open or approved (its next task goes on it), and a name only git holds.

- **Example 1.** A task closes. Its branch was cut from the feature branch's tip and is fast-forward merged back into it, so the next task builds on the last.
- **Example 2.** A request adds to an open branch's work. It becomes the next task on that branch. A new branch is only for separate work.
- **Example 3.** The user tries the feature in the branch's own worktree. The engine cuts and moves the branch without checking it out, so the main folder never switches under a session.
- **Edge case.** In a multi-repo workspace, a feature branch belongs to one repo, and its tasks work in that repo. A milestone belongs to one repo too ([TRAJECTORY.md](../architecture/TRAJECTORY.md#milestones)), and can hold several topics. Feature names are unique in the record: a merged or closed branch is used again by reopening it, never by a second row of that name.

### Safe close

**A task has no review of its own.** Its close refuses on its checklist and its checks ([3_TASKS.md](3_TASKS.md#31-task)), and then the task is fast-forward merged.

```mermaid
flowchart TD
    A["The checks pass on the task's commit"] --> G{"Feature branch moved since the task was cut?"}
    G -- no --> P["The feature branch moves to the task's commit"]
    G -- yes --> I["Rebase onto its tip; every check runs again"]
    I -- pass --> P
    I -- "conflict or failing check" --> X["Close refused; the task stays in progress"]
    P --> W["The task's worktree and branch are removed"]
    W --> U["Backup push"]
```

- **Example 1.** The feature branch has not moved since the task was cut. The branch moves to the task's commit, and the task's worktree and branch are removed. What keeps a worktree is in [3_GIT.md](3_GIT.md#closing-a-task).
- **Example 2.** Another task was merged first. The later task is rebased onto the new tip and every check runs again, so a concurrent merge is never lost.
- **Example 3.** The rebase hits a conflict, or a check fails after it. The close is refused, and the task stays in progress until the clash is settled.
- **Edge case.** The backup push is never forced, and a failed push does not reopen the task. The one exception is a branch a reopen moved to the base tip: when origin still holds the previous round, the push replaces it with a lease on that old tip, so a commit someone pushed since is never overwritten. It is skipped when there is no remote, while the branch's pull request is open, and once a pass or a waiver covered a commit of the branch, since it was made or last reopened.

### Feature branch review

**When the topic is done, one reviewer judges the whole branch, and its verdict is on one commit: the tip.**

```mermaid
flowchart TD
    A["Topic done"] --> B["Planner brings the base branch into the feature branch where the review asks for it"]
    B -- "a conflict" --> BH["Nothing changes; settled in a task, or raised to the user"]
    BH --> B
    B -- "a reviewer reads first" --> Q["Reviewer reads the commits and reports what would block, with no verdict"]
    Q -- "a fault" --> T
    Q -- "none" --> O
    B --> O["Planner opens the review, standard, deep or panel: tmb runs its tests at the tip, and at the base when that run is not clean"]
    O -- "a new failure" --> T["No verdict; the planner fixes it in a task"]
    T --> B
    O -- "clean, or none set" --> D["Planner starts the reviewer on the branch, or resumes the one that read first"]
    D --> R{"feature_brief's review range"}
    R -- "first review" --> E["Reviewer reads each task's group of commits with its spec"]
    E --> W["Then the whole diff, from where the branch leaves the base to its tip"]
    R -- "later review" --> L["Reviewer reads the commits since the last recorded verdict, and what a carried checklist item names"]
    W --> F{"Verdict on the exact tip"}
    L --> F
    F -- "the branch moved meanwhile" --> R
    F -- fail --> H["Planner starts a task for each blocking finding"]
    H --> B
    F -- pass --> J["Planner judges the design fit"]
    J --> P["One pull request into the base branch"]
```

- **tmb fixes the range.** `feature_brief` returns `reviewRange`, from..to, with the rule that applied, and the reviewer judges that range and never chooses another. A first review reads from where the branch leaves the base branch. A later review reads from the commit of the newest recorded verdict, pass or fail, on the tip's history; a recorded commit a rebase took off that history is ignored, and a waiver is no verdict. When a merge brought the base branch in after the last verdict, the range names each such merge in `baseMerges` and lists in `files` only the paths the branch itself changed, so the reviewer leaves the base's own commits out and reads only what each merge changed itself, its conflict resolutions and any edit made in it, which `files` lists too.
- **A group per task.** On a first review, the branch's brief lists each done task's commits in the order they landed. The reviewer reads each group with its spec, to know what it meant to change, before it judges what the tasks break together. It does not go through a task's checklist again ([the chain of checklists](../architecture/PRINCIPLES.md#the-chain-of-checklists)).
- **Whole diff.** A first review then reads what the feature branch adds to the base branch. A later review first checks that each blocking finding of an earlier fail is fixed, then judges the commits since the last recorded verdict with their callers, reading further only for a reason it names, and finishes what the last fail left undone, over the range that fail judged ([the chain of checklists](../architecture/PRINCIPLES.md#the-chain-of-checklists)).
- **Doc findings in the brief.** `feature_brief` also returns `docFindings`: the close's doc review run over the lines the range changed, less those only a merge of the base branch brought in. They are information for the reviewer, never a refusal; when the doc review cannot run, `docReviewProblem` says why.
- **The review's checklist.** `feature_brief` returns it as `checklist`, and `feature_review` takes it back marked. Who owns it and what an undone item does are in [the chain of checklists](../architecture/PRINCIPLES.md#the-chain-of-checklists).
- **Docs tasks are in the same review as the branch's code tasks** ([3_TASKS.md](3_TASKS.md#docs-task)).
- **The planner corrects stale docs before the review opens.** A worker changes the pages its spec names and reports others it saw made false. Once the branch's code tasks are in, the planner searches the docs, prompts and skills for statements that code made false and corrects them in one docs task on the branch. It does so again after a fix that changed behaviour. With nothing false there is no such task. No code enforces it: the reviewer still blocks a contradiction the branch introduced.
- **A branch that changes only docs gets the doc review alone.** That is a branch whose diff, from the base commit it holds to its tip, is not empty and names only prose, images and the listed files with no extension ([the types](../reference/README.md#what-a-docs-task-may-change)), a rename counted as its two paths. Each must be an ordinary file: a symlink or a submodule counts as code, whatever its name, also when a git setting hides its change. Whatever was picked, it gets no code review, no system review and no `pr_tests`, at an opening, a pass, a ruling or a waiver. The brief says `docsOnly`, and its checklist holds only what a doc review does. The verdict stays the reviewer's, under every rule below, and tmb adds a note to it that it was a doc review. A data file, such as a package file or a CI workflow, can change behaviour, so one brings the picked review back at the next tip, with its tests and whole checklist, as a code file does. So does a diff git cannot read. The lint runs in the project's checks at each task's close and in CI.
- **What refuses a verdict.** `feature_review` records a verdict only on the branch's current tip and with the review's checklist marked, and refuses it while a task on the branch is not done or abandoned, when the tip does not hold [the base](3_GIT.md#keeping-the-base-fresh)'s tip as last fetched and the review does not hold all the same ([When the base moved](#when-the-base-moved); a [panel](#panel-review)'s ruling is excepted), when the tip is neither the last one tmb made (the commit the branch was cut at, before any) nor one reached from it by merges of the base branch alone, whoever ran them, and when the reviewer acts in a session that ran one of the branch's tasks. A reviewer whose session is unknown, or one in its planner's session, where subagents share the session and the record cannot tell them apart, is not refused on that last rule.
- **The review's tests run once, before any verdict.** The planner opens a review by calling `feature_brief` with `review`: `standard`, `deep` or `panel`. The tests belong to the review strategy ([Tests by review strategy](#tests-by-review-strategy)): those of the branch's strategy, and a panel's while the tip holds one. They run in order, from standard up, each suite with no clean result at the tip. The first new failure stops there and refuses the opening. The refusal says first that a failure that looks flaky can be tried by opening the review again, then that the planner fixes the tests in a task. The call first makes the checks a verdict makes on the tip: no open task, a tip tmb made, the base held or a review that holds without it ([When the base moved](#when-the-base-moved)).
- **A reviewer may read the branch before the review is opened,** where the host can resume a subagent: a fault found by reading is then fixed before test time is spent on it. It reads the range's commits, reports what would block and ends its turn with no verdict. The planner resumes it once the tests are clean. No rule is loosened: a pass still needs the clean results.
  - **Example.** A deep review's tests take 12 minutes. The reviewer reads first and finds a blocking fault in 5. The planner has it fixed, then opens the review: the deep tests run once, not twice.
  - **Edge case.** A reviewer on another host runs as a program that cannot be resumed. There the planner opens the review first.
- **A reviewer that died is replaced.** The planner judges its run as it does a worker's, against the usual time of the project's reviewers ([TRAJECTORY.md](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)). With no verdict recorded and no long command going, a new reviewer starts on the same branch, and the gate can reuse the tests' results at that tip under the same conditions as any opening.
- **The branch's strategy is the stricter of two: the standard or deep review the planner last opened, and the strictest pick of the branch's tasks.** tmb stores the first on the branch before its tests run, so an opening refused by a new failure, or by a check before the tests, still leaves it. It holds at that tip and at later ones, for the brief's `review`, the start, the reviewer's brief and the pass. Asking for standard replaces an earlier deep, never the tasks' picks. The reviewer's prompt may raise the brief's review to deep, never lower it. A panel is stored apart, for its commit alone.
- **Reading a brief runs nothing.** Without `review`, or from a reviewer, `feature_brief` only reads. While a suite of the branch's strategy, or of the panel the tip holds, has no clean result at the tip, the planner's brief gives no start and the reviewer's no worktree, and each says that the planner opens the review.
- **Every brief shows the result.** `tests.results` holds each suite clean at the tip, one a raised review ran included: the strategy that adds it, the command as it ran, the commit, the base commit it holds, how many tests passed, and the first of those that fail on both, which are not the branch's. Beside them stand those that fail on the tip and were skipped on the base: the comparison cannot say whether the branch broke them, so they refuse nothing. `tests.noCleanResult` names strategies with no accepted result at the tip. For each of them whose newest comparison there refused, `tests.refused` says when and why: the first 20 failed and the first 20 missing tests, or the problem, such as the time limit. After a call that timed out, the planner reads the brief without `review` first, and calls again to join the run only when it shows no reason and no accepted result. The reason is for the brief alone: no gate reads it, a new comparison or an accepted result removes it, and another tip, base or command shows none. A brief can still show a historical summary for reference. If a historical report predates recorded retry settings, `tests.means` says which summaries have unknown retry settings. `tests.noTestsSet` names those up to the branch's strategy that `pr_tests` gives no tests of their own. A result with `buildsOn` started from an earlier clean commit: it names that commit and how many tests passed in that commit's own run. When that run built on another too, `buildsOn.start` gives the same of the run at the start of the chain, the one that started from the base, so a small `passed` is not read as a small suite. `flaky` names the first 20 tests that failed first and passed when their files ran again at the tip, and `flakyLeftOut` counts the rest; `passed` counts them too. A result with `noTest` comes from a report that held no test, and one with `baseNotRun` did not run on the base, because every test that ran at the tip passed, or none was reached since the commit it builds on; `tests.means` says so for all three. A reviewer does not run them again: with a doubt it runs that one test and says why in its report. With no `pr_tests` set, nothing runs, nothing waits, and `tests` says that the project names no full suite, so none ran.
- **Each suite, compared.** An opening, a pass, a panel's ruling and the user's waiver go through one gate, and each goes on only when no test newly fails. A pass checks the suites of the branch's strategy, a ruling the panel's, and a waiver the standard part alone, since a waived review drops only what its strategy adds. After every other check of the call, a suite runs in a throwaway worktree at the tip. When its command exits 0 and its JUnit XML report holds a passed test and no failed one, that run is clean on its own and nothing runs at the base. tmb then does not see that a test file stopped running tests at the tip. A command that names both `{base}` and `{tip}` can start from an earlier run. When the reuse conditions below hold, the newest earlier commit on the branch with a run that was clean on its own takes the place of `{base}`. For example, after a clean run at `T1`, a fix at `T2` runs only the tests that the change from `T1` to `T2` reaches, a merge of the base branch in between included. When that run is clean on its own, `T2` is clean and can be built on in turn. When it is not, it can only refuse: it is compared with the same command at the base commit, and when nothing regressed or is missing, the command runs from the base to `T2` and is compared as at a first tip, and that result alone makes `T2` clean. A result with a failure that the base shares is clean for its own commit and never built on, since the base may fix that test later. Edge case: when nothing the tests can reach changed, the report holds no test, and with an exit of 0 the run is clean too; a first run with such a report still runs at the base, and is not built on. A command that lacks either name runs whole at each tip, and a refused run is never built on. Otherwise, as when a test fails, a test file crashes on load or no test passed, the suite, by the same command, runs at the base commit the tip holds too, or its kept outcomes are reused, and the two reports are compared per test. A test that fails on the tip and passed on the base, or is new or missing, refuses, naming the tests; so does a report that is missing or does not parse, and a run without the dependencies: a shared folder tmb did not link, since a lockfile differs, that [the command did not install](../architecture/CONFIG.md#pr_tests). Nothing is recorded, and the planner fixes the tests in a task on the branch. The call's checks are made again after the suite, and a pass, a ruling or a waiver whose suites the setting no longer names as they ran is refused too: the call is made again. A refused tip suite runs again, as for a flaky test. A fail verdict runs no suite.
- **Reuse of suite results.** An opening, pass, ruling or waiver reuses a kept result when the commits, command, report, retry and local inputs match: the environment passed to checks, the time limit, the programs started, and the metadata of the [shared folders](../architecture/CONFIG.md#shared-folders-are-linked-not-installed) and their lockfiles. This also governs base reports and building on an earlier clean run. A tmb update keeps the results unless it changes what counts. tmb must be able to name each program started:
  - **Programs:** a binary on `PATH` or at an absolute path, such as `bun test`. A script on `PATH`, such as a shell wrapper or `pytest`, runs fresh.
  - **Package scripts:** `bun run <script>`, `bun <script>`, `npm run <script>` or `npm test`, also with pnpm or yarn. tmb reads them at the tip and the base and counts the package manager and the suite's runtime. With npm, pnpm and yarn, a flag not after `--` runs fresh.
  - **Installed runners:** in a package script, a program such as `jest` from the project's `node_modules/.bin`, when `node_modules` is a shared folder. The shell scripts that pnpm writes there run fresh.
  - **Files:** `bun`, `node` or `deno run` with a JavaScript or TypeScript file that both commits hold. A runtime's own flag, such as `node --test`, runs fresh.
  - **Locked installs:** such as `bun install --frozen-lockfile` or `npm ci`.

  The suite also runs fresh when tmb cannot read the command, such as `npx` or an assignment to `PATH`, and when a package script uses a launcher, such as `nohup`, `make` or `git`. Any other binary can hide a change of what it starts, which tmb does not follow.

  Tool caches directly in a shared `node_modules` (`.cache`, `.vite`, `.vite-temp`) do not count.

  **Inputs that change during the run.** With only direct programs, such as `bun test ./tests`, the call is refused and made again. With any other form above, a group or an assignment such as `CI=1`, the result counts for that call alone; a run from an earlier clean commit runs again from the base.
- **Failed tests run again by file.** For a suite with a [`retry`](../architecture/CONFIG.md#pr_tests), one rule holds: a retry clears the tip only when every failed test passes the second time. It may refuse too, and whatever it cannot settle gets the base's whole run, as without a `retry`.
  - **At the tip.** tmb runs the failed tests' files again there. A test that passes now counts as passed and is flaky; one that fails, is skipped or is not reported counts as failed, and so does a test that failed only now. When none fails any more, the tip is clean, a later run may build on it, and nothing runs at the base.
  - **At the base.** The files of the tests still failing run there, those that exist there. A test that passes or is absent refuses at once, and the refusal says that it failed twice. When the base's whole outcomes are kept already, this run is left out and they decide.
  - **The base's whole run** decides when every test still failing fails or is skipped alone at the base too, since a `retry` that lacks a setup step of `command` looks the same. The flaky tests count as passed in that comparison, and the brief names them.
  - **No retry at the tip**, so the base's whole run decides, when the first run was stopped, by its time limit or a signal, which an exit code above 128 counts as, or exits non-zero with no failed test; when a failed test's file is not known, does not exist at the tip or shares the test's name with another; when the failed tests' files are more than half of the test files in the report, or too many for one command; and on Windows, whose shell does not read the quotes around the file names.
  - **A retry that settles nothing**, at the tip or the base, leaves the decision to the base's whole run too: one that was stopped, gives no report or exits non-zero with no failed test, or one at the tip with a failure that the first run did not report.
  - **From an earlier clean commit.** With a `retry`, such a run whose whole run at the base gives no report refuses nothing: the run from the base decides.
  - **What it does not see.** A retry does not look for tests missing from the tip's report, hence [the three conditions for setting one](../architecture/CONFIG.md#pr_tests): the report names a file that does not load as failed, `command` runs every test whatever fails, and `retry` does the same setup as `command`.
- **One run for one suite.** When the same suite, commit and known local inputs match, an overlapping call in this process or another on this machine waits for that run and takes its result. A run whose process is gone holds nobody up: the next call takes over. A wait ends at the run's own time limit, with a refusal. The tip's outcomes are kept apart as soon as its run ends, so a server that dies during the base's run loses only that. Unless clean on their own, they count as clean nowhere until they are compared, and no later call uses those of a refused comparison.
- **No remote.** The pass or the waiver itself approves the branch, moves its issues to `in_review` and answers with the local merge command. A frozen project approves nothing; once unfrozen, a pass or a waiver recorded again does.
- **The planner judges the design fit once,** on the whole branch after the reviewer, not at each close. Each task is judged against the design doc its spec names, which `feature_brief` shows on that task's group; a task that names none is judged against the issue's decisions.

- **Example 1.** A later task undid an earlier task's change. That change is never reviewed.
- **Example 2.** A conflict was settled on the branch. The reviewer reads it in its settled form.
- **Example 3.** The branch does not hold the base, and no merge queue lets the review hold ([When the base moved](#when-the-base-moved)). The engine refuses the verdict and says to merge the base in; the brief says whether the branch holds the base, so the planner brings it in before it starts the reviewer.
- **Edge case.** The branch moves while the reviewer reads. tmb takes a verdict only on the branch's current tip, so the reviewer reads again.

### How long a review took

**`feature_brief` says in `took` how long the branch's newest review took, in whole minutes, and which part took it.** `feature_review` answers a verdict with the same `took`. It is worked out from [the record](../architecture/TRAJECTORY.md#2-a-start-and-an-end-are-two-events) on each read. It tells, and refuses nothing. A review is open while the tip is not the commit of the last verdict or waiver, no task is left open, and the tip holds a commit the base branch lacks; when git cannot tell, as with the base branch gone, it counts as holding one. So a merged branch that is started again keeps the `took` of its last verdict until it has new work.

| Field | Holds |
|---|---|
| `total` | From the last close of a task on the branch, or from the verdict before when that is later, to the verdict. While the review is open, to now |
| `tests` | The time at least one run of the review's tests was going, overlaps counted once |
| `runs` | How many such runs there were |
| `reviewer` | The time a reviewer of the branch worked outside of the tests: each stretch from its start, or from its host resuming it, to its next end or its verdict |
| `other` | The rest, which is waiting. `tests`, `reviewer` and `other` add up to `total` |
| `note` | Over an hour, the largest part. Also what the record does not know. Absent when there is nothing to say |

- **Example.** The last task closed at 10:00 and the pass came at 11:35. `took` holds a total of 95, 72 of tests in 3 runs, 13 of the reviewer and 10 of other, and its `note` says "over an hour: 72 of 95 minutes went to tests, in 3 runs". At 60 minutes or less it names no part.
- **Edge case: a run with no recorded end.** While the review is open, it counts as going until its time limit, or until the same suite starts again at that commit. After that it died at a time nobody knows: it counts in `runs`, its time does not count in `tests`, and `note` says so.
- **Edge case: a reviewer with no recorded end.** While the review is open, the one of these that started or was resumed last counts up to now, and `note` says that it counts as still going. The time of any other, and of each once the review has its verdict, counts up to its last sign of life in the record: its last event, gate decision or review. A stretch with no end before the reviewer was resumed counts up to the last event before that. When that is before the review's end, `note` says so.
- **Edge case: a run that was not recorded.** A review may be from before tmb recorded the runs, or a run's start could not be saved. When the tip's results are kept and no recorded run can have given them, `took` holds `total` alone, and `note` says that not all its test runs were recorded.
- **A panel.** The report or the answer of a panel's reviewer is no verdict, so neither it nor that reviewer's brief carries `took`. The planner's brief and ruling do.

### When the base moved

**A review takes a tip that holds the base branch's tip, as last fetched. With a merge queue on the base, it also takes one that lacks it, as long as git merges the two without a conflict.** The queue tests the combined result before it merges, so a merge by one session makes no other session merge the base in, run its tests and review again. The queue tests only what the base branch requires as checks.

The rule is one for an opening, a panel's too, a pass, a fail, a waiver that runs tests, the brief, and what a pass or a waiver says of the pull request:

| The tip | The review |
|---|---|
| Holds the base's tip | Goes on. GitHub is not asked |
| Lacks it, and both hold: GitHub has a merge queue on the base branch; git merges the two without a conflict, also when both changed the same file | Goes on, against the commit of the base that the branch holds: its tests compare with it, and the base moving again while they run refuses nothing while both still hold |
| Lacks it otherwise | Refused: merge the base in, then review the new tip |

- **What tmb asks GitHub.** The rules of the base branch, in the repository the pull request opens on: on a fork the upstream's, in a workspace the one of the branch's own repo. It asks through the user's `gh`, at most once a call and only when the tip lacks the base's tip. With no remote named origin no pull request opens, so there is no queue and GitHub is not asked. It sees a queue set in a [ruleset](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch). GitHub's REST answers name none that a classic branch protection rule sets, so set the queue in a ruleset.
- **What the refusal says.** With a queue, that the two merge with a conflict, or that git could not try the merge, and why. When GitHub could not be asked, as with an origin that is not on GitHub, no `gh` or an answer tmb cannot read, that it could not, and why; the branch then counts as having no queue.
- **What the brief says.** `holdsBase` says whether the tip holds the base's tip. When it does not, `lacksBase` says whether the review holds all the same, in `reviewHolds`, and why.
- **What it does not catch.** Two changes, in different files or in one, can merge cleanly and still break each other. The queue's own checks catch that, which is why the rule needs a queue. What they do not run stays unseen until the project tests its base branch itself: tmb runs nothing after a merge.
- **What does not ask GitHub.** The session start and the [integration order](../architecture/ISSUES.md) read no rule of GitHub's, so they name a base that moved with a queue too. `feature_brief` says whether the review holds.

- **Example.** Two sessions have a reviewed branch each, and the first is merged. Git merges the second with the new base without a conflict, though both changed one file, so its pass stands and its pull request opens with no base merge and no second review.
- **Edge case.** The base renamed a file that the branch edited. When git merges that cleanly, the edit lands in the renamed file and the review holds; when it cannot, the review is refused for the conflict.

### Tests by review strategy

**Tests run by three scopes, in two stages.** Module tests are those of the modules a change touches. Affected tests add those in other modules that depend on what changed. The full suite is every test. Before the merge, a standard review runs the module tests, a deep one the affected tests and a panel the full suite, and a failure blocks. After it, the project's own remote checks may run the affected tests that a standard review left out, which blocks nothing; tmb starts none. **Planned:** tmb records such a failure and tells the planner, as it does for a pull request's checks ([trustmybot/tmb#1146](https://github.com/trustmybot/tmb/issues/1146)). General advice can proceed directly without repository workflow. For repository delivery, the planner finds from the code graph how far a task reaches before it starts it, picks the review by that and by risk, and checks both against the real change at the close (tmb-software-planning, `references/review-strategy.md`).

**The review strategy decides which tests run, each has one owner, and each strategy adds to the one above it.** No test is tied to a date, a branch or a release. When a project uses a strategy is that project's own rule. A branch that changes only docs runs none of a review's tests ([Feature branch review](#feature-branch-review)).

| Strategy | tmb runs, once per commit | Agents write, run or judge |
|---|---|---|
| None: every code task, reviewed or not | The task's checks, at its close. **Planned:** faults planted in the changed lines, reporting those no test caught | Planner: the test scope, set in the task's checklist from its judgment and the code graph: the unit tests of the modules the task changes, and another module's only when the change alters what that module gets. Worker: writes and runs the tests in that scope and no others, and raises a needed one outside it; a failing test first for a bug; a property-based test where a rule has many inputs or orders; a few unit tests for tricky logic |
| Standard | `command` of `pr_tests`, meant for the module tests | Reviewer: throwaway tests that try to break the change and its direct callers, never committed |
| Deep | `deep` of `pr_tests`, meant for the affected tests and the end-to-end tests of the flows it touches. **Planned:** faults planted in the changed modules | Reviewer: throwaway tests at any depth, and where the branch's tasks meet |
| Panel | `panel` of `pr_tests`, meant for the full suite, every end-to-end test, long property-based runs, fuzzing of parsers and checks against the real remote | Each reviewer: its own reading, reasoning and small probes |

- **The planner's, under every strategy.** One end-to-end example per outcome of the issue, written at planning and run before the pull request.
- **The project names the commands.** tmb picks no tests itself: the project's own commands decide what each part runs, and a part it does not set adds none ([`pr_tests`](../architecture/CONFIG.md#pr_tests)). In a workspace a repo's own `pr_tests` wins whole ([the `repos` policy](../architecture/CONFIG.md#the-repos-policy)).
- **No repeats.** A result belongs to a commit, a command and the report it was read from, so a higher strategy or a later call reuses it. A command that names `{base}` and `{tip}` is kept for that pair of commits.
- **Planned.** What the table marks so has no code yet: [trustmybot/tmb#1131](https://github.com/trustmybot/tmb/issues/1131).

- **Example 1.** The planner raises a standard review to a deep one at the same commit. Only `deep` runs.
- **Example 2.** A project sets `panel` alone. A standard or a deep review runs no tests and its brief says so; a panel runs the suite.
- **Example 3.** The planner raises a standard review to a deep one, and a deep test newly fails. No later brief hands out a start and a pass is refused, until a tip's deep tests are clean or the planner opens a standard review again.
- **Edge case.** A task on the branch is picked for a deep review and the planner opens a standard one. The deep tests run too, so the pass rests on no fewer than the pick asks for.

### Panel review

**In a panel review, one reviewer on each host set up in the project judges the same commit alone, then each answers what the others found, and the planner rules. Only the planner's ruling counts.**

```mermaid
flowchart TD
    A["The user says yes to a panel"] --> B["Planner opens it: feature_brief with review panel and the user's yes"]
    B --> T{"tmb runs the review's tests once: a new failure?"}
    T -- yes --> X["No panel opens; the planner fixes the tests in a task"]
    T -- "no, or no pr_tests set" --> C["One reviewer per host, at once, each in its own folder at the tip"]
    C --> D["Each hands in a report: it neither passes nor fails the branch"]
    D --> E{"At least two hosts reported, and no other still running?"}
    E -- no --> C
    E -- yes --> F["Each host that reported gets a new run, which tries to refute the others' findings"]
    F --> I{"Every answer in, or its run ended without one, or the planner says why it never started?"}
    I -- no --> F
    I -- yes --> J["The planner settles each blocking finding"]
    J -- "each finding shown to hold, or not to" --> G["Its ruling passes or fails the branch"]
    J -- "a finding shown neither way" --> H["No pass: the user decides"]
```

- **What opens it.** Only the planner, with the user's yes in words, on a project with at least two hosts set up that tmb has an adapter for, and on a tip tmb made that holds the base, or whose review holds without it ([When the base moved](#when-the-base-moved)), with no task open. The review's tests run last, before the panel is stored: a new failure opens none ([Feature branch review](#feature-branch-review)). Where no suite is set for a panel, the planner says before the user's yes, and in the delivery report, that no tests ran and that the setting `pr_tests` names them. An earlier pass at that tip keeps covering it until the ruling, and a waiver whatever the ruling says. tmb stores the yes with the commit and cannot check who gave it. Each panel needs its own yes.
- **A report.** Each reviewer judges the whole branch, from where it leaves the base. tmb's tools show it no other host's report. Its report is stored as `panel` ([ENUMS.md](../contributing/ENUMS.md)): it covers nothing, marks no commit on GitHub and runs no tests: its brief shows the result from the opening, as an answer's does.
- **An answer.** Once at least two hosts reported and no other still runs, each host that reported gets one more reviewer run, when another host found anything. Its checklist holds the other hosts' findings, blocking ones and notes, each with the host and model that found it, and none of its own. It judges that list, not the whole range again: it tries to refute each, and its note opens with "holds", "does not hold" or "not shown", then says what it ran or quotes the lines. A new or wider fault goes in as a finding of its own. It is stored as that host's second `panel` review and, like a report, settles nothing; a third is refused. Once an answer run started, no report from a later run is taken.
- **The ruling.** Once the answers are in or accounted for, as "A missing host" says, `feature_brief` gives the planner its checklist, and the notes in `panel.notes`. The checklist opens with one item for each host that owed an answer, in the panel's order, then what the ruling as a whole takes, such as reading the notes to the last, with how many there are, then each blocking finding of the reports and the answers in the order handed in, with who found it and what the others answered. What a report after the first two brings comes after all of that: the items of the hosts it makes owe an answer, then its findings. So the list only grows, and a mark, which goes by number, always means the same item. A finding that came after the planner read the brief is unmarked, which refuses the ruling. So does any report or answer handed in while `pr_tests` runs; the refusal names its host. The planner then reads the brief again and marks it anew. "Holds" means against this branch: a defect that was on the base already does not hold, which running its scenario at the brief's `mergeBase` shows, unless the branch widens it or newly reaches it. The planner judges from the evidence, runs what is still open, and records pass or fail with `feature_review`, with no run of its own. A finding shown to hold blocks, by a scenario that ran or, for a contradiction in text, by the quoted lines. One shown not to hold is a note. One that can be shown neither way is not done, so the branch does not pass. The note of each done one opens with "holds" or "does not hold", then says what was run; any other opening is refused. A pass with one that holds is refused, naming the item. A fail keeps each one that holds as a blocking finding, with no need to name it in `blocking` again, and one is enough for the fail. An ordinary review that settles a panel's finding takes the same rule. The ruling keeps each of these blocking findings with who found it, what each other host answered and what was run; what became of a note in `panel.notes` is kept only when the planner writes it. The ruling also names the hosts, their models and their counts, and the base commit the panel judged against. It is recorded, marked and gated like any other verdict; a docs task the planner wrote on the branch does not bar it. The planner records no other verdict. After the ruling, the panel takes no more reviewers.
- **A missing host.** A host whose reviewer never ran, or ended with no report, is named with the reason in the planner's brief and in the ruling. It stops nothing once two hosts reported. A host whose answer run ended without an answer is named the same way and stops nothing either. A host whose answer never began, with no run of it started, holds the ruling until the planner starts it or says why it cannot answer. The checklist item of a host that owed an answer stays whatever became of it, and says which: handed in, to be read; its run ended without one, or the host left the project, with why; or never started. Only a never-started one asks for a reason: `feature_review` takes the ruling, pass or fail, only with it marked done with the reason, which the ruling keeps. A run whose host died stays open and holds the panel until the planner starts that host's reviewer again, which ends it.
- **What ends it.** The panel holds at its commit alone: a new tip takes a new yes, or an ordinary review. The planner can also end it at that commit by asking `feature_brief` for a standard or a deep review, which tmb refuses while a reviewer still runs on the branch. A base that moves meanwhile ends nothing: the answers go on and the ruling is recorded at the panel's commit. Its base stays the commit it opened against, wherever the base branch goes, even when that takes in the branch's own commits: `pr_tests` compares with it, and the ruling's note and the brief's `mergeBase` and range name it. Unless the review holds without the new base ([When the base moved](#when-the-base-moved)), the brief's `panel.baseMoved` and the ruling's answer then say to fetch the base, merge it in and open the pull request only once the new tip is reviewed, or, in a repo with no remote named origin, to merge the local base branch in and review the new tip; until the ruling, the session start and the integration order say to finish the panel first. A base that git cannot read refuses the ruling with git's reason. The ruling does not cover that tip, and its review reads only what came after the ruling. A reported blocking finding that no verdict settled goes on the next reviewer's checklist, at any later tip. It also keeps a tip that an earlier pass or waiver covers waiting for a review; the tip stays covered.

- **Example.** Claude Code reports a crash and Antigravity reports the same crash and a slow query. Each answers the other: both say the crash holds, and Claude Code measures the query and says that it does not hold. The planner fails the branch on the crash, naming both hosts, and notes the query with who found it and what was run.
- **Edge case.** Antigravity is not logged in, so its run ends with no report. With two other hosts the panel goes on and names it; with one other host it waits, and the planner starts Antigravity again or ends the panel. When it reported but its login is gone before its answer, no run of the answer starts: the planner marks its checklist item done with that reason and rules.
- **A long list.** A tool's answer has [a cap](../architecture/MEMORY.md#3-load-a-page-through-an-index). When the brief's checklist or `panel.notes` does not fit, `answer_cut` names the `from` to call `feature_brief` with, which reads on in the caller's own list: the checklist's items, then the notes, numbered on. `next` names the entry after the last one shown. An entry too long for one answer is cut there and says how much is left out.
- **Known limit.** One host counts as one vendor. A host can run another vendor's model, so each report shows its model too.

### Review state

**tmb keeps no review state per task.** A task on a feature branch is in progress, failed, done or abandoned, and review is a fact about one commit: the feature branch's tip.

```mermaid
flowchart LR
    O["Open: tasks merge in"] -- "a pass or a waiver at the tip" --> C["Tip covered"]
    C -- "a new task merge or a merge of the base moves the tip" --> O
    O -- "a fail at the tip" --> O
    C -- "a pull request is opened" --> PR["Pull request open"]
    C -- "no remote: at once" --> RD["Approved: waiting for a local merge"]
    PR -- merged --> M["Merged: final"]
    RD -- "the local base branch holds the work" --> M
    PR -- "closed without a merge" --> CL["Closed"]
    CL -- "a new task" --> O
    CL -- "a new pull request, the tip still covered" --> PR
    O -- "abandoned with a reason" --> D["Abandoned: final"]
    CL -- "abandoned with a reason" --> D
    RD -- "a fix task" --> O
    RD -- "abandoned with a reason" --> D
    PR -- "a fix task moves the tip" --> PR
```

- **Example 1.** The newest verdict on the tip is a pass, or the user waived the review on it. The tip is covered.
- **Example 2.** A new commit lands on the branch. The moved tip is uncovered, and it needs a new pass or waiver before it reaches the pull request.
- **Example 3.** The verdict on the tip is a fail. The planner starts a task for each blocking finding, and the new tip is reviewed again.
- **Edge case.** The user waives the tip, and a later verdict on it is a fail. The waiver is the user's call, so the fail does not undo it.

### Merge gate

**The feature branch reaches the base branch through one pull request, opened once a pass or a waiver covers the pushed tip.** Any tool opens it; the pass and the waiver are where tmb checks, with the result of `pr_tests` on a tip the review takes ([Feature branch review](#feature-branch-review)) that holds the base branch's tip, or whose review holds without it ([When the base moved](#when-the-base-moved)); on any other, only a [panel](#panel-review)'s ruling is taken, and a waiver that runs no tests, as the Waivers item below says. A push straight to the base branch meets the push gate ([3_GIT.md](3_GIT.md#the-push-gate-at-gits-own-hook)).

```mermaid
flowchart TD
    A["The topic is done; the base is merged into the branch where the review asks for it"] --> B{"A pass or the user's waiver covers the tip?"}
    B -- no --> X["Review the branch first"]
    B -- yes --> R{"The repo has a remote?"}
    R -- yes --> O["The tip is pushed; one pull request into the base branch"]
    R -- no --> RD["Branch recorded approved; the user gets the command to merge it locally"]
    O --> M["User merges, or the planner when pr_merger is planner"]
    RD --> M
```

- **Waivers.** A waiver is the user's call ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). A waiver names one feature branch at its tip, so it covers one repo and nothing merged in later. It is refused on a tip the review would not take, except that one whose base must be merged in first ([When the base moved](#when-the-base-moved)) is refused only when the waiver runs tests: `pr_tests` has a `command` of its own, and the branch does not change only docs. The record keeps it as a waiver, and the commit's mark on GitHub says the review was waived.
- **Waiting for CI.** Between the pull request and the merge, tmb's syncer follows the checks on the head of each open pull request of tmb's own work. It is read-only: it never merges, retries or comments. Each finished result, pass or fail, is told to the planner once, in the list of what changed outside its chat, at its next prompt or session start. A result wakes no idle session, as [only some comments do](../architecture/COMMUNICATION.md#7-news-waits-for-a-turn-and-a-comment-may-wake): one that comes while the planner is idle waits in the record until it next runs. The planner merges on a pass when it is the merger; a fail is its to sort into fix tasks on the branch.
  - **Example.** The planner opens the pull request and the checks start. At its next prompt it reads that the pull request's checks passed, and merges it.
  - **Edge case.** A pull request tmb did not link as its own work is not followed.
- **How it is merged.** The pull request's body says how: as the remote allows, else squash.
- **Who merges.** The user, unless the project's `pr_merger` setting is `planner` ([CONFIG.md](../architecture/CONFIG.md#pr_merger)), or the pull request's repo sets its own, which wins. Then the planner merges it, and only once every check passed, at the commit a pass or a waiver covers. This is a rule of the planner's, not a gate of tmb's. On a base with a merge queue, merging only adds the pull request to the queue, and GitHub merges it later ([below](#when-the-base-has-a-merge-queue)). Sync mirrors each remote merge and credits delivery to features and tasks only when the repositories and branches match.
- **Linking a pull request.** The syncer links one it reads, as the one that delivers the work, to the feature branch whose branch is its head and whose base branch is its base, in the same repositories: never by branch name across forks, and never one closed without a merge or one from an earlier round of the branch. Linking moves a feature branch to `pr_open` and its issues to `in_review`; one already merged when first read then settles as a merge does, so a merge at an older head leaves the later work open. A pull request linked so stays linked. Any other is linked [by evidence](../architecture/TRAJECTORY.md#a-pull-request-is-linked-to-its-work-by-evidence), which moves nothing.
- **What tmb does not gate.** A pull request and its merge: tmb checks no review before either, so `pr_tests` ran only if a review was opened, or a pass or a waiver recorded. The commit's mark on GitHub stops a merge only when the user makes it a required check ([3_GIT.md](3_GIT.md#beyond-the-local-hook)).
- **Merged with no pull request in the record.** When the record next refreshes (a session start, `feature_list`, the dashboard), an open feature branch whose tasks are all done or abandoned, and whose tip a pass or a waiver covers, is `merged` once the base branch of the repository its pull request would target (on a fork, the upstream) holds its work: the commit itself, or its changes after a squash or a rebase. origin's base branch is fetched first when there is an origin, except by a session start, which waits for no remote: it judges from the branch as last fetched, and the process it leaves behind fetches it, so the next refresh records the merge. On a fork the upstream's is not fetched here but read as the clone last fetched it, and with no such ref nothing is settled. This holds with pull requests synced or not. Work no pass or waiver covers stays as it is.
- **Merged is final.** No task or pull request goes on a merged branch; only `feature_start` reopens it for a new round ([Feature branch](#feature-branch)). The sync with the remote (trustmybot/tmb#70) reads the pull request's state and records its end. The session start, `feature_list`, `feature_abandon` and the dashboard report it from the record without calling GitHub. With pull requests off in [`sync`](../architecture/CONFIG.md#sync) nothing reads them from GitHub: a merge counts once the fetched base branch of the pull request's target holds the commit, and a fetch that fails changes nothing. The session start names each pull request that ended since the previous planner session, and the local merges it records itself.
- **Abandoned is final.** The planner or the user abandons a branch nobody will merge, with a reason, through `feature_abandon`. It is refused while a task on the branch is in progress, since its worker may still be running, and while tmb knows the branch's pull request is open, which the syncer tells it. A failed task on the branch is abandoned with it, with the same reason, so the session start stops naming it. The branch is kept in git.

- **Example 1.** A pass covers the tip and no pull request is open. The planner or the user pushes the branch and opens one pull request, with any tool.
- **Edge case.** tmb knows the branch's pull request is open, so abandoning it is refused. The user closes the pull request first.

### When the base has a merge queue

**With GitHub's merge queue on the base branch, a pull request is merged only once GitHub says so, not when someone queues it.**

- **Example.** The planner merges a pull request whose checks passed. GitHub queues it, and the planner reports it as queued. Once GitHub merged it, the planner reports it as merged.
- **Dropped.** The queue drops a pull request when a check fails or times out there, or when it conflicts. The syncer reads that a pull request of tmb's own work left the queue and is still open, and the planner is told once. It says why, from the pull request's timeline on GitHub, fixes that and queues it again.
- **Edge case.** Someone takes the pull request out of the queue by hand. The planner is told the same way.
- **Required checks.** Each one must also run in the queue, tmb/review included ([3_GIT.md](3_GIT.md#with-a-merge-queue)).

### When the base fails after a merge

**A base branch that fails its checks after a merge has one hour for a fix, counted from the first failed run since it last passed. The fix is in time when its pull request is open by then. Otherwise the planner opens one that reverts the merge that caused the failure.** While the base is red, each new failure hides behind the old one, and every branch cut from it starts broken. The steps are in the tmb-recovery skill.

- **The cause comes first.** A failure that passes when run again, or that an outside service causes, leads to no revert.
- **A revert is a change like any other.** It has its review, its checks and its pull request, and the same person merges it. Its issue, that of the reverted change, is open again with the reason.
- **Who changes the limit.** The user, or the project's own instructions, set another limit or turn the revert off. It is a rule of the planner's: tmb has no timer and no setting for it.
- **Example.** A merge breaks a test at 10:00 and at 11:00 the fix is still in tmb's review, with no pull request. The planner opens the revert, and the fix lands later with the change.
- **Edge case 1.** At the limit the fix's pull request is open, its checks running or passed, and it waits for its merge. No revert opens. If its checks fail, the revert is next.
- **Edge case 2.** The revert conflicts with a later merge. The planner tells the user and forces nothing.

### New work on a branch whose pull request is open

**The branch takes more tasks. Once a pass or a waiver covered a commit of it, since it was made or last reopened, a close holds its backup push, so a pull request moves only to a reviewed tip.**

- **Example 1.** A check fails on the pull request, or a review comment asks for a fix. The fix is a task on the same branch.
- **Example 2.** New work builds on what the branch holds. The base branch does not hold that work yet, so a new branch could not build on it. The planner does not stop to ask. It says in its reply that the pull request grows.
- **Example 3.** After that first cover, a task is fast-forward merged, or the base is merged in. The new commits stay in the local branch until the new tip is passed or waived, and a close says why it did not push.
- **Edge case.** The new tip is covered. The planner or the user pushes it, which updates the same pull request.

**Comments on an open pull request are brought into the record and sorted into tasks** ([3.5](3_TASKS.md#35-pull-request-comment-triage)). The session start names each new one with its feature branch; the planner sorts it.

### A project with no remote

**Nothing is pushed and no pull request opens.** A close skips the backup push and says so. The pass or the waiver that covers the tip records the branch approved and gives the user the command to merge it locally ([Feature branch review](#feature-branch-review)).

- **Example 1.** The user merges with that command. Once the local base branch holds the tip, tmb records the branch as merged.
- **Example 2.** The user squashes or rebases by hand. That also counts, when merging the branch into the base would change nothing. A branch with no commit of its own never counts.
- **Example 3.** An approved branch takes a fix task. The first one opens it again, and its new tip needs a new pass or waiver.
- **Edge case.** The base changed the same lines again after the merge, so tmb cannot tell. The branch stays approved until it is abandoned with a reason that says where the work went.

### A closed feature branch taken up again

**A branch whose pull request closed without a merge is recorded as closed, and the planner's session start says so.** It can be taken up three ways:

| The user or the planner | What tmb does |
|---|---|
| Opens a new pull request | Links it once the syncer reads it. A tip the earlier review covers needs no new review ([Merge gate](#merge-gate)) |
| Starts a task that names the branch | Opens the branch again for rework |
| Reopens the pull request on GitHub (the user) | Records it. The record keeps the earlier pull request's link |
