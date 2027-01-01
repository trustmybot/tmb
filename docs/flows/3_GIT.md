# Git workflow

Where the work sits in git at each step of a task, in time order: what the engine does there, what guards the base branch, and which repo a step belongs to in a multi-repo workspace. [FLOWS.md](FLOWS.md) shows the task chain this serves.

```mermaid
flowchart LR
    B["Engine cuts a branch from a fresh base"] --> W["Worker commits in the task's worktree"]
    W --> C["Close: the checks pass on the commit"]
    C --> R["Review: a pass, or the user's waiver"]
    R --> P["Planner or user opens the pull request on the covered commit"]
    P --> M["User merges the pull request"]
```

## Local is canonical, origin is downstream

**The local branch is the source of truth at every step. tmb sends work to origin only through a push the engine makes.**

- **Example 1.** A worker commits in its task's worktree. Nothing leaves the machine, so the user can inspect, rebase or drop anything before it reaches origin.
- **Example 2.** No worker or reviewer pushes. The engine cuts the branches and worktrees, fast-forward merges and pushes the backup, so each is recorded; the author only commits ([ENGINE.md](../architecture/ENGINE.md#containment)).
- **Edge case.** A project has no remote. Nothing is pushed, and the local branch is all there is ([3_WORKFLOW.md](3_WORKFLOW.md#a-project-with-no-remote)).

## tmb has no git guards

**tmb blocks no git command. It guards the base branch, at [the merge gate](3_WORKFLOW.md#merge-gate) and at [the push gate](#the-push-gate-at-gits-own-hook), and at the push gate it keeps a recorded feature branch from being rewritten.**

- **Example 1.** Someone commits directly. tmb does not block the commit.
- **Example 2.** tmb reads no shell command to find a commit, a merge, a checkout or a push. A list of every way to write a git command has no end.
- **Edge case.** A push to the base branch typed in an unusual shell form still meets the gate, because git itself runs the hook.

The other gates are in [ENGINE.md](../architecture/ENGINE.md#containment).

## Where the work sits at each stage

**Each actor has one place, and the main folder never changes branch.**

| Actor | Place |
|---|---|
| The user and the planner | The project's main folder, which stays on its branch for the whole task. The planner writes a docs task in that task's worktree. |
| A worker | Only the task's worktree, on the task's branch |
| Origin | The remote. The base branch is the branch pull requests merge into |

| Where | Idle | Task started | Worker committed | Task closed | Topic done | After the merge |
|---|---|---|---|---|---|---|
| **Main folder** | its branch | unchanged | unchanged | unchanged | unchanged | unchanged |
| **Task worktree** | none | on the task branch, cut from the feature branch's tip | commits advance the task branch | removed with the task branch | none | none |
| **Feature branch** | cut from the base branch | unchanged | unchanged | moved to the task's commit | base branch merged in where the review asks for it, then reviewed | kept; recorded as merged |
| **Origin** | base branch | same | same | feature branch pushed as a backup | reviewed tip pushed; one pull request | base branch advanced |

- **Example 1.** A task closes. The feature branch moves to the task's commit, the engine pushes the feature branch as a backup, until a pass or a waiver has covered a commit of it, and the main folder has not moved.
- **Edge case.** git lets a branch be checked out in only one worktree at a time. The task's worktree owns the task branch and the main folder stays where it is, so there is never a second checkout to reconcile.

Every case is in [3_WORKFLOW.md](3_WORKFLOW.md).

## Keeping the base fresh

**A branch's base is the base branch of the repository its pull request opens on, and the engine fetches it before it cuts a branch from it, so new work starts from the newest base.**

That repository is origin's. On a fork, where [`issue_remote`](../architecture/CONFIG.md) names another one, it is the upstream's: the git remote the setting names, or for an `owner/name` the remote with that host, owner and name. The same base is the one a branch takes in, is reviewed against, is compared with by `pr_tests` and is checked at by a dry run. The branch itself is still pushed to origin.

| What is cut | Cut from |
|---|---|
| A feature branch | The base, fetched first |
| A feature branch, when there is no origin, or, with no fork, origin lacks the base branch | The local base branch |
| A feature branch, when the fetch fails | What git last fetched of the base |
| Any branch on a fork whose upstream has no git remote or no fetched base branch | Nothing: the engine refuses and names what is missing |
| A task | The feature branch's tip |

- **Edge case 1.** A new branch never reuses a name. The engine refuses a feature branch whose name already exists.
- **Edge case 3.** The local base branch holds commits the base lacks, ahead of it or diverged from it. They are left out, since they would sit below the branch's base commit, outside every review, yet ride in its pull request. `feature_start` names how many there are, the first few short SHAs and subjects, and that the user pushes them through a reviewed branch if they are meant to land.

**When the base branch moves later, the feature branch merges it in, unless a merge queue on the base lets its review hold without it ([3_WORKFLOW.md](3_WORKFLOW.md#when-the-base-moved)).**

- **Example.** The planner merges the base branch into the feature branch before the review, with a merge queue only when tmb asks for it, with any git tool, and never rebases, since the branch is already pushed.
- **Edge case.** The merge conflicts. The planner aborts it and settles it in a task on the branch, or raises it to the user.

The code graph follows the branches; it comes from the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package ([its design](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md)).

## Starting a task

**Starting a task cuts its branch and adds its worktree in one step.**

- **Example 1.** The planner starts a task. The engine cuts the task branch from the feature branch's tip and adds the task's worktree on it.
- **Example 2.** Claude Code may start a worker in a worktree of its own making. When the worker first reads its brief there, the engine makes that folder the task's worktree, if it is clean and belongs to no other task. Otherwise the task keeps the worktree the engine cut ([ADAPTERS.md](../architecture/ADAPTERS.md)).
- **Example 3.** The new worktree links the repo's shared folders from the main folder, whichever made it, the engine or the host ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)).
- **Edge case.** git cannot add the worktree. Nothing is recorded, and the engine removes what was made.

## Closing a task

**There is no planner-side merge. A fast-forward merge moves the feature branch to the task's commit, and the close then removes the task's worktree and branch.**

- **Example 1.** Another task was merged first. The engine rebases the later task onto the new tip and runs every check again ([3_WORKFLOW.md](3_WORKFLOW.md#safe-close)).
- **Example 2.** The worktree holds uncommitted changes. The close keeps the worktree and its branch and names what holds them. The engine tries again at the planner's session start, with no task in progress.
- **Edge case.** The worktree holds only files git ignores. They go with the worktree.

What stays after a task is done or abandoned:

| Thing | Stays when |
|---|---|
| A task's worktree and its branch | The worktree holds uncommitted changes, untracked files git does not ignore, or a lock Claude Code set |
| An abandoned task's worktree | It holds uncommitted work |
| An abandoned task's branch | It holds commits |
| A feature branch | Always: tmb deletes no feature branch |

## The push gate at git's own hook

**The push gate guards the base branch, and keeps feature branches from being rewritten. It refuses a push to the base branch that brings a commit that neither a pass nor the user's waiver covers, a squash of covered work aside ([below](#what-the-gate-counts)), and a push that does not fast-forward a feature branch the record holds ([below](#a-feature-branch-is-never-rewritten)). Every other push is a backup and goes freely.** Review gates the merge, at [the pull request step](3_WORKFLOW.md#merge-gate).

git runs the repo's pre-push hook on every push and hands it the exact refs and commits. The gate reads no command text, so no shell form can hide a push from it. The hook runs inside the repo being pushed, so the policy is that repo's.

```mermaid
flowchart TD
    A["Any push, in any shell form, by an agent or by hand"] --> B["git runs the repo's pre-push hook with the refs it sends"]
    B --> C{"The project's record?"}
    C -- none --> N1["Allowed, and the hook says so in one line"]
    C -- "damaged or unreadable" --> X0["Denied"]
    C -- readable --> D{"Repo registered and not exempt?"}
    D -- no --> N2["Allowed: tmb has no policy for it"]
    D -- yes --> E{"A ref deletes the base branch?"}
    E -- yes --> X1["Denied"]
    E -- no --> G{"A ref pushes to the base branch?"}
    G -- no --> F{"A ref rewrites, or deletes while open, a recorded feature branch?"}
    F -- "yes, and it is not tmb's lease push after a reopen" --> X3["Denied"]
    F -- no --> OK1["Allowed: a feature branch's fast-forward, a task branch or the user's own branch is a backup"]
    G -- yes --> I{"Every commit it brings is held by a covered tip, or is a squash of one?"}
    I -- yes --> OK3["Allowed"]
    I -- no --> X2["Denied, naming the commits and the next step"]
```

- **Example 1.** The engine pushes a feature branch as a backup. It fast-forwards the branch and no ref goes to the base branch, so the gate allows it.
- **Example 2.** The user types a push to the base branch that brings a commit no covered tip holds. The gate denies it and names the commits and the next step.
- **Edge case.** The record file is there but empty. That counts as damaged, so the gate denies the push ([ENGINE.md](../architecture/ENGINE.md#gates-fail-closed)).

### A feature branch is never rewritten

**A push to a feature branch the repo's record holds must fast-forward it: the remote's old tip must be an ancestor of the new one. A force-push is refused, by an agent or by hand. One exception: tmb's own lease push after a squash-merge reopen.**

- **Example 1.** The user resets a feature branch and types `git push --force`. The new tip does not hold the tip the remote has, so the gate denies it and says to fetch, merge or put the commits on top, and push without forcing.
- **Example 2.** A reopen after a squash merge moved the branch to the base tip (`moved_to_base`), so its next push does not descend from the old round on the remote. The engine pushes it with a lease on that old tip. The gate allows it only when the remote's old tip is the one the reopen moved away from, and the new tip is the last one tmb made on the branch, both read from the record. A caller cannot claim the exception: no flag or environment variable grants it.
- **Example 3.** A lease push whose old tip is any other commit, such as one someone else pushed since, is denied.
- **Example 4.** Deleting a feature branch on the remote is denied while it is open, its pull request is open, or it is approved. A merged, closed or abandoned one's copy may be deleted; its rewrite is still denied, since a reopen carries the same branch on.
- **Edge case.** A branch the record does not hold as a feature branch, or one recorded in another repo, is not judged here. `--no-verify` skips the hook for this rule as for the others.

### What the gate counts

**A commit is covered when a pass or the user's waiver sits on that exact commit.** That commit is a feature branch's tip, or, from before every task went on a feature branch, a task's commit.

- **Example 1.** A pushed range holds a merge commit. The gate leaves it out: a merge commit brings no change of its own.
- **A squash by hand.** A commit whose tree is that of a clean merge of a covered commit into its parent brings only reviewed work, so it goes through. With any other change in it, or only part of the covered work, it is refused. It needs git 2.38 or later.
- **Example 2.** A local ref holds commits that never reached the remote. The gate counts as already there only what the remote says it holds.
- **Edge case.** No base branch is set. The gate judges no push.

### Whom the gate judges

**The gate judges every push to the base branch, the user's too, and records each refusal with who pushed.** Of the pushes it allows by its rules, the record keeps [when the newest was](../architecture/TRAJECTORY.md#allowed_gate_calls).

- **Example 1.** The engine pushes for an agent. A refusal names that agent. A push with no name is the user's.
- **Example 2.** The user pushes a branch other than the base. It goes freely, so the user's own branches need no waiver.
- **Edge case.** A push comes from a task's worktree. Linked worktrees share the hook, so the gate judges it as a push from the repo the worktree was cut from.

### The hook file

**Setup writes the hook, and it never replaces a hook that is another tool's.**

| Case | What tmb does |
|---|---|
| Setup writes its own hook | The hook names its project: setup writes the project's folder into it, relative to the repo's top, so the gate never searches for it |
| The hook is another tool's, as husky and lefthook write | tmb leaves it alone. The gate is off there, and setup, every session start and the health check say so until the gate is on or the repo is exempt |
| The user says yes to adding the gate | tmb adds one line first in that hook, so the gate sees every pushed ref before the rest runs. The line is safe to commit: it calls the program by name, does nothing where the program is not installed, and hands the same refs on |
| That hook is not written for a shell | tmb does not change it, and says how to call the gate by hand |
| The repo already holds a tmb project | Setup refuses a second one and says why: one repo holds one tmb project |
| tmb is removed | tmb deletes the hook it wrote, or takes out its one line. A hook that is not tmb's stays |

- **Example.** A project is one package of a monorepo, below the top where git runs the hook. The hook names the package's folder, relative to the repo's top.
- **Edge case.** A tool rewrites its hook on every install and drops tmb's line. The next session start says the gate is off again.

### Beyond the local hook

**A local hook can be skipped, so the gate also has a place on the server. It holds there only when the user requires it.**

- **Example 1.** Each verdict or waiver sets a commit status named tmb/review on that exact commit: success for a pass or a waiver, failure for a fail. The repo's branch protection can require it before a merge.
- **Example 2.** The protection settings are the user's. tmb says whether the base branch requires the mark and how to turn that on, and never changes the settings. The remote host is the last line of defence: tmb's hook does not replace the branch rules the user sets there.
- **Example 3.** tmb does not control what the user does by hand. A pull request the user opens, and the merge button, are the user's own. The mark stops such a merge only when it is a required check.
- **Example 4.** tmb sends the mark with the user's own GitHub command line, and only when origin is a GitHub repo. The mark is a convention among people who can write to the repo, not proof.
- **Edge case.** A mark could not be sent, as for a commit not pushed yet. tmb records that and sends it at the next review or waiver, or [with the push that brings the commit](#a-push-sends-the-mark-that-waited), or once the syncer reads a pull request whose head is that commit, or, with pull requests off in [`sync`](../architecture/CONFIG.md#sync), when `feature_list` runs after its push. It never fails the review.

The health check counts the commits on each base branch that went around tmb. It also finds a gate that was skipped from what the sync with the remote recorded (trustmybot/tmb#70): a pull request merged into a repo's base branch whose head commit holds no passing review and no waiver in the record. The health check names each one with its address and head commit, and the session start names it once, among the pull requests that ended since the last session. It reads the record only: no new row and no call to the remote.

#### A push sends the mark that waited

**When the push gate allows a push and a pushed tip's newest mark is not sent, the hook starts a process of its own that sends it, and the push goes on at once.** It works in every repo whose pre-push hook asks tmb, in a workspace too, with or without an open session. It covers only the pushed tips, because GitHub judges a pull request by its tip.

- **It waits for the push.** GitHub has the commit only once the push ends. While GitHub lacks it or cannot be reached (no network, a server error, a rate limit), the process tries again with growing pauses, for about two minutes. The two minutes start with the hook: when the push, or the rest of another tool's hook, takes longer, the mark is left unsent. A refusal, such as no permission, ends it at once. A mark it leaves waits for the other occasions.
- **The newest verdict lands last.** The process reads the commit's newest mark before each send and after it. When a newer one was recorded meanwhile, it sends that one too.
- **It never costs a push.** The process neither refuses, delays nor fails a push, and prints nothing on it. It writes what became of each mark to `.tmb/review-marks.log`.
- **Edge case.** No pushed tip has a waiting mark, the push is refused, or origin is not on GitHub: no process starts, and nobody asks GitHub. A push to another remote starts one all the same: it asks origin's repo, and leaves the mark when that lacks the commit.

#### With a merge queue

**On a base with a [merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue), GitHub tests a commit of its own, which holds the pull request on top of the base, and merges only once each required check passed there too.** tmb sets tmb/review on the pull request's commit, never on the queue's. So a repo that requires it needs a GitHub Actions job of that name for the queue:

```yaml
name: tmb/review in the merge queue
on: merge_group
jobs:
  tmb-review:
    name: tmb/review
    runs-on: ubuntu-latest
    steps:
      - run: echo "The pull request had its tmb/review before it entered the queue"
```

- **Why it is safe.** A pull request [enters the queue only once its own required checks passed](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-merge-queue), tmb/review among them. The job judges nothing again: it only reports that name on the queue's commit.
- **`merge_group` is its only event.** On any other, such as `pull_request`, the job would pass a pull request nobody reviewed.
- **Any source.** The rule that requires tmb/review must take it from any source: tmb sets it with the user's GitHub command line, and the job through GitHub Actions.
- **The project's own checks.** A required check that a GitHub Actions job reports needs [`merge_group` among its workflow's events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#merge_group). Without it the check never reports, and the pull request cannot merge.
- **Allow auto-merge.** The repo needs "Allow auto-merge" on, in its Settings, General, Pull Requests. `gh pr merge` queues a pull request through auto-merge, so with the setting off GitHub refuses it, even when every check passed.
- **What tmb does.** The health check reads the base's rules and workflow files and the repo's auto-merge setting on GitHub, warns of each of these with its fix, and changes neither. It sees a queue that a ruleset sets; GitHub's answer on classic branch protection does not name one.
- **Edge case.** No workflow file holds a required check, or the job's name comes from an expression, a matrix or a reusable workflow. The check may come from another app, or tmb cannot tell its name, so the health check says nothing of it. A workflow that only others call reports under its caller's name, so its job counts as no check of its own.

## When the base moves after the pull request is open

**An open pull request is never rebased, because that would rewrite what was pushed. Nothing is force-pushed: the push gate refuses a feature branch's force-push, and the one replacement it allows is tmb's lease push after a squash-merge reopen ([the rule](#a-feature-branch-is-never-rewritten)).**

```mermaid
flowchart TD
    A["The base moves while a pull request is open"] --> Q{"The review holds all the same?"}
    Q -- yes --> K["The pull request stays as it is"]
    Q -- no --> D["Planner merges the base into the local feature branch"]
    D -- conflict --> E["Merge aborted; settled in a task, or raised to the user"]
    D --> F["Kept local"]
    F --> G["The new tip is reviewed or waived"]
    G --> H["The planner or the user pushes it to the same pull request"]
```

- **With a merge queue on the base.** The pull request stays as it is while its review holds without the new base ([3_WORKFLOW.md](3_WORKFLOW.md#when-the-base-moved)).
- **Example.** The review does not hold. The planner merges the base into the local feature branch and does not push it yet. Once the new tip is reviewed or waived, pushing it updates the same pull request.

## Multi-repo workspaces

**A project is a set of repos sharing one record.** Its workspace is the folder where the user ran `tmb init`, and the record is kept there.

### Setup decides the workspace's shape

**The folder setup runs in decides the shape: one repo, or several repos that share one record.**

```mermaid
flowchart TD
    A["Setup runs in a folder"] --> B{"In a git work tree?"}
    B -- yes --> ONE["A workspace of one repo: the folder itself"]
    B -- no --> C{"Holds git repos, up to two folders down?"}
    C -- no --> GI["Setup makes the folder a git repo and says so"]
    GI --> ONE
    C -- yes --> WS["A multi-repo workspace: its repos share one record in that folder"]
    WS --> F{"Each repo found, and each top-level folder that holds none"}
    F -- "a repo, up to two folders down" --> R["Recorded with its own policy: base branch and checks"]
    F -- "a top-level folder with no repo" --> NR["Recorded as not a repo; left alone"]
    R --> EX{"Exempt?"}
    EX -- yes --> LA["Listed and left untouched"]
    EX -- no --> MG["Managed: push hook written, code graph indexed"]
```

- **Example 1.** Setup runs in a folder that holds no repo. Setup makes the folder a git repo and says so: a workspace of one repo.
- **Example 2.** Setup runs in a plain folder that holds git repos. They become a multi-repo workspace and share one record in that folder.
- **Edge case 1.** A workspace inside a git work tree is a project of one repo, even when it holds nested repos.

**A repo is a folder whose git folder is a real folder.**

- **Example.** A linked worktree or a submodule is never a repo, so setup does not take a task's worktree for one.
- **Edge case 2.** Setup does not look inside a repo it found, a dot-folder or a dependency folder.

**The record keeps the set of repos, so no later step scans or guesses.**

- **Example.** The user runs setup again. It adds what appeared and drops what is gone, with a line for each.

### The work names its repo

**tmb finds the repo a step belongs to from the work, never from the folder a session runs in.** A feature branch or a task records its repo.

- **Example 1.** The workspace has one managed repo. A start may leave the repo out.
- **Example 2.** The workspace has several managed repos. The engine refuses a start that names none, and lists them.
- **Example 3.** A task works in its feature branch's repo. Every later step runs there: the cut, the worktree, the checks, the fast-forward merge, the backup push and the pull request.
- **Edge case.** There is no default repo. A default would force one repo to be "the" repo, and it breaks as soon as a second joins. Recording the repo on the work lets sibling repos sit side by side.

### What is per repo, and what is shared

**Each repo has its own policy, origin, hook and code graph. The record is one.**

| Thing | Rule |
|---|---|
| Policy | Each repo has its own base branch and checks, taken from its own git at setup: origin's default branch, else the current branch. A policy set before is kept. The project-wide base branch and checks are not read in a multi-repo workspace ([CONFIG.md](../architecture/CONFIG.md)) |
| Origin | Each repo pushes to its own origin and opens pull requests on its own remote repo |
| The record | One. Task worktrees stay under the workspace, so a worker finds the shared record. Feature names are unique in the record. Issues live in the record, each naming its repo |
| The gate | Setup writes the pre-push hook into every managed repo. The hook names the workspace's folder: the gate reads the record there and judges the push against that repo's base branch |
| The code graph | One per repo, built from its own base branch, with paths relative to that repo |

- **Example 1.** A push comes from a repo the record does not register, or registers as exempt. The gate allows it without judging it, and [a gate decision](../architecture/TRAJECTORY.md#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason) says why. The same holds for a push where no base branch is set.
- **Edge case.** A repo cannot be indexed yet. It says why, and the other repos go on.

### A repo can be exempt

- **Example.** A repo holds fixtures that never ship, and tmb does no work in it. The user marks it exempt: it is listed in the record and left untouched, with no task, no hook, no code graph and no push gate.
