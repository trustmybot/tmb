# Branching strategies

How a done task reaches the base branch: the branching strategy each repo follows, how it is set and changed, and how each kind of branch takes a done task through the review and the pull request. These are flows 3.9 and 3.10 in [FLOWS.md](FLOWS.md). A task's steps up to its close are in [3_TASKS.md](3_TASKS.md), and branches, worktrees and the push gate are in [3_GIT.md](3_GIT.md).

```mermaid
flowchart TD
    S["A task closes on its checks"] --> M{"What one branch holds, in the strategy the task started under"}
    M -- "a topic or an issue" --> A1["Fast-forward merged into the feature branch, no review of its own"]
    A1 --> A2["Topic done: one review of the whole branch"]
    A2 --> A3["One pull request per feature branch"]
    M -- "a task" --> T1["Waits in review at its commit"]
    T1 --> T2["One review of the task"]
    T2 --> T3["One pull request per task"]
    A3 --> H["Human merges"]
    T3 --> H
```

## Branching strategies

**A branching strategy is a preset: a fixed value on each axis below.** The setting is `branching_strategy`, named after the term Atlassian, GitLab and Microsoft use for trunk-based development, GitHub Flow, GitFlow and the rest. The engine reads the axes, never a preset's name, so a preset behaves the same way every time, and a new one is one more row of data, not a code path.

