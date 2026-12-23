# Agent task handling

Flows 3.1 and 3.5 of [FLOWS.md](FLOWS.md): a task from the Human's ask to the merge, how it fails, its states and how to debug a stuck one. The review and the pull request are in [3_WORKFLOW.md](3_WORKFLOW.md). Branches, worktrees and the push gate are in [3_GIT.md](3_GIT.md).

```mermaid
flowchart LR
    A["Human asks"] --> B["Planner: issue and spec"]
    B --> C["Engine starts the task"]
    C --> D["Author works, unwatched"]
    D --> E["Gate: checks at close"]
    E --> F["Gate: the review"]
    F --> G["Gate: the merge"]
    G --> H["Human merges"]
    E -. fails .-> X["Back to its owner"]
    F -. fails .-> X
    G -. fails .-> X
```

tmb checks the outcome at these three gates and watches no step in between ([PRINCIPLES.md](../architecture/PRINCIPLES.md), [ENGINE.md](../architecture/ENGINE.md#containment)). What each step leaves in the record is in [TRAJECTORY.md](../architecture/TRAJECTORY.md).

## Units of work

**A task is one change that one agent can finish in one run.** Tasks belong to an issue, and issues can be grouped into a milestone.

| Unit | What it is |
|---|---|
| **Issue** | One goal of the Human's, with the notes and decisions that shaped it |
| **Task** | One change, with a spec: the intent, the files it may touch, the checks that must pass and the success criteria |
| **Milestone** | A group of issues the Human wants to ship together, such as a first usable build. It can hold several topics |
| **Topic** | A body of related work one planner session carries from start to end, on one feature branch, reviewed and merged as one pull request |

- **Example 1.** The Human asks for a light and a dark theme. That goal is one issue. The planner splits it into three tasks: the colour tokens, the toggle, and saving the choice.
- **Example 2.** A task is one of two kinds. A worker implements a **code task** ([3.1](#31-task)). The planner writes a **docs task**, a docs or prompts change, itself ([Docs task](#docs-task)). Both end in the same review, merge gate and retry paths.
- **Edge case.** The branching strategy decides where a task's review happens, and a task keeps the one it was started under ([3_WORKFLOW.md](3_WORKFLOW.md)).

## Quality layers

**Each step owns one level of quality and hands the next a ready state. No step redoes another step's check** ([PRINCIPLES.md](../architecture/PRINCIPLES.md), [ROLES.md](../architecture/ROLES.md)). A step's method is deterministic, done by the engine, or judgment, made by a role.

```mermaid
flowchart LR
    H["Human: intent"] --> P["Planner: spec and design fit"]
    P --> W["Author: functionality<br/>gate: checks at close"]
    W --> R["Reviewer: the diff<br/>gate: the review"]
    R --> G["Engine: the pull request<br/>gate: the merge"]
    G --> CI["CI confirms, it does not discover"]
```

- **Example 1.** A check fails at close. It goes back to the author.
- **Example 2.** The reviewer records a finding. It goes back to the author. A design misfit goes back to the planner's spec.
- **Edge case.** A later step or CI catches a cheap check. That is a leak, and it points upstream: the fix is to move the check into the step that owns it. A leak rate per step as the health metric is Planned (a follow-up of trustmybot/tmb#439): it needs a record of which step caught what, which tmb does not keep yet.

### Guarding against special-cased code

**An author can make a check pass by hardcoding a value or adding a branch that only serves the test, instead of writing the general solution. A line in a prompt does not stop that, so each of the three layers above guards against it in its own way.**

| Layer | Owner | Method | What it guards |
|---|---|---|---|
| Spec | planner | judgment | The spec names the general rule the change implements, and the one place each of the rule's values lives: a setting, a named constant or a data file |
| Checks at close | the repo's checks, run by the engine | deterministic | The repo's own lint catches magic numbers and repeated literals, where the planner recommended turning those rules on at onboarding ([2_ONBOARD.md](2_ONBOARD.md#the-repos-checks)). The close reports a commit that changes code and also changes lines its existing tests already had |
| Review | reviewer | judgment | The diff, judged against the spec's rule: a value hardcoded where the rule says it lives elsewhere, or a branch that only a test reaches, is a blocking finding. The reviewer also lists, with git, the existing test lines each task's commit changed alongside code, the same evidence the close reports |

- **Example 1.** The spec says "free shipping starts at the threshold in the shipping settings". The worker writes `if (total > 50)`. The repo's lint flags the magic number, and the close is refused.
- **Example 2.** A worker changes the price code and also edits `expect(price).toBe(90)` to `toBe(95)` in an existing test. The close passes its checks but reports the test change. The reviewer judges whether the spec asked for the new value.
- **Example 3.** A worker adds `if (name === "fixture-a") return 3`. No lint can tell that only a test reaches that branch, so the reviewer finds it and blocks.
- **Edge case 1.** A worker only adds new tests to an existing test file. The close does not report it: new lines change no value the test expected before.
- **Edge case 2.** The repo has no linter, or the Human turns down the rules. The checks layer then has only the close's report, and the review carries the rest.

Product acceptance is the planner's (trustmybot/tmb#306, [PRINCIPLES.md](../architecture/PRINCIPLES.md#4-one-owner-per-check)): it names each outcome's evidence before work starts and checks it before the pull request, reusing the evidence the tasks recorded. It also runs a risk check at planning, after a close and at acceptance, and routes a system review only when the risk calls for one ([FLOWS.md](FLOWS.md#31-task)). Still open, for the Human: what keeps a worker from changing an acceptance test it did not write. That needs a step the task flow does not have yet.

## 3.1 Task

**Any change that touches code is a code task. The planner plans and judges, a worker implements, the reviewer reviews and the Human merges.** The engine does every branch, worktree, merge and push step; the author only commits ([ENGINE.md](../architecture/ENGINE.md#containment)).

| Step | Owner | Method | What it guarantees and hands over |
|---|---|---|---|
| Ask | Human | judgment | Intent. When it is vague, the Human and the planner pin it down |
| Record the goal | planner | judgment | An issue titled in the Human's words, saved before any planning, with open questions as a note |
| Spec | planner | judgment | Scoped from the code graph, not by reading files: what to change and why, the files, the checks, and success criteria a check can prove. The planner names the task's kind, and the design doc the task implements, from the docs the record holds. The worker reads that doc in `task_brief`, the reviewer in `task_brief` or `feature_brief`'s groups, and the planner judges design fit against it |
| Start the task | engine | deterministic | The task's branch and worktree ([3_GIT.md](3_GIT.md#starting-a-task)) and its brief. Refused until the branching strategy is set. The engine names the tasks in progress that share a file, as information |
| Start the worker | host, checked by the gate | deterministic | A worker starts only on a task in progress whose worktree is ready. The start is recorded as a run |
| Implement | worker | judgment | The spec exactly, in the task's worktree. No edit or command is checked on the way |
| Close | engine | deterministic | The task's and the repo's checks pass on the committed work, or the close is refused and names what failed |
| Fast-forward merge, review, design fit, pull request, merge | by branching strategy | | [3_WORKFLOW.md](3_WORKFLOW.md) |

**A close refuses only on its checks, its commit, a clash and a defect on a doc line it wrote.**

- **Example 1.** A check fails. The close is refused and names the check.
- **Example 2.** The worktree holds uncommitted work, or the task has no commit past where it was cut. The close is refused.
- **Example 3.** The fast-forward merge conflicts ([3_WORKFLOW.md](3_WORKFLOW.md#safe-close)), or a docs task's commit holds a file that is not a docs type ([Docs task](#docs-task)). The close is refused.
- **Example 4.** The commit adds or changes a line of a doc or prompt page, and the rules scan's mechanical checks find a defect on that line: a retired name, a missing path, an unknown tool name, a Planned mark on a closed issue, or a count its list misses. The close is refused, for a task of any kind and whatever the branching strategy, and names each finding's type, subject, page and line and detail. The worker fixes the line, or, when the line is right as written, adds `<!-- doc-review-ignore: retired_name -->` to it, naming the finding's type (several comma-separated). The review reads the commit through git, with the vocabulary committed at docs/models/vocabulary.md, or none when that file is absent or its table does not parse, so a malformed vocabulary never refuses the close. An unknown tool name is raised only on prompt and skill pages (`prompts/**`, `**/SKILL.md`, `**/ROLE.md`, `**/references/**`), since a project's own names elsewhere share tmb's generic tool prefixes; a requested `rules_scan` still checks every page. It is one in-process call of the scan's code, starting no agent and calling no model, and a change that touches no doc or prompt page is not scanned. A defect on a line the commit did not add or change does not refuse the close.
- **Edge case.** A refused close changes nothing. The task stays in progress, and the feature branch and the worktree stay as they were.

### Who closes a task

**A code task's worker closes it, and the planner closes its own docs task. The planner may also close any task, with a reason, and the record names who closed each one.** The reason is kept as a note on the task's issue, so no recovery is silent. Who may close is in [PERMISSIONS.md](../architecture/PERMISSIONS.md#6-every-close-is-signed).

- **Example 1.** A worker closes its task. Nothing more is asked, and the record names the worker.
- **Example 2.** A worker's run ended with its work committed but the task in progress. The planner closes it with the reason "its worker ended before closing", and the issue shows that note.
- **Edge case 1.** The planner closes a worker's task with no reason. The close is refused and says to pass one; the task stays in progress.

**A worker closes only the task it was started for.** The host's tool gate holds this, because only the host knows the folder a worker calls from; the engine's own close sees role, host and session, which parallel workers share. A worker's `task_close` from inside the worktree of another task in progress is denied, and the reason names that task and its worktree. Paths are compared with symlinks resolved, and a worktree holds only the folders under it, not a sibling whose name starts the same. `task_brief` is never denied, and a denied close adopts no worktree.

- **Example 1.** Two workers run at once. The worker in task B's worktree calls `task_close` for task A. The gate denies it, naming task B; task A stays in progress.
- **Example 2.** A worker closes its own task from its worktree, or from a folder inside it. The close goes on.
- **Edge case 2.** A close from a folder in no task's worktree, such as the main folder, cannot be told apart, so it goes on. A call to tmb's MCP server that does not pass through the host's hook is not caught either.

**Checks never fail open.**

- **Example 1.** A check could not run. It is recorded as not run, with the reason, and the task stays in progress.
- **Edge case 3.** A task with no checks never closes.

**A close reports three things without refusing.**

- **Example 1.** The commit changes a file the spec does not list. The close names the file and the spec stays as written. The planner or the reviewer checks those names with git.
- **Example 2.** A file in the main folder changed since the task started. The close lists each one with the command that puts it back, and the planner raises the list to the Human.
- **Example 3.** The commit changes a file that is not a test and also removes or changes lines in a test file that existed when the task started. The close names each such test file, for the reviewer to judge against the spec ([Guarding against special-cased code](#guarding-against-special-cased-code)). Test files are known by the code graph's test-path convention. Lines only added to a test, a new test file, or a commit that changes only tests are not reported.
- **Edge case 4.** Any file that is not a test counts as code, docs included: a commit that edits a doc and an existing test line is reported.
- **Edge case 5.** A test file renamed in the commit counts as deleted, so it is reported.
- **Edge case 6.** tmb puts nothing back in the main folder, because the change may be the Human's own.

**Two tasks may change the same file. There is no lock.**

- **Example 1.** A task starts while another task in progress lists the same file. The engine names that task, as information, and starts the new one.
- **Edge case 7.** Both tasks change the file. git settles it at the fast-forward merge, and a clash holds back the later task's close.

**The issue closes itself.** It closes once it has a task, none is in progress, in review, approved or failed, and every done task's commit is on the base branch: a task branch's pull request merged, or it went done `merged_locally` or `base_holds_change` (the base branch already held its change); a feature-branch task's feature branch merged. tmb checks after each move that can finish the work: a task going done by a merge, a feature branch merging, and a task abandoned. The record names tmb, and a mirrored issue closes on the remote first; a remote that refuses or fails the close leaves the issue open and never fails the move. Where no remote writer is at hand, as when the syncer records a merge, a mirrored issue stays open for the remote to close.

- **Its status follows the work.** A task's start moves the issue to In progress, the pull request to In review, and the close to Done; when every task is abandoned it returns to Backlog ([ISSUES.md](../architecture/ISSUES.md#an-issues-status)). This is the issue's status, not a task's state.
- **Edge case.** An issue with no task never closes itself, and abandoned tasks do not count: an issue whose tasks are all abandoned stays open.

**A close reports three more things, and still refuses none of them (trustmybot/tmb#439).**

- **Example 1.** The repo has a CHANGELOG.md at its root, and a code task's commit changes code without touching it. The close says the changelog was not updated. A repo with no changelog file gets no line.
- **Example 2.** The commit deletes or renames a file, and a Markdown file the commit did not change still names the old path. The close names that doc and the path, found by plain text search.
- **Example 3.** The commit changes or removes a symbol that a file outside the commit calls. From the code graph at the task's commit, the close lists each such symbol with its callers' files and their covering tests, capped with a count. The reviewer judges whether a caller breaks; the graph cannot prove it, so the close does not claim it.
- **Edge case.** The code graph has no index for the repo. The callers line says it could not tell, and why.
- **Edge case.** Reading the code graph takes longer than 30 seconds, as when its layers must be built first. The callers line says the graph took too long, and the close goes on; the read left behind still closes the graph it opened. The 30 seconds hold once the graph is parsed: the parse itself runs without a pause the limit can act at, so a cold parse of a large repo can still hold the close past them.

**Planned (a follow-up of trustmybot/tmb#439):** a leak check and a probe for each open finding at close. Both need a record of findings and of the step that caught each, which tmb does not keep yet.

## Docs task

**A docs task changes docs or prompts and changes no behaviour. The planner writes it, in the worker's place, through 3.1's steps.** These steps differ:

| Step | Owner | What differs |
|---|---|---|
| Name the kind | planner | The planner judges whether a change is docs. A project declares no list of docs paths: such a list is wrong for the next project and the next file |
| Author | planner | The planner writes in the task's worktree. No edit is refused on the way |
| Close | engine | 3.1's checks, plus a check by file type: only prose, data and image types on a fixed list, and files with no extension such as a licence, may change. A type the list does not name counts as code. tmb does not read the file to guess. The list is in the [reference](../reference/README.md#what-a-docs-task-may-change) |
| Review | reviewer | Seen in the same review as the code tasks. The engine cannot tell whether a config or data change alters behaviour; a docs task that did is a blocking finding |

- **Example 1.** A check fails at close. The task stays in progress: the planner fixes and closes again.
- **Example 2.** The commit touches a file that is not a docs type. The close is refused and names the file. The code part becomes a code task for a worker.
- **Example 3.** The reviewer finds the docs task changed behaviour. That is a blocking finding: that part is redone as a code task.
- **Edge case.** A merge conflict, a rebase conflict, or a failing check after a rebase goes as for a code task ([Retry and escalation](#retry-and-escalation)).

**Planned (trustmybot/tmb#495): the doc-review skill.** The author's self-check and the reviewer's matching checklist.

## Review and the gates

**After the close, a task of either kind passes two more gates: the review and the merge gate. A commit reaches the base branch only when a pass or a Human waiver covers it.** Each has its own page.

| Gate | Rule | Every case |
|---|---|---|
| The review | The reviewer records a verdict on one exact commit: the feature branch's tip on a feature branch, the task's commit with one branch per task | [3_WORKFLOW.md](3_WORKFLOW.md) |
| The merge gate | The engine opens the pull request only when a pass or a Human waiver covers that commit | [3_WORKFLOW.md](3_WORKFLOW.md#merge-gate) |
| The push gate | git's pre-push hook refuses a push to the base branch that brings a commit no pass or waiver covers. Every other push is a backup | [3_GIT.md](3_GIT.md#the-push-gate-at-gits-own-hook) |

- **Example 1.** On a feature branch the reviewer passes the feature branch's tip. The engine opens the pull request for that commit.
- **Example 2.** With one branch per task the reviewer's verdict is on the task's own commit.
- **Example 3.** The engine pushes a feature branch after a fast-forward merge. That is a backup, and no gate judges it.
- **Edge case.** Someone pushes a commit that no pass or waiver covers straight to the base branch. git's pre-push hook refuses the push.

## Retry and escalation

**A failure goes back to its owner. Nothing waits for a timer: tmb runs only when something calls it.**

- **Example 1.** A check fails at close. The close is refused and names the check. The worker fixes and closes again.
- **Example 2.** A feature branch fails its review. The planner starts one fix task per root cause, naming each blocking finding it covers, and the new tip is reviewed again.
- **Example 3.** The approach is wrong. The planner abandons the task with a reason, on its own call or on the Human's ask, and a new task names the one it replaces.
- **Edge case.** A run started and never ended. No timer ends it. Once it is past its role's usual time, the next session start and the health check name it with a judgment, and the planner decides ([Debugging a stuck task](#debugging-a-stuck-task)).

**Nothing waits on the Human** except what the Human decides: a waiver, the branching strategy, the merge, lifting a freeze, and a change of intent or scope.

**Rework is bounded** (trustmybot/tmb#400). The number of runs alone never blocks a run; two fails since the last pass do, until the cause is recorded. With one branch per task, the worker gate counts the task's fail reviews since its newest pass. At two, no worker starts on the task until the planner records the root cause as a decision on the task's issue, newer than the latest fail. A pass resets the count. On a feature branch each fix is a new task, so the rule never fires there.

Every failure and its path, in the order a task meets them:

| Cause | Path |
|---|---|
| A worker start names no task in progress | The start is denied, with what would be allowed; the gate decision is recorded |
| The host fails to make the worker | The run ends as stopped, in the record |
| Worker runs out of turns | The brief lists the commits since the base, so the next run resumes. **Planned (trustmybot/tmb#438):** it commits its work so far in its worktree and hands back, and its run ends `max_turns`. This waits on a Claude Code signal: a subagent that hits its turn limit gets no SubagentStop and no stop reason; until then the next start on the task, or its close, ends the run |
| Broken environment or contradictory spec | The worker stops and marks the task failed with `task_close`, naming the cause and what failed; no check runs and the worktree stays. The planner abandons it with `task_abandon`, or reopens it, with a new spec when the spec was wrong ([Reopening a task](#reopening-a-task)) |
| A check fails at close | The close is refused and names the check, and the failing check run is recorded. The task stays in progress; the worker fixes and closes again |
| Uncommitted work at close | The close is refused and names the files; then as for a failed check |
| A doc line the commit wrote has a mechanical defect | The close is refused and names each finding by type, subject, page:line and detail, before any check runs. The worker fixes the line, or adds the doc-review-ignore comment when the line is right ([3.1 Task](#31-task)) |
| Merge or rebase conflict | The step is undone and names the files; the task stays in progress until settled |
| Review fail, one branch per task | The review is recorded with its blocking findings and the task reopens in the same worktree. A worker reworks it and closes again for a new review |
| Review fail, feature branch | The planner starts one fix task per root cause on the branch, naming each blocking finding it covers; the new tip is reviewed again |
| Two review fails since the last pass, one branch per task | The worker gate denies the start, naming the count; the gate decision is recorded (trustmybot/tmb#400). No worker starts on the task until the planner records the root cause as a decision on its issue, newer than the latest fail |
| Base branch moved under a feature branch | The planner brings it in with `feature_update` before the review. A review or a pull request on a tip that lacks the base is refused. A conflict changes nothing and is settled in a task |
| Checks fail after a task branch's rebase | The rebase is undone and the task is in progress again; the worker fixes and closes again |
| Rebased task commit whose change differs | The task stays in review: one new review of the rebased commit |
| A push to the base branch carries a commit no pass or waiver covers | git refuses the push; the gate decision is recorded |
| A check or a comment fails an open pull request | Either way the start names [its cause](#why-a-task-is-rework). Feature branch: the planner starts fix tasks on the branch. One branch per task: the planner reopens the same task on its branch ([Reopening a task](#reopening-a-task)), and `task_pr` updates the same pull request once the new commit is reviewed or waived. The syncer brings the comments in onto the pull request, and the session start names each new one with its feature branch for the planner to sort ([3.5](#35-pull-request-comment-triage)) |
| Pull request closed without a merge | The branch is recorded as closed and named at session start; a new pull request or a rework task reopens it. One branch per task: the task stays in review and is named at every session start; a new `task_pr` while its commit is still covered by a pass or a waiver, otherwise a reopen, rework or abandoning it takes it up |
| Task branch's pull request merged during rework | The task was reopened, or its new commit never reached the pull request, when the pull request merged, so the merge does not make it done. A task on its own branch in progress, in review or failed whose merged pull request does not hold its current commit stays so and is named at every session start: carry its work into a new task, or abandon it with `task_abandon` |
| Work merged outside the flow | The push gate refuses an uncovered push to the base branch. A merge the Human makes by hand on GitHub is the Human's own. When the syncer records the merge, or with issue sync off the fetched base branch holds the feature's tip, each task on the merged branch that is still in progress or in review and whose commit the merge holds goes done: with cause `merged_unreviewed`, the bypass, when no gate's pass or waiver covered that commit, and `merged` when one did. A reviewed feature branch or task merged by a pull request the record does not hold moves once the base branch holds its work ([Merge gate](3_WORKFLOW.md#merge-gate)). A task on its own branch whose merged pull request holds its current commit with no pass or waiver goes done `merged_unreviewed` too. A task the merge left in progress, in review, approved or failed stays so and is named at every session start under its merged feature branch: carry its work into a task on a new feature branch, or abandon it with `task_abandon` |
| Design drift | The planner reopens the task with a new spec, and the old spec stays in the record ([Reopening a task](#reopening-a-task)), or abandons the task and replaces it |
| Wrong approach, or nobody will finish | The planner abandons the task with a reason, on its own call or on the Human's ask; a new task names the one it replaces |
| Nobody will merge the feature branch | The branch is abandoned with a reason and kept in git |
| A run started and never ended | Past its role's usual time, named with a judgment at the next session start and by the health check; the planner decides ([Debugging a stuck task](#debugging-a-stuck-task)) |

## 3.5 Pull request comment triage

**Each comment on a pull request is stored once, on the pull request: a comment on the conversation and a review comment on a line of the change alike. The planner turns it into a fix task, unless it would change the issue's intent or scope: then the planner asks the Human.**

```mermaid
flowchart TD
    A["Trigger: sync with the remote, or the Human points at the pull request"] --> B["Each comment stored once on the pull request"]
    B --> N["Session start names each new comment with its pull request and feature branch"]
    N --> C{"Would it change the issue's intent or scope?"}
    C -- yes --> D["Recorded on the issue: the planner asks the Human"]
    C -- no --> E["Grouped into fix tasks through 3.1, on the same branch"]
    E --> F["New tip reviewed or waived, then the same pull request is updated"]
```

- **Example 1.** A comment changes neither intent nor scope. It is grouped with others into fix tasks on the same branch. The new tip is reviewed or waived, and then the same pull request is updated.
- **Example 2.** A comment would change the issue's scope. It is recorded on the issue and the planner asks the Human. Intent stays the Human's.
- **Example 3.** The comments are fetched a second time. The repo-wide comment lists keep each comment once by its remote id: a comment seen again, edited or not, updates its own row and never makes a second one.
- **Edge case.** A comment's pull request is not in the record yet, as when the pull request list was cut short. The comment is put under no issue; the comment lists keep their place, so the next poll reads it again and stores it once the pull request is held.

## Task lifecycle

**Every task of both kinds moves through one state machine. Each move is added to the record as an event, the current state is derived from the events, and the engine is the only writer.**

```mermaid
stateDiagram-v2
    [*] --> in_progress: the planner starts the task
    in_progress --> done: feature branch, checks pass and the task is fast-forward merged
    in_progress --> done: a merge holds its commit, merged or merged_unreviewed
    in_progress --> in_progress: reopened with a new spec
    in_progress --> in_review: own branch, checks pass
    in_review --> in_progress: review fails, the rebase conflicts or fails its checks, or its pull request needs a fix
    in_review --> done: its pull request merged
    in_review --> done: the base branch already holds the change
    in_review --> approved: pass or waiver, repo has no remote
    approved --> done: the local base branch holds the work
    in_progress --> abandoned: abandoned with a reason
    in_review --> abandoned: abandoned with a reason
    approved --> abandoned: abandoned with a reason
    in_progress --> failed: the worker stops on a broken environment or a contradictory spec
    failed --> in_progress: the planner reopens it
    failed --> abandoned: abandoned with a reason, or with its feature branch
    done --> [*]
    abandoned --> [*]
```

| State | Means |
|---|---|
| in_progress | Work may be done on it. The task's runs say whether an agent is on it. A stuck task stays in progress until the planner resumes or abandons it |
| in_review | A task on its own branch whose checks passed: waiting at its commit for the review, then with its pull request open. The newest review of the commit says where it stands |
| approved | Covered by a pass or a waiver in a repo with no remote, waiting for the Human's local merge |
| done | Final. A feature-branch task is fast-forward merged, with its mode recorded; the review or waiver is on the feature branch. A task branch's pull request merged |
| abandoned | Final, with a reason in `abandon_reason`. The task that replaces it names it |
| failed | Its worker marked it failed on a broken environment or a contradictory spec ([Retry and escalation](#retry-and-escalation)). Not final: the planner reopens it or abandons it, and abandoning its feature branch abandons it too |

A record from before schema version 31 named these states `open`, `closed`, `ready` and `dropped`, and the reason `drop_reason`; the upgrade renames the stored values, and an old event reads with the new names.

A task on its own branch stays in review while its pull request is open, with its worktree, and a fix reopens the same task on the same branch. The sync with the remote closes it when its pull request merges and names who merged it; with issue sync off, it is done once the fetched base branch holds its commit.

**Done and abandoned are final.**

- **Example 1.** Done feature-branch work needs rework. The rework is a new fix task on the feature branch.
- **Example 2.** A task is abandoned. Its work reaches no branch. A new task can name the abandoned task it replaces, so a chain of retries reads as one line.
- **Edge case 1.** Abandoning keeps what holds work ([3_GIT.md](3_GIT.md#closing-a-task)).

**Review is the default, and a waiver is the Human's call.** Only the Human waives, on a terminal; tmb refuses an agent's waiver ([PERMISSIONS.md](../architecture/PERMISSIONS.md#3-the-planner-takes-the-humans-steps-only-when-asked)).

- **Example 1.** A task on its own branch is in review. It keeps its worktree. Only a reviewer run records the verdict, and only on the task's current commit.
- **Example 2.** A feature-branch task closes unreviewed. Its review state is on the feature branch, not the task ([3_WORKFLOW.md](3_WORKFLOW.md#review-state)).
- **Example 3.** The Human waives a review. A waiver is given per task on its own branch or per feature branch, with a reason, on a terminal with a typed yes. It counts as a pass on the current commit and is kept in the record as a waiver. An agent's waiver is refused, even on the Human's ask.
- **Edge case 2.** The repo has no remote, so the reviewed task is approved. The Human merges locally with the command tmb gives, and tmb then counts the work as merged ([3_WORKFLOW.md](3_WORKFLOW.md#a-project-with-no-remote)). An approved task the Human will not merge is abandoned.

**Auditing is a join.** A task's story is its events in order, joined with its runs, check runs and reviews.

- **Example.** A task went from in_review back to in_progress. Its events give the move, and the review joined to it gives the blocking findings.

**Each move names its cause.**

- Each move names a cause from a fixed list ([ENUMS.md](../contributing/ENUMS.md#task-move-causes)) and the record it rests on, and the record refuses a move without it.
- A move the planner takes by hand, a reopen or an abandon, carries a note saying why, so no bypass is silent.

**Closing an issue with open work:**

- Closing an issue in tmb is refused while a task on it is in progress, in review, approved or failed, and the refusal names those tasks: abandon them with `task_abandon` or finish them first. `feature_abandon` has its own rule ([3_WORKFLOW.md](3_WORKFLOW.md#merge-gate)). A close on GitHub cannot be refused, so it leaves the tasks as they are.
  - **Example.** An issue has one task in review. Closing it in tmb is refused and names the task; once its pull request merges, the close goes through.
  - **Edge case.** The issue is closed on GitHub while its task is in progress. The task stays in progress, and every session start lists it under the closed issue, with the way out: finish it, or abandon it with `task_abandon`.

**A freeze stops the work until the Human lifts it** (trustmybot/tmb#64). The Human types `tmb freeze --reason <text>` on a terminal, and `tmb unfreeze` to lift it; no agent can freeze. Reads stay allowed.

- **Refused while frozen:** every agent start whose role the host names (a worker's, a reviewer's, a created role's), at the gate as a recorded gate decision, and `task_start`, `task_close`, `task_pr` and `feature_pr`, before they change anything. Each refusal names who froze, when and why, and says the Human lifts it with `tmb unfreeze`.
- **Allowed while frozen:** reads, issues and their notes and decisions, reviews, waivers, abandoning a task or a feature (`feature_abandon`), a `task_close` that marks a task failed, `feature_start` and `feature_update`. The syncer keeps polling.
- **One freeze is in force at a time**, and the session start names it.
- **Edge case.** A `task_close` already running when the freeze lands is not interrupted.

### Reopening a task

**The planner reopens a task in review, failed or in progress with `task_start` and `reopen` naming it, and a note saying why. It goes back to in_progress on the same branch, and any spec fields given replace the old ones, which stay in the record.**

- **Example 1.** A check fails on a task branch's open pull request. The planner reopens the task; a worker fixes it and closes it; the new commit is reviewed or waived, and `task_pr` pushes it to the same pull request.
- **Example 2.** The worker marked a task failed on a contradictory spec. The planner reopens it with the corrected criteria, and the next worker reads the new spec.
- **Example 3.** A task in progress drifted from its design. The planner reopens it with a new intent; the task stays in progress.
- **Edge case 1.** The task's worktree is gone. The reopen adds it again at its path from the task's branch, which a task on its own branch always keeps ([3_GIT.md](3_GIT.md#closing-a-task)). When the branch is gone too, the reopen is refused and names it.
- **Edge case 2.** A reopen with no note is refused.
- **Its cause.** The one given ([why a task is rework](#why-a-task-is-rework)); with none, `reopened`, resting on the task.

### Why a task is rework

**A task that fixes something found on earlier work says what asked for it: `task_start` takes `cause` and `cause_ref`, for a new task and for a reopen. With neither, a new task is new work.** So the record can answer which work passed the local review and then failed in CI ([TRAJECTORY.md](../architecture/TRAJECTORY.md#a-failed-check-leads-to-the-work-it-may-come-from)).

| `cause` | `cause_ref` |
|---|---|
| `failed_check` | The failed check's id |
| `review_comment` | The id of the comment on the pull request |
| `human_feedback` | The pull request's id, or the id of the comment, note or decision on the task's issue that holds the Human's words |

- **Given together or not at all.** One without the other is refused, and so is an id of another kind of record. The refusal says what to pass.
- **Of the same work.** The pull request must be the one of the task's feature branch, or the reopened task's own. For a new task on its own branch, it is one of a task on the same issue and repo. Anything else is refused.
- **Example.** `test` fails on the pull request of `feat/login`. The planner starts a task on that branch with cause `failed_check` and the check's id.
- **Edge case 1.** A check fails on a pull request that no feature branch or task of the record opened. No task can name it as its cause; the task starts without one.
- **Edge case 2.** One task fixes two failed checks. It names one of them.

## Debugging a stuck task

**tmb has no watcher, so a stuck task is found at the next session start or by `tmb doctor`** ([TRAJECTORY.md](../architecture/TRAJECTORY.md)).

- **Example 1.** A task is in progress and nothing works on it. `tmb doctor` lists runs past their role's usual time and code tasks in progress with no run. The planner resumes the task or abandons it.
- **What the planner does with a run's judgment** ([how it is made](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)). `slow`: wait. `quiet`: read the task's trail, then close the task or start a worker again, with a reason. `unknown`: read the task's trail before deciding.
- **Example 2.** The session start checks each task in progress, in review, approved or failed against its newest run, and gives one line per task where something changed: the base moved (the close rebases it; for a task on its own branch whose pull request is open, information only), the worktree or branch is gone (reopen it, or abandon it with `task_abandon`), or tmb's version or the branching strategy changed (information). `tmb doctor` gives the same lines. It changes no task. An approved task has no worktree by design, since `task_pr` removes it, so an approved task's missing worktree is no finding.
- **Example 3.** The task will not close. The refusal names the cause: a failing check, uncommitted work, a conflict with the feature branch, no checks set, a mechanical defect on a doc line the commit wrote, or, for a docs task, a file that is not a docs type.
- **Edge case.** Every command stops. The record is unreadable or from a newer tmb. `tmb doctor` still runs and names the cause.

The other symptoms:

| Symptom | Where to look |
|---|---|
| No task will start | The branching strategy is not set: the planner applies the preset it recommends, or the Human sets `branching_strategy` in `.tmb/config.toml`. Or the issue is closed |
| The worker will not start | Its start prompt must carry the task's id line from the brief, and the task must be in progress with its worktree present. In a multi-repo workspace tmb reads the repo from the task, wherever the start comes from |
| The reviewer's verdict is refused | No reviewer run is open, the commit is not the branch's current tip, or the task is not in review at that commit |
| The pull request will not open | No pass or waiver covers the tip or the commit. The Human waives with `tmb feature waive` or `tmb task waive` |
| The push is denied | It goes to the base branch and carries a commit no pass or waiver covers, or the record cannot be read. The hook's message names the cause |
| The push gate is off | Another tool owns the pre-push hook: `tmb doctor --fix` or `tmb init --add-push-gate` |
| A branch stays approved after a local merge | The base branch changed the same lines again; abandon it with a reason that says where the work went |
