# Workflow modes

The two review modes, agile and truest: how the mode is set and changed, and how each mode takes a done task through the review and the pull request to the base branch. The common git workflows tmb is to support, of which the two modes are two, are in [Workflows](#workflows). These are flows 3.9 and 3.10 in [FLOWS.md](FLOWS.md). A task's steps up to its close are in [3_TASKS.md](3_TASKS.md), and branches, worktrees and the push gate are in [3_GIT.md](3_GIT.md).

```mermaid
flowchart TD
    S["A task closes on its checks"] --> M{"The mode the task started in"}
    M -- agile --> A1["Fast-forward merged into the feature branch, no review of its own"]
    A1 --> A2["Topic done: one review of the whole branch"]
    A2 --> A3["One pull request per topic"]
    M -- truest --> T1["Waits in review at its commit"]
    T1 --> T2["One review of the task"]
    T2 --> T3["One pull request per task"]
    A3 --> H["Human merges"]
    T3 --> H
```

## The two modes

**The two modes differ in one thing: the unit of review.** Who merges is a separate question: the Human does, in both modes.

| | **Agile** (recommended; the Human chooses) | **Truest** |
|---|---|---|
| Reviewed | The whole feature branch, once | Each task |
| A task branch is cut from | The feature branch | The base branch |
| Reaches the base branch as | One pull request per topic | One pull request per task |
| A failed review | Fix tasks on the feature branch | The same task reopens |
| For | A feature built in many small tasks and judged as a whole | A change that stands alone, such as a bug fix |

**The gates are the same in both.** The engine opens a pull request only on a covered commit, and git refuses an uncovered push to the base branch ([Merge gate](#merge-gate)).

**The review itself is the same in both.** The planner starts the reviewer on a feature branch or on a task. The verdict is a pass or a fail on one exact commit, and the newest verdict on a commit decides. What the reviewer reads and judges is in [ROLES.md](../architecture/ROLES.md).

- **Example 1.** Agile: a topic's tasks each close on their checks and are fast-forward merged into the feature branch. The reviewer judges the branch once, and it reaches the base branch as one pull request.
- **Example 2.** Truest: a task's checks pass and it waits in review at its commit. Once it passes, it gets its own pull request.
- **Example 3.** The verdict is a pass. The planner reads it from the record, judges the design fit and asks for the pull request without being told.
- **Example 4.** A repo is truest. The planner cannot widen the unit: it reviews every task and batches none. Only a waiver, the Human's call, skips one.
- **Edge case.** The verdict is a fail. The planner sends the work back to its author without asking the Human.

## Workflows

**Planned (a local issue, not on GitHub yet; the Human, 2026-11-30): tmb supports the common git workflows, and agile and truest become two of them.** Each workflow is a preset: a fixed value on each axis below. The engine enforces the axes and never a workflow by name, so a preset behaves the same way every time, and a new one is one more row of data, not a code path.

| Axis | Values |
|---|---|
| Base branches | One (`main`); two, one where work lands (`develop`) and one for releases (`main`); `main` with environment branches downstream of it (`pre-production`, `production`); a branch of another repo (a fork's upstream) |
| What one branch holds | One task; one issue; one topic |
| When its pull request opens | When its unit is done; at its first commit, as a draft; on top of the branch below it, as a stack |
| Release branches | None; `release/*` and `hotfix/*`, each merged back into both bases; `release/x.y`, kept for fixes; promotion by merging into the next environment branch |
| Merge style | Squash; merge commit; rebase |
| Bringing the base in | Merge; rebase |

One pull request is one review, so what one branch holds is also the unit of review; it has no axis of its own. Release branches are an axis, beyond the list in the decision, because GitFlow, GitLab Flow and release branches differ mainly there.

| Preset | Base branches | One branch holds | Its pull request opens | Release branches | Merge style | Bringing the base in | Follows |
|---|---|---|---|---|---|---|---|
| **One per topic** (agile today, built) | The repo's base | One topic | When the topic is done | None | The Human's choice; squash recommended | Merge | tmb's own: a long-lived feature branch per topic |
| **One per task** (truest today, built) | The repo's base | One task | When the task's review passes | None | The Human's choice; squash recommended | Rebase | tmb's own |
| **GitHub Flow** | One, `main` | One issue | Early, as a draft; ready when the issue is done | None: `main` is always deployable | Merge commit | Merge | GitHub Docs, "GitHub flow" |
| **Trunk-based development** | One, the trunk | One task, on a branch that lives a day or two, or none: small commits straight to the trunk | When the short-lived branch is ready | Cut from the trunk when needed | Squash | Rebase | trunkbaseddevelopment.com |
| **GitFlow** | Two, `develop` and `main` | One feature | When the feature is done | `release/*` from `develop`, `hotfix/*` from `main`, each merged into both | Merge commit (`--no-ff`) | Merge | Vincent Driessen, "A successful Git branching model" (2010) |
| **GitLab Flow** | `main`, with environment branches downstream | One issue | When the issue is done | Promotion: `main` merged into each environment branch in turn | Merge commit | Merge | GitLab Docs, "GitLab Flow" |
| **Release branches** | One, `main` | One issue | When the issue is done | `release/x.y` cut from `main`; fixes land on `main` first and are cherry-picked onto it | Squash | Rebase | trunkbaseddevelopment.com, "Branch for release" |
| **Forking** | The upstream repo's base | One issue | When the issue is done, from the fork into the upstream | The upstream's | The upstream's | Merge, from the upstream | GitHub Docs, "Contributing to a project" through a fork |
| **Stacked pull requests** | One, `main` | One task, each branch cut from the one below | As each is done, on top of the one below; merged from the bottom up | None | Rebase | Rebase, the whole stack | Stacked diffs, as in Phabricator and Graphite |

Where a source allows more than one value, as GitHub Flow does for squash or a merge commit, the row names the default and the other is a setting.

- **Example 1.** A preset's axes can be changed later, through settings. tmb's own repo runs one per topic with two base branches: `dev` where work lands, `main` for releases.
- **Example 2.** A repo runs GitFlow. The planner starts `release/1.2` from `develop`, and its pull requests go into `main` and back into `develop`, because the preset says so; no GitFlow code decides it.
- **Example 3.** A repo runs one per topic. A parallel session works on one branch until its topic is done, then ships one pull request. The engine refuses a second open branch in that session, and a pull request before the topic is done unless the planner names the branch that needs its code.
- **Edge case.** A repo's history fits no preset. The planner recommends the nearest one and names the axis that differs ([The planner recommends the workflow](2_ONBOARD.md#the-planner-recommends-the-workflow)).

## Where the review mode is set

**A task takes its repo's mode, else the project's, and keeps it from its start.** Every flow in group 3 runs under the mode its task started in.

```mermaid
flowchart TD
    A["A task is about to start"] --> E{"Its repo is exempt, or not a repo?"}
    E -- yes --> EX["Refused: tmb does no work there"]
    E -- no --> R{"Its repo has its own mode?"}
    R -- yes --> RM["Use the repo's mode"]
    R -- no --> P{"A mode is set for the project?"}
    P -- yes --> PM["Use the project's mode"]
    P -- no --> X["Refused: the planner sets a mode first"]
    RM --> T["The task keeps that mode from its start"]
    PM --> T
```

- **The planner sets the mode at onboarding,** to the workflow it recommends from the repo, and tells the Human which and why ([2_ONBOARD.md](2_ONBOARD.md#the-planner-recommends-the-workflow)). The Human is asked nothing.
- **A change is the Human's.** The Human asks the planner to change it, or edits `.tmb/config.toml` ([PERMISSIONS.md](../architecture/PERMISSIONS.md)).
- **A repo that names no mode follows the workspace's,** and follows it when it changes ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **The mode lives in `.tmb/config.toml`,** and every change made through tmb is kept in the record as a setting change ([CONFIG.md](../architecture/CONFIG.md)).

- **Example 1.** The project's mode is agile and the repo names none. The task starts agile.
- **Example 2.** The workspace is agile and one repo names truest. A task in that repo starts truest.
- **Edge case.** No mode is set anywhere. No task starts until the Human chooses.

## Switching review modes

**The Human switches, the same way as the first choice. A change applies to tasks started after it.**

- **Example 1.** The Human changes the project's mode. Tasks started later use it, in every repo that names no mode of its own.
- **Example 2.** The Human changes one repo's mode. Tasks started later in that repo use it.
- **Edge case.** A task is in progress when the mode changes. It keeps the mode it started in and finishes under it.

## Agile mode

**One feature branch per topic, reviewed once.** Each task closes on its checks alone and is fast-forward merged into the branch locally. The checks replace the per-task review and CI run.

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
- **One pull request, when the topic is done.** The branch does not open one per issue or per stage. The reviewer may judge it mid-way, but the pull request waits for the end. It opens early only when another branch needs its code, and the planner decides that ([the planner role](../../prompts/roles/planner/ROLE.md)). Planned (a local issue, not on GitHub yet): the engine refuses a pull request before the topic is done.
- **The base branch is brought in before the review.** The planner asks the engine for it when the topic is done, and earlier whenever the base moved ([3_GIT.md](3_GIT.md#keeping-the-base-fresh)).
- **How it ends.** Merged, closed or abandoned ([Merge gate](#merge-gate)). tmb never deletes the branch.

- **Example 1.** A task closes. Its branch was cut from the feature branch's tip and is fast-forward merged back into it, so the next task builds on the last.
- **Example 2.** A request adds to an open branch's work. It becomes the next task on that branch. A new branch is only for separate work.
- **Example 3.** The Human tries the feature in the branch's own worktree. The engine cuts and moves the branch without checking it out, so the main folder never switches under a session.
- **Edge case.** In a multi-repo workspace, a feature branch belongs to one repo, and its tasks work in that repo. A milestone belongs to one repo too ([TRAJECTORY.md](../architecture/TRAJECTORY.md#milestones)), and can hold several topics. Feature names are unique in the record.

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
- **Edge case.** The backup push is never forced, and a failed push does not reopen the task. It is skipped when there is no remote, and while the branch's pull request is open.

### Feature branch review

**When the topic is done, one reviewer judges the whole branch, and its verdict is on one commit: the tip.**

```mermaid
flowchart TD
    A["Topic done"] --> B["Planner has the engine bring the base branch into the feature branch"]
    B -- "a conflict" --> BH["Nothing changes; settled in a task, or raised to the Human"]
    BH --> B
    B --> D["Planner starts the reviewer on the branch"]
    D --> E["Reviewer reads each task's group of commits against its spec"]
    E --> W["Then the whole diff, from where the branch leaves the base to its tip"]
    W --> F{"Verdict on the exact tip"}
    F -- "the branch moved meanwhile" --> E
    F -- fail --> H["Planner starts a task for each blocking finding"]
    H --> D
    F -- pass --> J["Planner judges the design fit"]
    J --> P["One pull request into the base branch"]
```

- **A group per task.** The branch's brief lists each done task's commits in the order they landed. The reviewer reads each group against its spec before it reads what the tasks break together.
- **Whole diff.** The review reads what the feature branch adds to the base branch.
- **Docs tasks are in the same review** ([3_TASKS.md](3_TASKS.md#docs-task)).
- **The planner judges the design fit once,** on the whole branch after the reviewer, not at each close. Each task is judged against the design doc its spec names, which `feature_brief` shows on that task's group; a task that names none is judged against the issue's decisions.

- **Example 1.** A later task undid an earlier task's change. That change is never reviewed.
- **Example 2.** A conflict was settled on the branch. The reviewer reads it in its settled form.
- **Example 3.** The branch does not hold the base. Nothing refuses the review; the brief says whether the branch holds the base, and that is how the planner and the reviewer know.
- **Edge case.** The branch moves while the reviewer reads. tmb takes a verdict only on the branch's current tip, so the reviewer reads again.

### Review state

**tmb keeps no review state per task.** An agile task is in progress, done or abandoned, and review is a fact about one commit: the feature branch's tip.

```mermaid
flowchart LR
    O["Open: tasks merge in"] -- "a pass or a waiver at the tip" --> C["Tip covered"]
    C -- "a new task merge or a merge of the base moves the tip" --> O
    O -- "a fail at the tip" --> O
    C -- "pull request step" --> PR["Pull request open"]
    C -- "pull request step, no remote" --> RD["Approved: waiting for a local merge"]
    PR -- merged --> M["Merged: final"]
    RD -- "the local base branch holds the work" --> M
    PR -- "closed without a merge" --> CL["Closed"]
    CL -- "a new task, or a new pull request" --> O
    O -- "abandoned with a reason" --> D["Abandoned: final"]
    CL -- "abandoned with a reason" --> D
```

- **Example 1.** The newest verdict on the tip is a pass, or the Human waived the review on it. The tip is covered.
- **Example 2.** A new commit lands on the branch. The moved tip is uncovered, and it needs a new pass or waiver before it reaches the pull request.
- **Example 3.** The verdict on the tip is a fail. The planner starts a task for each blocking finding, and the new tip is reviewed again.
- **Edge case.** The Human waives the tip, and a later verdict on it is a fail. The waiver is the Human's call, so the fail does not undo it.

### Merge gate

**The feature branch reaches the base branch only through one gated pull request.** The engine opens it only when a pass or a Human waiver covers the tip. A push straight to the base branch meets the push gate ([3_GIT.md](3_GIT.md#the-push-gate-at-gits-own-hook)).

```mermaid
flowchart TD
    A["Planner asks for the pull request"] --> B{"A pass or a Human waiver covers the tip?"}
    B -- no --> X["Refused: review the branch first"]
    B -- yes --> R{"The repo has a remote?"}
    R -- yes --> O{"A pull request is already open from the branch?"}
    O -- no --> N["Engine pushes the branch and opens one pull request"]
    O -- yes --> S["Engine pushes the covered tip to the same pull request"]
    R -- no --> RD["Branch recorded approved; the Human gets the command to merge it locally"]
    N --> M["Human merges"]
    S --> M
    RD --> M
```

- **Waivers.** A waiver is the Human's call ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). A waiver names one feature branch at its tip, so it covers one repo and nothing merged in later. The record keeps it as a waiver, and the commit's mark on GitHub says the review was waived.
- **What tmb does not gate.** A pull request the Human opens by hand, and the merge button. The commit's mark on GitHub stops a merge only when the Human makes it a required check ([3_GIT.md](3_GIT.md#beyond-the-local-hook)).
- **Merged is final.** The sync with the remote (trustmybot/tmb#70) reads the pull request's state and records its end. The session start, `feature_list`, `feature_drop` and the dashboard report it from the record without calling GitHub. With issue sync off nothing reads GitHub: a merge counts once the fetched base branch holds the commit, and a fetch that fails changes nothing. The session start names each pull request that ended since the previous planner session, and the local merges it records itself.
- **Abandoned is final.** The planner or the Human abandons a branch nobody will merge, with a reason. The branch is kept in git.

- **Example 1.** A pass covers the tip and no pull request is open. The engine pushes the branch and opens one pull request, and the Human merges it.
- **Example 2.** Nothing covers the tip. The engine refuses the pull request: the branch is reviewed first.
- **Edge case.** Abandoning is refused while a task on the branch is in progress or in review, and while its pull request is open. The Human closes the pull request first.

### New work on a branch whose pull request is open

**The branch takes more tasks. The engine holds its backup push until the new tip is covered, so it moves the pull request only to a reviewed tip.**

- **Example 1.** A check fails on the pull request, or a review comment asks for a fix. The fix is a task on the same branch.
- **Example 2.** New work builds on what the branch holds. The base branch does not hold that work yet, so a new branch could not build on it. The planner does not stop to ask. It says in its reply that the pull request grows.
- **Example 3.** The task is fast-forward merged, or the base is merged in. The new commits are not pushed, and the answer says so. They stay in the local branch until the new tip is passed or waived.
- **Edge case.** The new tip is covered. The pull request step pushes it to the same pull request and opens no second one.

**Planned (trustmybot/tmb#70).** Comments on an open pull request are brought into the record and sorted into tasks.

### A project with no remote

**Nothing is pushed and no pull request opens.** A close skips the backup push and says so. Once the tip is covered, the pull request step records the branch approved and gives the Human the command to merge it locally.

- **Example 1.** The Human merges with that command. Once the local base branch holds the tip, tmb records the branch as merged.
- **Example 2.** The Human squashes or rebases by hand. That also counts, when merging the branch into the base would change nothing. A branch with no commit of its own never counts.
- **Example 3.** An approved branch takes a fix task. The first one opens it again, and its new tip needs a new pass or waiver.
- **Edge case.** The base changed the same lines again after the merge, so tmb cannot tell. The branch stays approved until it is abandoned with a reason that says where the work went.

A truest task is recorded approved the same way ([3_GIT.md](3_GIT.md#rebasing-a-reviewed-task)).

### A closed feature branch taken up again

**A branch whose pull request closed without a merge is recorded as closed, and the planner's session start says so.** It can be taken up three ways:

| The Human or the planner | What tmb does |
|---|---|
| Asks for a new pull request | Opens it under the same rule: a pass or a waiver at its tip. A tip the earlier review covers needs no new review |
| Starts a task that names the branch | Opens the branch again for rework |
| Reopens the pull request on GitHub (the Human) | Records it and opens none. The record keeps the earlier pull request's link |

## Truest mode

**Every task is reviewed on its own.** There is no feature branch: every task is cut from the base branch and gets its own review and its own pull request.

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

The gates are the same as in agile mode ([Merge gate](#merge-gate)). Every failure path is in [3_TASKS.md](3_TASKS.md#retry-and-escalation).

The task stays in review, with its worktree, while its pull request is open, and closes when it merges: the sync with the remote (trustmybot/tmb#70) records the merge and who made it, and the task's worktree goes while its branch stays. With issue sync off, the task is done once the fetched base branch holds its commit. A fix reopens the same task on the same branch ([3_TASKS.md](3_TASKS.md#reopening-a-task)), and its new commit is reviewed or waived before `task_pr` pushes it to the same pull request. A pull request closed without a merge leaves the task in review. The session start names it at every start while it stays so, with its pull request, and it is taken up like [a closed feature branch](#a-closed-feature-branch-taken-up-again): a new pull request with `task_pr` once the task is reopened and its new commit reviewed, a reopen with `task_start`, or abandoning it with `task_drop`.

### The review queue

**Tasks waiting for review are reviewed in groups by the files they changed, one reviewer per group, in parallel** (trustmybot/tmb#442). Tasks that change the same files are read together, so a reviewer sees how they meet; groups that share no file cannot break each other, so their reviews run at once.

| Step | Owner | Method | What it guarantees |
|---|---|---|---|
| Group | engine | deterministic | `task_list` shows each task in review with `changedFiles`, the files its commit changed since its base commit, and `reviewGroup`. Tasks in review in one repo that share a changed file, directly or through another task in review, share a group. Groups are numbered from 1 by their oldest task, and the number is the same whatever state the list asked for |
| Propose | planner | judgment | The groups to review. The planner starts from the engine's groups and may split one that is too large to read in one run, saying why. It never joins two: tasks in different groups get their own reviewers, since a verdict finds its run through the task's group |
| Review | reviewer | judgment | One reviewer per group, started at once, with one `review_task=<id>` line per task in its group. It records a verdict for each task with `review_task`, at each task's own commit |

- **Example 1.** Three tasks wait for review: two change `src/billing/invoice.ts` and the third changes only `src/auth/login.ts`. `task_list` shows two groups, and the planner starts two reviewers at once.
- **Example 2.** Task A shares a file with B, and B with C, but A shares none with C. All three are one group.
- **Example 3.** A group's reviewer passes one task and fails the other. Each verdict is that task's own: the passed task goes on to its pull request, the failed one reopens.
- **Edge case 1.** git cannot read a task's commit. Its `changedFiles` is empty and it is a group of its own; `task_list` never fails over git.
- **Edge case 2.** A reviewer's start prompt that names two or more `review_task=<id>` lines is a group review. Its run names the first task, so it ends when that task ends, as a run on one task does. A verdict on another task in the group names that run: when no open run names the task, tmb takes this host's newest open reviewer run whose task is in the same review group, counting the run's own task even after a fail reopened it. A verdict on a task in no open run's group is refused.
- **Edge case 3.** A task that renames a file counts both the old and the new path, so it shares a group with a task that edits the old one. `task_list` reads the changed files only when it lists tasks in review (`in_review` or `all`).