| Axis | Values |
|---|---|
| Base branches | One (`main`); two, one where work lands (`develop`) and one for releases (`main`); `main` with environment branches downstream of it (`pre-production`, `production`); a branch of another repo (a fork's upstream) |
| What one branch holds | One task; one issue; one topic |
| When its pull request opens | When its unit is done; at its first commit, as a draft; on top of the branch below it, as a stack |
| Release branches | None; `release/*` and `hotfix/*`, each merged back into both bases; `release/x.y`, kept for fixes; promotion by merging into the next environment branch |
| Merge style | Squash; merge commit; rebase |
| Bringing the base in | Merge; rebase |

One pull request is one review, so what one branch holds is also the unit of review; it has no axis of its own. Release branches are an axis because GitFlow, GitLab Flow and release branches differ mainly there.

| Preset (`branching_strategy`) | Built | Base branches | One branch holds | Its pull request opens | Release branches | Merge style | Bringing the base in | Follows |
|---|---|---|---|---|---|---|---|---|
| **Feature branch** (`feature-branch`; was `agile`) | Yes | The repo's base | One topic | When the topic is done | None | Squash | Merge | Atlassian, "Feature branch workflow": a long-lived branch per topic |
| **GitHub Flow** (`github-flow`; was `truest`) | Yes | One, the repo's base | One task | When the task's review passes | None: the base is always deployable | Merge commit | Rebase | GitHub Docs, "GitHub flow" |
| **Trunk-based development** (`trunk-based`) | Yes | One, the trunk | One task, on a branch that lives a day or two | When the task's review passes | None | Squash | Rebase | trunkbaseddevelopment.com |
| **GitFlow** (`gitflow`) | No: release and hotfix branches | Two, `develop` and `main` | One topic | When the topic is done | `release/*` from `develop`, `hotfix/*` from `main`, each merged into both | Merge commit (`--no-ff`) | Merge | Vincent Driessen, "A successful Git branching model" (2010) |
| **GitLab Flow** (`gitlab-flow`) | No: environment branches and promotion | `main`, with environment branches downstream | One issue | When the issue is done | Promotion: `main` merged into each environment branch in turn | Merge commit | Merge | GitLab Docs, "GitLab Flow" |
| **Release branches** (`release-branches`) | No: versioned release branches | One, `main` | One issue | When the issue is done | `release/x.y` cut from `main`; fixes land on `main` first and are cherry-picked onto it | Squash | Rebase | trunkbaseddevelopment.com, "Branch for release" |
| **Forking** (`forking`) | No: a fork's upstream as base | The upstream repo's base | One issue | When the issue is done, from the fork into the upstream | The upstream's | The upstream's | Merge, from the upstream | GitHub Docs, "Contributing to a project" through a fork |
| **Stacked pull requests** (`stacked`) | No: stacked pull requests | One, `main` | One task, each branch cut from the one below | As each is done, on top of the one below; merged from the bottom up | None | Rebase | Rebase, the whole stack | Stacked diffs, as in Phabricator and Graphite |

**What the engine does with each axis:**
- **One branch holds a topic or an issue:** a feature branch, its tasks fast-forward merged into it, reviewed once as a whole ([Feature branch](#feature-branch)). **A task:** no feature branch; each task is reviewed and opened as its own pull request ([One branch per task](#one-branch-per-task)).
- **The pull request opens when the unit is done.** `feature_pr` is refused while a task on the branch is not done or abandoned, unless it names `needed_by`, the branch that needs this one's code now. A task's pull request opens only after its review passes. On either path, the planner runs its product check and its risk check before it reports a goal met, after a waived review too, and gives the Human a delivery report: the outcomes met and open, the system-review status and one recommendation ([FLOWS.md](FLOWS.md#31-task)). A pull request that delivers a slice claims no goal met ([ROLES.md](../architecture/ROLES.md)).
- **Merge style.** The Human merges, so the engine names the merge style in the pull request's body.
- **Bringing the base in.** A feature branch merges the base in (`feature_update`); a task branch is rebased onto it ([3_GIT.md](3_GIT.md#rebasing-a-reviewed-task)).

**A preset that is not built yet** is data the scan can recommend ([2_ONBOARD.md](2_ONBOARD.md#the-planner-recommends-the-branching-strategy)). The planner stores its nearest built preset and names the axis that differs: GitFlow, GitLab Flow, release branches and forking store Feature branch; stacked pull requests store GitHub Flow. Each missing axis value is its own issue.

- **Example 1.** tmb's own repo runs Feature branch with `dev` as its base branch, where work lands; `main` is for releases, which the Human cuts by hand.
- **Example 2.** A repo runs Trunk-based. Each task gets its own short-lived branch and pull request, squashed into the trunk, and the base is rebased in: the same path as GitHub Flow, with a different merge style.
- **Example 3.** A repo runs Feature branch. A planner session works on one branch until its topic is done, then opens one pull request. The engine refuses a second open feature branch from that session in that repo, and a pull request while a task on the branch is not done yet, unless `needed_by` names the branch that needs its code.
- **Edge case.** The scan recommends GitFlow. The planner stores Feature branch, tells the Human that release and hotfix branches are not built yet, and the base branch it stores is `develop`, where work lands.

## Where the branching strategy is set

**A task takes its repo's branching strategy, else the workspace's, and keeps it from its start.** Every flow in group 3 runs under the strategy its task started in. The record keeps, on each task, the review unit it started under: `agile` for a branch that holds a topic or an issue, `truest` for one that holds a task (the stored values keep their old names).

```mermaid
flowchart TD
    A["A task is about to start"] --> E{"Its repo is exempt, or not a repo?"}
    E -- yes --> EX["Refused: tmb does no work there"]
    E -- no --> R{"Its repo has its own branching strategy?"}
    R -- yes --> RM["Use the repo's"]
    R -- no --> P{"One is set for the workspace?"}
    P -- yes --> PM["Use the workspace's"]
    P -- no --> X["Refused: the planner sets one first"]
    RM --> T["The task keeps it from its start"]
    PM --> T
```

- **The planner sets it at onboarding,** to the preset it recommends from the repo, and tells the Human which and why ([2_ONBOARD.md](2_ONBOARD.md#the-planner-recommends-the-branching-strategy)). The Human is asked nothing.
- **A change is the Human's,** in plain words ("switch to GitHub Flow"), which the planner applies through settings, or by editing `.tmb/config.toml` ([PERMISSIONS.md](../architecture/PERMISSIONS.md)).
- **A repo that names none follows the workspace's,** and follows it when it changes ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **It lives in `.tmb/config.toml`,** and every change made through tmb is kept in the record as a setting change ([CONFIG.md](../architecture/CONFIG.md)).

- **Example 1.** The workspace runs Feature branch and the repo names none. The task starts on a feature branch.
- **Example 2.** The workspace runs Feature branch and one repo names GitHub Flow. A task in that repo gets its own review and pull request.
- **Edge case.** None is set anywhere. No task starts until the planner sets one.

## Switching branching strategies

**A change applies to tasks started after it.**

- **Example 1.** The Human asks for GitHub Flow for the workspace. Tasks started later use it, in every repo that names none of its own.
- **Example 2.** The Human changes one repo's. Tasks started later in that repo use it.
- **Edge case.** A task is in progress when the strategy changes. It keeps the one it started under and finishes under it.

## Feature branch

**One feature branch per topic, reviewed once.** A branching strategy whose branch holds a topic or an issue runs this way. Each task closes on its checks alone and is fast-forward merged into the branch locally. The checks replace the per-task review and CI run.

A topic is a body of related work one planner session carries from start to end, such as one area's refactor. A milestone, such as a release, can hold many topics, each on its own branch.

Agility is the one goal: the feature reaches a state the Human can try, change or drop sooner, with fewer reviews and CI runs on the way.

### The feature branch

**One feature branch collects every task of a topic.**

```mermaid
flowchart TD
    A["Human names a topic"] --> B["Planner names the feature branch and its scope"]
    B --> C["Engine cuts the feature branch from a fresh base branch"]
    C --> D["Engine cuts each task branch from the feature branch's tip"]
    D --> E["Task closes on its checks and is fast-forward merged into the feature branch locally"]
    E --> F["Engine pushes the feature branch as a backup, with no pull request"]
    F --> D
    F --> T["The Human tries the feature branch in a separate worktree"]
    F --> M["Topic done: the base branch is brought in, then the branch is reviewed"]
    M --> P["One pull request into the base branch"]
    P --> Z["Human merges; tmb records the branch as merged"]
```

- **No approval.** The planner names the branch and starts it without asking.
- **Pushed only as a backup.** No pull request opens before the review, so no CI runs on the branch.
- **One pull request, when the topic is done.** The branch does not open one per issue or per stage. The reviewer judges it when the topic is done and the base is brought in, and again at each new tip after a fail or a base merge; never mid-way. It opens early only when another branch needs its code: the planner names that branch in `feature_pr`'s `needed_by`, and `feature_pr` still needs a pass or a Human waiver at the tip. The engine refuses `feature_pr` while a task on the branch is not done or abandoned and `needed_by` is not given, and refuses `feature_review` while one is not done or abandoned even then, so an early pull request with such a task is covered by the Human's waiver.
- **One open feature branch per planner session, in each repo.** A session carries one topic to its end. `feature_start` is refused while the same session has an open feature branch in that repo; the refusal names it. Parallel sessions each carry their own.
- **One open feature branch per code graph area.** Each feature branch belongs to one area of its repo's code graph, by the area's name. In a Feature branch repo with areas, `feature_start` takes `area`: a new branch without one, or with an area the graph does not list, is refused, and the refusal lists the areas. It is refused while another branch of that area is open, its pull request open or approved; the refusal names that branch. A new name for an area whose newest branch merged or closed is refused too, pointing to reopening that branch with `feature_start <its name>`. A reopened branch keeps its area, and one with none must be given one. A repo with no code graph, or no areas yet, starts a branch with no area and a warning, so a project before onboarding is not blocked. A branch open with no area keeps working.
- **`task_start` warns about another branch's area.** When the main area of a file in the task's `files` is held by another feature branch of the repo, open, its pull request open or approved, the answer's `areaWarnings` names the area and that branch: the work belongs on that branch, or should be split. The task still starts. The `tests` area never warns, and no code graph, or one that cannot be read, adds nothing.
- **The base branch is brought in before the review.** The planner asks the engine for it when the topic is done, and earlier whenever the base moved ([3_GIT.md](3_GIT.md#keeping-the-base-fresh)).
- **How it ends.** Merged, closed or abandoned ([Merge gate](#merge-gate)). tmb never deletes the branch. `feature_start` on a merged or closed one reopens the same branch for a new round: it takes the base branch in, as `feature_update` does (a conflict refuses and names the files). A merged one whose tip is still its pull request's merged head holds no unmerged work, so it moves to the base tip instead of merging: after a squash merge the base holds that work as a new commit, and a merge would conflict. The next `feature_pr` opens a new pull request; the old one no longer moves it. `feature_start` still refuses an abandoned branch (a new name is needed), one still open, with its pull request open or approved (its next task goes on it), and a name only git holds.

- **Example 1.** A task closes. Its branch was cut from the feature branch's tip and is fast-forward merged back into it, so the next task builds on the last.
- **Example 2.** A request adds to an open branch's work. It becomes the next task on that branch. A new branch is only for separate work.
- **Example 3.** The Human tries the feature in the branch's own worktree. The engine cuts and moves the branch without checking it out, so the main folder never switches under a session.
- **Edge case.** In a multi-repo workspace, a feature branch belongs to one repo, and its tasks work in that repo. A milestone belongs to one repo too ([TRAJECTORY.md](../architecture/TRAJECTORY.md#milestones)), and can hold several topics. Feature names are unique in the record: a lane reuses its branch by reopening it, never by a second row of that name.

### Safe close

**Dropping the per-task review removes one gate and nothing else.** The close still refuses on its checks ([3_TASKS.md](3_TASKS.md#31-task)), and then the task is fast-forward merged.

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
- **Edge case.** The backup push is never forced, and a failed push does not reopen the task. The one exception is a branch a reopen moved to the base tip: when origin still holds the previous round, the push replaces it with a lease on that old tip, so a commit someone pushed since is never overwritten. It is skipped when there is no remote, and while the branch's pull request is open.

### Feature branch review

**When the topic is done, one reviewer judges the whole branch, and its verdict is on one commit: the tip.**

```mermaid
flowchart TD
    A["Topic done"] --> B["Planner has the engine bring the base branch into the feature branch"]
    B -- "a conflict" --> BH["Nothing changes; settled in a task, or raised to the Human"]
    BH --> B
    B --> D["Planner starts the reviewer on the branch"]
    D --> R{"feature_brief's review range"}
    R -- "first review" --> E["Reviewer reads each task's group of commits against its spec"]
    E --> W["Then the whole diff, from where the branch leaves the base to its tip"]
    R -- "later review" --> L["Reviewer reads only the commits since the last recorded verdict"]
    W --> F{"Verdict on the exact tip"}
    L --> F
    F -- "the branch moved meanwhile" --> R
    F -- fail --> H["Planner starts a task for each blocking finding"]
    H --> D
    F -- pass --> J["Planner judges the design fit"]
    J --> P["One pull request into the base branch"]
```

- **tmb fixes the range.** `feature_brief` returns `reviewRange`, from..to, with the rule that applied, and the reviewer judges that range and never chooses another. A first review reads from where the branch leaves the base branch. A later review reads from the commit of the newest recorded verdict, pass or fail, on the tip's history; a recorded commit a rebase took off that history is ignored, and a waiver is no verdict. With one branch per task, `task_brief` returns the task's range, from where it leaves the base branch to its commit. When `feature_update` merged the base branch in after the last verdict, the range names each such merge in `baseMerges` and lists in `files` only the paths the branch itself changed, so the reviewer leaves the base's own commits out and reads only what each merge changed itself, its conflict resolutions and any edit made in it, which `files` lists too.
- **A group per task.** On a first review, the branch's brief lists each done task's commits in the order they landed. The reviewer reads each group against its spec before it reads what the tasks break together.
- **Whole diff.** A first review then reads what the feature branch adds to the base branch. A later review reads only the commits since the last recorded verdict, and checks that each blocking finding of an earlier fail is fixed.
- **Doc findings in the brief.** `feature_brief` also returns `docFindings`: the close's doc review run over the lines the range changed, less those only a merge of the base branch brought in. They are information for the reviewer, never a refusal; when the doc review cannot run, `docReviewProblem` says why.
- **Docs tasks are in the same review** ([3_TASKS.md](3_TASKS.md#docs-task)).
- **What refuses a verdict.** `feature_review` records a verdict only on the branch's current tip, and refuses it while a task on the branch is not done or abandoned, when the tip does not hold [the base](3_GIT.md#keeping-the-base-fresh)'s tip as last fetched, when the tip is neither the last one tmb made (the commit the branch was cut at, before any) nor one reached from it by merges of the base branch alone, whoever ran them, and when the reviewer acts in a session that ran one of the branch's tasks. A reviewer whose session is unknown, or one in its planner's session, where subagents share the session and the record cannot tell them apart, is not refused on that last rule.
- **The full test suite.** When the project sets `pr_tests` ([CONFIG.md](../architecture/CONFIG.md#pr_tests)), or the feature branch's repo sets its own, which wins ([the `repos` policy](../architecture/CONFIG.md#the-repos-policy)), a pass or a Human waiver is recorded only when no test newly fails. After every other check of the call, the suite runs in throwaway worktrees at the tip and at the base commit the tip holds, and the two JUnit XML reports are compared per test. A test that fails on the tip and passed on the base, or is new or missing, refuses, naming the tests; so does a report that is missing or does not parse. Nothing is recorded, and the planner fixes the tests in a task on the branch. The tip, the base it holds, the open tasks, the clean folder and the reviewer's run are checked again after the suite. A clean result is kept, so a call a host gave up on can be made again without a second run; a refused one is run again, as for a flaky test. A fail verdict runs no suite, and unset, nothing runs.
- **No remote.** The pass or the waiver itself approves the branch, or the task on its own branch, moves its issues to `in_review` and answers with the local merge command. A frozen project approves nothing; once unfrozen, a pass or a waiver recorded again does.
- **The planner judges the design fit once,** on the whole branch after the reviewer, not at each close. Each task is judged against the design doc its spec names, which `feature_brief` shows on that task's group; a task that names none is judged against the issue's decisions.

- **Example 1.** A later task undid an earlier task's change. That change is never reviewed.
- **Example 2.** A conflict was settled on the branch. The reviewer reads it in its settled form.
- **Example 3.** The branch does not hold the base. The engine refuses the verdict and says to run `feature_update`; the brief says whether the branch holds the base, so the planner brings it in before it starts the reviewer.
- **Edge case.** The branch moves while the reviewer reads. tmb takes a verdict only on the branch's current tip, so the reviewer reads again.

### Review state

**tmb keeps no review state per task.** A task on a feature branch is in progress, failed, done or abandoned, and review is a fact about one commit: the feature branch's tip.

```mermaid
flowchart LR
    O["Open: tasks merge in"] -- "a pass or a waiver at the tip" --> C["Tip covered"]
    C -- "a new task merge or a merge of the base moves the tip" --> O
    O -- "a fail at the tip" --> O
    C -- "pull request step" --> PR["Pull request open"]
    C -- "no remote: at once" --> RD["Approved: waiting for a local merge"]
    PR -- merged --> M["Merged: final"]
    RD -- "the local base branch holds the work" --> M
    PR -- "closed without a merge" --> CL["Closed"]
    CL -- "a new task" --> O
    CL -- "pull request step, the tip still covered" --> PR
    O -- "abandoned with a reason" --> D["Abandoned: final"]
    CL -- "abandoned with a reason" --> D
    RD -- "a fix task" --> O
    RD -- "abandoned with a reason" --> D
    PR -- "a fix task moves the tip" --> PR
```

- **Example 1.** The newest verdict on the tip is a pass, or the Human waived the review on it. The tip is covered.
- **Example 2.** A new commit lands on the branch. The moved tip is uncovered, and it needs a new pass or waiver before it reaches the pull request.
- **Example 3.** The verdict on the tip is a fail. The planner starts a task for each blocking finding, and the new tip is reviewed again.
- **Edge case.** The Human waives the tip, and a later verdict on it is a fail. The waiver is the Human's call, so the fail does not undo it.

### Merge gate

**The feature branch reaches the base branch through one pull request, opened once a pass or a waiver covers it.** The engine opens it only when the tip is one the review takes ([Feature branch review](#feature-branch-review)), holds the base branch's tip, and a pass or a Human waiver covers it; an early pull request (`needed_by`) holds the base too. A push straight to the base branch meets the push gate ([3_GIT.md](3_GIT.md#the-push-gate-at-gits-own-hook)).

```mermaid
flowchart TD
    A["Planner asks for the pull request"] --> T{"The tip is one the review takes and holds the base?"}
    T -- no --> XT["Refused: settle the outside commit, or run feature_update"]
    T -- yes --> B{"A pass or a Human waiver covers the tip?"}
    B -- no --> X["Refused: review the branch first"]
    B -- yes --> R{"The repo has a remote?"}
    R -- yes --> O{"A pull request is already open from the branch?"}
    O -- no --> N["Engine pushes the branch and opens one pull request"]
    O -- yes --> S["Engine pushes the covered tip to the same pull request"]
    R -- no --> RD["Branch recorded approved; the Human gets the command to merge it locally"]
    N --> M["Human merges, or the planner with feature_merge when pr_merger is planner"]
    S --> M
    RD --> M
```

- **Waivers.** A waiver is the Human's call ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). A waiver names one feature branch at its tip, so it covers one repo and nothing merged in later. It is refused on a tip the review would not take. The record keeps it as a waiver, and the commit's mark on GitHub says the review was waived.
- **Waiting for CI.** Between the pull request and the merge, tmb's syncer follows the checks on the head of each open pull request of tmb's own work. It is read-only: it never merges, retries or comments. Each finished result, pass or fail, is told to the planner once, in the list of what changed outside its chat, at its next prompt or session start. tmb wakes no idle session: a result that comes while the planner is idle waits in the record until it next runs. The planner merges on a pass when it is the merger; a fail is its to sort into fix tasks on the branch.
  - **Example.** The planner opens the pull request and the checks start. At its next prompt it reads that the pull request's checks passed, and calls `feature_merge`.
  - **Edge case.** A pull request linked to no work of tmb's is not followed.
- When `feature_pr` or `task_pr` finds an existing pull request, it adopts it only if the target repository and base branch match and the head branch is on origin. On a fork with `issue_remote` set to the upstream repository, that upstream is the target.
- **Who merges.** The Human, unless the project's `pr_merger` setting is `planner` ([CONFIG.md](../architecture/CONFIG.md#pr_merger)). Then the planner may merge it, and only once a pass or a waiver covers the head and every check passed. `feature_merge` (trustmybot/tmb#570) checks this and records the merge: it verifies the live pull request's target repository, base branch, head repository and head branch, then squash-merges it at its head, matching that commit, only when a pass or a waiver covers the head, every check on it passed and GitHub reports it clean (`mergeStateStatus` `CLEAN`). Each refusal names what to settle and merges nothing. The merge is recorded as one the sync learns of: the feature branch is merged and the tasks its head holds close. Sync mirrors each remote merge and credits delivery to features and tasks only when the repositories and branches match. With no remote, it refuses and names the local merge command `feature_pr` gives.
- **A pull request opened without tmb.** The syncer links one it reads to the feature branch, or the task on its own branch, whose branch is its head and whose base branch is its base, in the same repositories: never by branch name across forks, and never one closed without a merge or one from an earlier round of the branch. Linking moves a feature branch to `pr_open` and its issues to `in_review`; one already merged when first read then settles as a merge does, so a merge at an older head leaves the later work open. A linked pull request stays linked.
- **What tmb does not gate.** A pull request opened without `feature_pr` or `task_pr`, by an agent or the Human, and its merge: tmb checks no review before it merges, so `pr_tests` ran only if a pass or a waiver was recorded. The commit's mark on GitHub stops a merge only when the Human makes it a required check ([3_GIT.md](3_GIT.md#beyond-the-local-hook)).
- **Merged with no pull request in the record.** When the record next refreshes (a session start, `feature_list`, the dashboard), an open feature branch whose tasks are all done or abandoned, and whose tip a pass or a waiver covers, is `merged` once the base branch of the repository its pull request would target (on a fork, the upstream) holds its work: the commit itself, or its changes after a squash or a rebase. origin's base branch is fetched first when there is an origin; on a fork the upstream's is not fetched here but read as the clone last fetched it, and with no such ref nothing is settled. A task on its own branch in review with no pull request in the record is `done` the same way. This holds with issue sync on or off. Work no pass or waiver covers stays as it is.
- **Merged is final.** No task or pull request goes on a merged branch; only `feature_start` reopens it for a new round ([Feature branch](#feature-branch)). The sync with the remote (trustmybot/tmb#70) reads the pull request's state and records its end. The session start, `feature_list`, `feature_abandon` and the dashboard report it from the record without calling GitHub. With issue sync off nothing reads GitHub: a merge counts once the fetched base branch of the pull request's target holds the commit, and a fetch that fails changes nothing. The session start names each pull request that ended since the previous planner session, and the local merges it records itself.
- **Abandoned is final.** The planner or the Human abandons a branch nobody will merge, with a reason, through `feature_abandon`. It is refused while a task on the branch is in progress, since its worker may still be running, or in review, and while the branch's pull request is open. A failed task on the branch is abandoned with it, with the same reason, so the session start stops naming it. The branch is kept in git.

- **Example 1.** A pass covers the tip and no pull request is open. The engine pushes the branch and opens one pull request, and the Human merges it.
- **Example 2.** Nothing covers the tip. The engine refuses the pull request: the branch is reviewed first.
- **Edge case.** The branch's pull request is open, so abandoning it is refused. The Human closes the pull request first.

### New work on a branch whose pull request is open

**The branch takes more tasks. The engine holds its backup push until the new tip is covered, so it moves the pull request only to a reviewed tip.**

- **Example 1.** A check fails on the pull request, or a review comment asks for a fix. The fix is a task on the same branch.
- **Example 2.** New work builds on what the branch holds. The base branch does not hold that work yet, so a new branch could not build on it. The planner does not stop to ask. It says in its reply that the pull request grows.
- **Example 3.** The task is fast-forward merged, or the base is merged in. The new commits are not pushed, and the answer says so. They stay in the local branch until the new tip is passed or waived.
- **Edge case.** The new tip is covered. The pull request step pushes it to the same pull request and opens no second one.

**Comments on an open pull request are brought into the record and sorted into tasks** ([3.5](3_TASKS.md#35-pull-request-comment-triage)). The session start names each new one with its feature branch; the planner sorts it.

### A project with no remote

**Nothing is pushed and no pull request opens.** A close skips the backup push and says so. The pass or the waiver that covers the tip records the branch approved and gives the Human the command to merge it locally ([Feature branch review](#feature-branch-review)).

- **Example 1.** The Human merges with that command. Once the local base branch holds the tip, tmb records the branch as merged.
- **Example 2.** The Human squashes or rebases by hand. That also counts, when merging the branch into the base would change nothing. A branch with no commit of its own never counts.
- **Example 3.** An approved branch takes a fix task. The first one opens it again, and its new tip needs a new pass or waiver.
- **Edge case.** The base changed the same lines again after the merge, so tmb cannot tell. The branch stays approved until it is abandoned with a reason that says where the work went.

A task on its own branch is recorded approved the same way ([3_GIT.md](3_GIT.md#rebasing-a-reviewed-task)).

### A closed feature branch taken up again

**A branch whose pull request closed without a merge is recorded as closed, and the planner's session start says so.** It can be taken up three ways:

| The Human or the planner | What tmb does |
|---|---|
| Asks for a new pull request | Opens it under the same rule: a pass or a waiver at its tip. A tip the earlier review covers needs no new review |
| Starts a task that names the branch | Opens the branch again for rework |
| Reopens the pull request on GitHub (the Human) | Records it and opens none. The record keeps the earlier pull request's link |

## One branch per task

**Every task is reviewed on its own.** GitHub Flow and trunk-based development run this way: their branch holds one task. There is no feature branch: every task is cut from the base branch and gets its own review and its own pull request.

```mermaid
flowchart TD
    A["Engine cuts the task branch from the base branch"] --> B["Worker implements, or the planner writes docs"]
    B --> C{"Checks pass at close?"}
    C -- no --> B
    C -- yes --> D["Task in review at its commit<br/>worktree kept, nothing pushed"]
    D --> E{"Reviewer's verdict on that commit"}
    E -- fail --> F["Task in progress again in the same worktree"]
    F --> B
    E -- "pass, or the Human waives this task" --> G{"Base branch moved?"}
    G -- no --> P["Engine pushes the task branch and opens its pull request"]
    G -- "no, and the repo has no remote" --> L["Task recorded approved; the Human gets the command to merge it locally"]
    L --> H
    G -- yes --> R["Engine rebases the reviewed commit, runs the checks again"]
    R -- "conflict, or checks fail" --> F
    R -- "same change" --> P
    R -- "change differs" --> D
    P --> H["Human merges; the task is done"]
    P -- "a check or a comment asks for a fix" --> F
```

- **Example 1.** A task's checks pass at close. Nothing is pushed: the task waits at its commit, in its own worktree, for the reviewer.
- **Example 2.** The reviewer passes the task's commit. The verdict is recorded for that exact commit, and the engine pushes the branch and opens the task's pull request.
- **Example 3.** The Human waives the review of one task. The Human decides it, and a waiver covers one task ([3_TASKS.md](3_TASKS.md#task-lifecycle)).
- **Edge case.** The base branch moved before the first push. The engine rebases the reviewed commit once and runs the checks again ([3_GIT.md](3_GIT.md#rebasing-a-reviewed-task)).

The gates are the same as on a feature branch ([Merge gate](#merge-gate)). Every failure path is in [3_TASKS.md](3_TASKS.md#retry-and-escalation).

The task stays in review, with its worktree, while its pull request is open, and is done when it merges: the sync with the remote (trustmybot/tmb#70) records the merge and who made it, and the task's worktree goes while its branch stays. With issue sync off, the task is done once the fetched base branch holds its commit. A fix reopens the same task on the same branch ([3_TASKS.md](3_TASKS.md#reopening-a-task)), and its new commit is reviewed or waived before `task_pr` pushes it to the same pull request. A pull request closed without a merge leaves the task in review. The session start names it at every start while it stays so, with its pull request, and it is taken up like [a closed feature branch](#a-closed-feature-branch-taken-up-again): a new pull request with `task_pr` while its commit is still covered by a pass or a waiver; otherwise a reopen with `task_start`, rework, or abandoning it with `task_abandon`.

### The review queue

**Tasks waiting for review are reviewed in groups by the files they changed, one reviewer per group, in parallel** (trustmybot/tmb#442). File overlap helps schedule reviews. Changes in different groups can still interact through shared APIs, configuration, or data contracts, so the planner and reviewers consider those dependencies as well.

| Step | Owner | Method | What it guarantees |
|---|---|---|---|
| Group | engine | deterministic | `task_list` shows each task in review with `changedFiles`, the files its commit changed since its base commit, and `reviewGroup`. Tasks in review in one repo that share a changed file, directly or through another task in review, share a group. Groups are numbered from 1 by their oldest task, and the number is the same whatever state the list asked for |
| Propose | planner | judgment | The planner starts from the engine's groups and can assign smaller sets when the host exposes the full review prompt. Codex exposes only the first task through its spawn name, so tmb assigns that task's entire queue group at the start |
| Review | reviewer | judgment | One reviewer per group, started at once, with one `review_task=<id>` line per task in its group. It records a verdict for each task with `task_review`, at each task's own commit |

- **Example 1.** Three tasks wait for review: two change `src/billing/invoice.ts` and the third changes only `src/auth/login.ts`. `task_list` shows two groups, and the planner starts two reviewers at once.
- **Example 2.** Task A shares a file with B, and B with C, but A shares none with C. All three are one group.
- **Example 3.** A group's reviewer passes one task and fails the other. Each verdict is that task's own: the passed task goes on to its pull request, the failed one reopens.
- **Edge case 1.** git cannot read a task's commit. Its `changedFiles` is empty and it is a group of its own; `task_list` never fails over git.
- **Edge case 2.** A group run names the first task for its lifecycle and records its assigned task IDs at startup. A verdict can use that run only from the same host. A failed verdict can reopen a task without removing the other tasks from the assignment. Tasks queued later require their own assignment.
- **Edge case 3.** A task that renames a file counts both the old and the new path, so it shares a group with a task that edits the old one. `task_list` reads the changed files only when it lists tasks in review (`in_review` or `all`).
