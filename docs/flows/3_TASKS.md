# Agent task handling

Flows 3.1 and 3.5 of [FLOWS.md](FLOWS.md): a task from the user's ask to the merge, how it fails, its states and how to debug a stuck one. The review and the pull request are in [3_WORKFLOW.md](3_WORKFLOW.md). Branches, worktrees and the push gate are in [3_GIT.md](3_GIT.md).

```mermaid
flowchart LR
    A["User asks"] --> B["Planner: issue and spec"]
    B --> C["Engine starts the task"]
    C --> D["Author works, unwatched"]
    D --> E["Gate: checks at close"]
    E --> F["Gate: the review"]
    F --> G["Gate: the merge"]
    G --> H["User merges"]
    E -. fails .-> X["Back to its owner"]
    F -. fails .-> X
    G -. fails .-> X
```

tmb checks the outcome at these three gates and watches no step in between ([PRINCIPLES.md](../architecture/PRINCIPLES.md), [ENGINE.md](../architecture/ENGINE.md#containment)). What each step leaves in the record is in [TRAJECTORY.md](../architecture/TRAJECTORY.md).

## Units of work

**A task is one change that one agent can finish in one run.** Tasks belong to an issue, and issues can be grouped into a milestone.

| Unit | What it is |
|---|---|
| **Issue** | One goal of the user's, with the notes and decisions that shaped it |
| **Task** | One change, with a spec: the intent, the files it may touch, the checks that must pass and the success criteria, which are its checklist. Its title is the one the planner gives, or the intent's first line |
| **Milestone** | A group of issues the user wants to ship together, such as a first usable build. It can hold several topics |
| **Topic** | A body of related work one planner session carries from start to end |

- **Example 1.** The user asks for a light and a dark theme. That goal is one issue. The planner splits it into three tasks: the colour tokens, the toggle, and saving the choice.
- **Example 2.** A task is one of two kinds. A worker implements a **code task** ([3.1](#31-task)). The planner writes a **docs task**, a docs or prompts change, itself ([Docs task](#docs-task)). Both end in the review of their feature branch, the merge gate and the same retry paths.

## Quality layers

**Each step owns one level of quality and hands the next a ready state. No step redoes another step's check** ([PRINCIPLES.md](../architecture/PRINCIPLES.md), [ROLES.md](../architecture/ROLES.md)). A step's method is deterministic, done by the engine, or judgment, made by a role.

```mermaid
flowchart LR
    H["User: intent"] --> P["Planner: spec and design fit"]
    P --> W["Author: functionality<br/>gate: checklist and checks at close"]
    W --> R["Reviewer: the diff<br/>gate: the review"]
    R --> G["Planner or user: the pull request<br/>gate: the merge"]
    G --> CI["CI confirms, it does not discover"]
```

- **Example 1.** A check fails at close. It goes back to the author.
- **Example 2.** The reviewer records a finding. It goes back to the author. A design misfit goes back to the planner's spec.
- **Edge case.** A later step or CI catches a cheap check. That is a leak, and it points upstream: the fix is to move the check into the step that owns it.

### Guarding against special-cased code

**An author can make a check pass by hardcoding a value or adding a branch that only serves the test, instead of writing the general solution. A line in a prompt does not stop that, so each of the three layers above guards against it in its own way.**

| Layer | Owner | Method | What it guards |
|---|---|---|---|
| Spec | planner | judgment | The spec names the general rule the change implements, and the one place each of the rule's values lives: a setting, a named constant or a data file |
| Checks at close | the repo's checks, run by the engine | deterministic | The repo's own lint catches magic numbers and repeated literals, where the planner recommended turning those rules on at onboarding ([2_ONBOARD.md](2_ONBOARD.md#the-repos-checks)) |
| Review | reviewer | judgment | The diff, judged against the spec's rule: a value hardcoded where the rule says it lives elsewhere, or a branch that only a test reaches, is a blocking finding. The reviewer also lists, with git, the existing test lines each task's commit changed alongside code, each test skipped or removed or made to return before its assertions, and a fix round that changes only tests while the code they cover stays as it failed |

- **Example 1.** The spec says "free shipping starts at the threshold in the shipping settings". The worker writes `if (total > 50)`. The repo's lint flags the magic number, and the close is refused.
- **Example 2.** A worker changes the price code and also edits `expect(price).toBe(90)` to `toBe(95)` in an existing test. The close passes its checks. The reviewer finds the changed line with git and judges whether the spec asked for the new value.
- **Example 3.** A worker adds `if (name === "fixture-a") return 3`. No lint can tell that only a test reaches that branch, so the reviewer finds it and blocks.
- **Edge case 1.** A worker only adds new tests to an existing test file. The reviewer has no expected value to judge: new lines change no value the test expected before.
- **Edge case 2.** The repo has no linter, or the user turns down the rules. The checks layer then guards nothing here, and the review carries it.

Product acceptance is the planner's (trustmybot/tmb#306, [PRINCIPLES.md](../architecture/PRINCIPLES.md#4-one-owner-per-check)): it names each outcome's evidence before work starts, and before the pull request ticks an outcome once the task items that serve it are ticked, reusing the evidence the tasks recorded. It also picks a standard or a deep review at planning, and checks the pick after a close and at acceptance ([FLOWS.md](FLOWS.md#31-task)).

## 3.1 Task

**Any change that touches code is a code task. The planner plans and judges, a worker implements, the reviewer reviews and the user merges.** The engine cuts the branches and worktrees, fast-forward merges and pushes the backup; the author only commits ([ENGINE.md](../architecture/ENGINE.md#containment)).

| Step | Owner | Method | What it guarantees and hands over |
|---|---|---|---|
| Ask | User | judgment | Intent. When it is vague, the user and the planner pin it down |
| Record the goal | planner | judgment | An issue whose text the user agreed in chat, in clean prose with no quoted chat, posted before any planning. The planner's assumptions and open questions are marked as its own. When no one can answer, it is posted at once, marked as the planner's reading |
| Spec | planner | judgment | Start with the code graph and the design. Read the relevant source when the graph leaves a question open. Pass the relevant commit, source, anchors and gaps in `task_start`'s `scope_evidence` when the observations have a known commit. Specify what to change and why, the files, the checks, and the task's checklist in two parts: the code's success criteria a check can prove, each naming the issue's item it serves, then the tests to write and run. Each part ends with its scope, which the planner alone changes. The planner names the task's kind, and the design doc the task implements, from the docs the record holds. The worker reads that doc in `task_brief`, the reviewer in `task_brief` or `feature_brief`'s groups, and the planner judges design fit against it |
| Start the task | engine | deterministic | The task's branch and worktree ([3_GIT.md](3_GIT.md#starting-a-task)) and its brief. Refused until the repo has a base branch. The engine names the tasks in progress that share a file, as information |
| Start the worker | host, checked by the gate | deterministic | A worker starts only on a task in progress whose worktree is ready. The start is recorded as a run |
| Implement | worker | judgment | The spec exactly, in the task's worktree. No edit or command is checked on the way. The worker ticks each criterion as it is met |
| Close | engine | deterministic | Each criterion is marked done, and the task's and the repo's checks pass on the committed work, or the close is refused and names what failed |
| Fast-forward merge, review, design fit, pull request, merge | engine, reviewer, planner and user | | [3_WORKFLOW.md](3_WORKFLOW.md) |

The worker checks `scopeEvidenceStatus` in `task_brief` before reusing `spec.scopeEvidence`. It reads the affected source when the evidence is stale, missing or leaves a gap.

Workers pass `compact: true` to `task_brief` and `task_close`. The compact brief keeps the task spec, recovery information and effective `checks`, including any checks declared in the spec. Launch instructions are available in the full brief. The compact close receipt keeps the task state and commit, checklist proofs, check commands and outcomes, nonempty check output and close findings. Use its `checkRunId` to find the full recorded results in `task_history`. Refusals and failure receipts use the same format with either setting. Leave `compact` out to get the full responses.

A normal code fold records bounded caller evidence for the integrated commit range. The worker compares that report with the callers already checked and flags new risks or missing coverage. The planner resolves those risks before acceptance. An explicit `feature_brief` supplies it in `groups[].impactEvidence` within a shared size limit. The reviewer uses it to locate callers and gaps, checks the range independently, and reads the affected files when evidence is missing, stale or incomplete.

**A close refuses only on its [checklist](#the-checklist-at-the-close), its checks, its commit, a clash and a defect on a doc line it wrote.**

- **Example 1.** A check fails. The close is refused and names the check.
- **Example 2.** The worktree holds uncommitted work, or the task has no commit past where it was cut. The close is refused.
- **Example 3.** The fast-forward merge conflicts ([3_WORKFLOW.md](3_WORKFLOW.md#safe-close)), or a docs task's commit holds a file that is not a docs type ([Docs task](#docs-task)). The close is refused.
- **Example 4.** The commit adds or changes a line of a doc or prompt page, and the rules scan's automated checks find a defect on that line: a retired name, a missing path, an unknown tool name, a Planned mark on a closed issue, or a count its list misses. The close is refused, for a task of any kind, and names each finding's type, subject, page and line and detail. The worker fixes the line, or, when the line is right as written, adds `<!-- doc-review-ignore: retired_name -->` to it, naming the finding's type (several comma-separated). The review reads the commit through git, with the vocabulary committed at docs/models/vocabulary.md, or none when that file is absent or its table does not parse, so a malformed vocabulary never refuses the close. An unknown tool name is raised only on prompt and skill pages (`prompts/**`, `**/SKILL.md`, `**/ROLE.md`, `**/references/**`), since a project's own names elsewhere share tmb's generic tool prefixes; a requested `rules_scan` still checks every page. It is one in-process call of the scan's code, starting no agent and calling no model, and a change that touches no doc or prompt page is not scanned. A defect on a line the commit did not add or change does not refuse the close.
- **Edge case.** A refused close merges nothing. The task stays in progress, and the feature branch and the worktree stay as they were.

### The checklist at the close

**Whoever closes a task marks each of its success criteria: done, with one line of proof, or not finished, with why. A task closes only when every one is done.** The marks are `task_close`'s `checklist`: one entry per criterion, with `item` (its number in the brief, from 1), `done` and `note`. It holds for a worker, for the planner's docs task and for the planner closing a worker's task with a reason. When a worker's shell sandbox refuses a criterion's test and one of the task's checks runs it, the criterion is marked done with that check named as its proof: a failing check still refuses the close. How the list fits between the issue's and the review is in [PRINCIPLES.md](../architecture/PRINCIPLES.md#the-chain-of-checklists).

| The checklist | What the close does |
|---|---|
| Every criterion marked once, all done | Goes on to the checks. The marks are kept with the close |
| A criterion unmarked or marked twice, or a number the list lacks | Refused before any check runs, naming each. Nothing is written |
| An item not finished | No check runs and nothing is merged. The marks are kept, the task stays in progress, and the answer names each unfinished item with its reason |

The marks are kept in the task's spec beside its criteria. `task_brief`, `tmb task brief` and the dashboard's task page show each criterion with its mark and note.

- **Example 1.** A worker marks both criteria done, each with the test that proves it. The checks run, and the task closes.
- **Example 2.** A worker cannot finish the second criterion: the library does not write that format. It marks the item not finished with that reason and reports to the planner, who [reopens the task](#reopening-a-task) with new criteria. The task then closes on the new list.
- **Edge case 1.** A reopen drops the marks, with new criteria or without: the list or the work changes. So a close is also refused when the task was reopened with another spec while its checks ran.
- **Edge case 2.** Marking a task failed needs no checklist, and neither does an old task whose spec has no criteria.
- **Known limit.** tmb does not judge whether a note is true.

### Who closes a task

**A code task's worker closes it, and the planner closes its own docs task. The planner may also close any task, with a reason, and the record names who closed each one.** The reason is kept as a note on the task's issue, so no recovery is silent. Who may close is in [PERMISSIONS.md](../architecture/PERMISSIONS.md#6-every-close-is-signed).

- **Example 1.** A worker closes its task. No reason is asked, and the record names the worker.
- **Example 2.** A worker's run ended with its work committed but the task in progress. The planner closes it with the reason "its worker ended before closing", and the issue shows that note.
- **Edge case 1.** The planner closes a worker's task with no reason. The close is refused and says to pass one; the task stays in progress.

**A worker closes only the task it was started for.** The host's tool gate holds this, because only the host knows the folder a worker calls from; the engine's own close sees role, host and session, which parallel workers share. A worker's `task_close` from inside the worktree of another task in progress is denied, and the reason names that task and its worktree. Paths are compared with symlinks resolved, and a worktree holds only the folders under it, not a sibling whose name starts the same. `task_brief` is never denied, and a denied close adopts no worktree.

- **Example 1.** Two workers run at once. The worker in task B's worktree calls `task_close` for task A. The gate denies it, naming task B; task A stays in progress.
- **Example 2.** A worker closes its own task from its worktree, or from a folder inside it. The close goes on.
- **Edge case 2.** A close from a folder in no task's worktree, such as the main folder, cannot be told apart, so it goes on. A call to tmb's MCP server that does not pass through the host's hook is not caught either.

**Checks never fail open.**

- **Example 1.** A check could not run. It is recorded as not run, with the reason, and the task stays in progress.
- **Edge case 3.** A task with no checks never closes.

**A close reports two things without refusing.**

- **Example 1.** The commit changes a file the spec does not list. The close names the file and the spec stays as written. The planner or the reviewer checks those names with git.
- **Example 2.** A file in the main folder changed since the task started. The close lists each one with the command that puts it back, and the planner raises the list to the user.
- **Edge case 4.** tmb puts nothing back in the main folder, because the change may be the user's own.

**Two tasks may change the same file. There is no lock.**

- **Example 1.** A task starts while another task in progress lists the same file. The engine names that task, as information, and starts the new one.
- **Edge case 5.** Both tasks change the file. git settles it at the fast-forward merge, and a clash holds back the later task's close.

**The issue closes itself.** It closes once it has a task, none is in progress, in review, approved or failed, and every done task's commit is on the base branch: its feature branch merged, or it went done `merged_locally` or `base_holds_change` (the base branch already held its change). Its body must also list required outcomes with none unmet ([ISSUES.md](../architecture/ISSUES.md#closing-an-issue)). tmb checks after each move that can finish the work: a task going done by a merge, a feature branch merging, a task abandoned, and an edit that settles the last outcome. The record names tmb, and a mirrored issue closes on the remote first; a remote that refuses or fails the close leaves the issue open and never fails the move. Where no remote writer is at hand, as when the syncer records a merge, a mirrored issue stays open for the remote to close.

- **Its status follows the work.** A task's start moves the issue to In progress, the pull request to In review, and the close to Done; when every task is abandoned it returns to Backlog ([ISSUES.md](../architecture/ISSUES.md#an-issues-status)). This is the issue's status, not a task's state.
- **Edge case.** An issue with no task never closes itself, and abandoned tasks do not count: an issue whose tasks are all abandoned stays open.

**A close reports three more things, and still refuses none of them (trustmybot/tmb#439).**

- **Example 1.** The repo has a CHANGELOG.md at its root, and a code task's commit changes code without touching it. The close says the changelog was not updated. A repo with no changelog file gets no line.
- **Example 2.** The commit deletes or renames a file, and a Markdown file the commit did not change still names the old path. The close names that doc and the path, found by plain text search.
- **Example 3.** The commit changes or removes a symbol that a file outside the commit calls. From the code graph at the task's commit, the close lists each such symbol with its callers' files and their covering tests, capped with a count. The reviewer judges whether a caller breaks; the graph cannot prove it, so the close does not claim it.
- **Edge case.** The code graph has no index for the repo. The callers line says it could not tell, and why.
- **Edge case.** Reading the code graph takes longer than 30 seconds, as when its layers must be built first. The callers line says the graph took too long, and the close goes on; the read left behind still closes the graph it opened. The limit is cooperative: a parse already running cannot be interrupted, so a parse without a pause, such as a cold parse of a large repo, can hold the close past the 30 seconds. When it returns, the close checks the time before it opens another layer or accepts the result.

## Docs task

**A docs task changes docs or prompts and changes no behaviour. The planner writes it, in the worker's place, through 3.1's steps.** These steps differ:

| Step | Owner | What differs |
|---|---|---|
| Name the kind | planner | The planner judges whether a change is docs. A project declares no list of docs paths: such a list is wrong for the next project and the next file |
| Author | planner | The planner writes in the task's worktree. No edit is refused on the way |
| Close | engine | 3.1's checks, plus a check by file type: only prose, plain text, data and image types on a fixed list, and files with no extension such as a licence, may change. A type the list does not name counts as code. tmb does not read the file to guess. The list is in the [reference](../reference/README.md#what-a-docs-task-may-change) |
| Review | reviewer | On a branch with a code task, seen in the same review. A branch that changes only docs, prompts, skills or images gets [the doc review alone](3_WORKFLOW.md#feature-branch-review). A branch of docs tasks alone that changes a data or `.txt` file gets the picked review. The engine cannot tell whether a config or data change alters behaviour; a docs task that did is a blocking finding |

- **Example 1.** A check fails at close. The task stays in progress: the planner fixes and closes again.
- **Example 2.** The commit touches a file that is not a docs type. The close is refused and names the file. The code part becomes a code task for a worker.
- **Example 3.** The reviewer finds the docs task changed behaviour. That is a blocking finding: that part is redone as a code task.
- **Edge case.** A merge conflict, a rebase conflict, or a failing check after a rebase goes as for a code task ([Retry and escalation](#retry-and-escalation)).

The planner, and the reviewer when a review's range changes such a page, check docs, prompts and skills for contradictions and drift with the [doc review reference](../../prompts/skills/tmb-review/references/doc-review.md) of tmb-review.

## Review and the gates

**After the close, a task of either kind passes two more gates: the review and the merge gate. A commit reaches the base branch only when a pass or the user's waiver covers it.** Each has its own page.

| Gate | Rule | Every case |
|---|---|---|
| The review | The reviewer records a verdict on one exact commit: the feature branch's tip | [3_WORKFLOW.md](3_WORKFLOW.md) |
| The merge gate | The planner or the user opens the pull request once a pass or the user's waiver covers that commit | [3_WORKFLOW.md](3_WORKFLOW.md#merge-gate) |
| The push gate | git's pre-push hook refuses a push to the base branch that brings a commit no pass or waiver covers. Every other push is a backup | [3_GIT.md](3_GIT.md#the-push-gate-at-gits-own-hook) |

- **Example 1.** The reviewer passes the feature branch's tip. The planner opens the pull request for that commit, with any tool.
- **Example 2.** Before the first pass or waiver, the engine pushes a feature branch after a fast-forward merge. That is a backup, and no gate judges it.
- **Edge case.** Someone pushes a commit that no pass or waiver covers straight to the base branch. git's pre-push hook refuses the push.

## Retry and escalation

**A failure goes back to its owner. Nothing waits for a timer: tmb runs only when something calls it.**

- **Example 1.** A check fails at close. The close is refused and names the check. The worker fixes and closes again.
- **Example 2.** A feature branch fails its review. The planner starts one fix task per root cause, naming each blocking finding it covers, and the new tip is reviewed again.
- **Example 3.** The approach is wrong. The planner abandons the task with a reason, on its own call or on the user's ask, and a new task names the one it replaces.
- **Edge case.** A run started and never ended. No timer ends it. Once it is past its role's usual time, the next session start and the health check name it with a judgment, and the planner decides ([Debugging a stuck task](#debugging-a-stuck-task)).

**Nothing waits on the user** except what the user decides: a waiver, the merge, lifting a freeze, and a change of intent or scope.

Every failure and its path, in the order a task meets them:

| Cause | Path |
|---|---|
| A worker start names no task in progress | The start is denied, with what would be allowed; the gate decision is recorded |
| The host fails to make the worker | The run ends as stopped, in the record |
| Worker runs out of turns | The brief lists the commits since the base, so the next run resumes. A run that `tmb role start` ran on Claude Code ends `max_turns` ([ADAPTERS.md](../architecture/ADAPTERS.md#a-worker-or-reviewer-on-another-host)). For a subagent, **Planned (trustmybot/tmb#438):** it commits its work so far in its worktree and hands back, and its run ends `max_turns`. This waits on a Claude Code signal: a subagent that hits its turn limit gets no SubagentStop and no stop reason; until then the next start on the task, or its close, ends the run <!-- doc-review-ignore: planned_closed_issue --> |
| Broken environment or contradictory spec | The worker stops and marks the task failed with `task_close`, naming the cause and what failed; no check runs and the worktree stays. The planner abandons it with `task_abandon`, or reopens it, with a new spec when the spec was wrong ([Reopening a task](#reopening-a-task)) |
| A criterion that is not actionable, or that the worker cannot finish | The worker marks it not done with `task_close`, before any code when it is not actionable. The task stays in progress with the marks, and the refusal names the item and its reason. The planner changes or removes the criterion, or writes how to do it into the spec, by reopening the task ([The checklist at the close](#the-checklist-at-the-close)) |
| A check fails at close | The close is refused and names the check, and the failing check run is recorded. The task stays in progress; the worker fixes and closes again |
| Uncommitted work at close | The close is refused and names the files; then as for a failed check |
| A doc line the commit wrote has an automated check finding | The close is refused and names each finding by type, subject, page:line and detail, before any check runs. The worker fixes the line, or adds the doc-review-ignore comment when the line is right ([3.1 Task](#31-task)) |
| Merge or rebase conflict | The step is undone and names the files; the task stays in progress until settled |
| Review fail | The planner starts one fix task per root cause on the branch, naming each blocking finding it covers; the new tip is reviewed again |
| A reviewer ends with no verdict: an item of the review's checklist could not be done, and nothing blocks | The planner removes what stopped it and starts the reviewer again, naming the item, or asks the user for a waiver |
| A reviewer's run never ends, and is judged quiet or unknown | With no verdict at the tip and no long command going, the planner starts a new reviewer on the branch, which ends the earlier run as stopped; the tests' results at that tip are used again ([3_WORKFLOW.md](3_WORKFLOW.md#feature-branch-review)) |
| Base branch moved under a feature branch | The planner merges it into the branch before the review; with a merge queue on the base, only when tmb asks for it ([3_WORKFLOW.md](3_WORKFLOW.md#when-the-base-moved)). Else a pass on a tip that lacks the base is refused, except a panel's ruling, and a waiver too when it runs the `command` of `pr_tests`. A conflict is settled in a task |
| A push to the base branch carries a commit no pass or waiver covers | git refuses the push; the gate decision is recorded |
| A check or a comment fails an open pull request | The planner starts fix tasks on the branch, each naming [its cause](#why-a-task-is-rework), and settles once per cause [what keeps a failed check from coming back](../architecture/TRAJECTORY.md#each-failure-is-settled-once-per-cause). The syncer brings the comments in onto the pull request, and the session start names each new one with its feature branch for the planner to sort, after the user's yes unless the project's account wrote it ([3.5](#35-pull-request-comment-triage)) |
| Pull request closed without a merge | The branch is recorded as closed and named at session start; a new pull request or a rework task reopens it |
| Work merged outside the flow | The push gate refuses an uncovered push to the base branch. A merge the user makes by hand on GitHub is the user's own. When the syncer records the merge, or with pull requests off the fetched base branch holds the feature's tip, each task on the merged branch that is still in progress or in review and whose commit the merge holds goes done: with cause `merged_unreviewed`, the bypass, when no gate's pass or waiver covered that commit, and `merged` when one did. A reviewed feature branch merged by a pull request the record does not hold moves once the base branch holds its work ([Merge gate](3_WORKFLOW.md#merge-gate)). A task the merge left in progress, in review, approved or failed stays so and is named at every session start under its merged feature branch: carry its work into a task on a new feature branch, or abandon it with `task_abandon` |
| Design drift | The planner reopens the task with a new spec, and the old spec stays in the record ([Reopening a task](#reopening-a-task)), or abandons the task and replaces it |
| Wrong approach, or nobody will finish | The planner abandons the task with a reason, on its own call or on the user's ask; a new task names the one it replaces |
| Nobody will merge the feature branch | The branch is abandoned with a reason and kept in git |
| A run started and never ended | Past its role's usual time, named with a judgment at the next session start and by the health check; the planner decides ([Debugging a stuck task](#debugging-a-stuck-task)) |

## 3.5 Pull request comment triage

**Each comment on a pull request is stored once, on the pull request: a comment on the conversation and a review comment on a line of the change alike. The planner turns a comment by the project's account into a fix task, unless it would change the issue's intent or scope: then the planner asks the user. Anyone else's comment it tells the user, and sorts after their yes ([who wrote a post](../architecture/ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it)).**

```mermaid
flowchart TD
    A["Trigger: sync with the remote, or the user points at the pull request"] --> B["Each comment stored once on the pull request"]
    B --> N["Session start names each new comment with its pull request and feature branch"]
    N --> W{"Written by the project's account?"}
    W -- no --> H["The planner tells the user and waits for their yes"]
    H --> C{"Would it change the issue's intent or scope?"}
    W -- yes --> C
    C -- yes --> D["Recorded on the issue: the planner asks the user"]
    C -- no --> E["Grouped into fix tasks through 3.1, on the same branch"]
    E --> F["New tip reviewed or waived, then the same pull request is updated"]
```

- **Example 1.** A comment changes neither intent nor scope. It is grouped with others into fix tasks on the same branch. The new tip is reviewed or waived, and then the same pull request is updated.
- **Example 2.** A comment would change the issue's scope. It is recorded on the issue and the planner asks the user. Intent stays the user's.
- **Example 3.** The comments are fetched a second time. The repo-wide comment lists keep each comment once by its remote id: a comment seen again, edited or not, updates its own row and never makes a second one.
- **Edge case.** A comment's pull request is not in the record yet, as when the pull request list was cut short. The comment is put under no issue; the comment lists keep their place, so the next poll reads it again and stores it once the pull request is held.

## Task lifecycle

**Every task of both kinds moves through one state machine. Each move is added to the record as an event, the current state is derived from the events, and the engine is the only writer.**

```mermaid
stateDiagram-v2
    [*] --> in_progress: the planner starts the task
    in_progress --> done: checks pass and the task is fast-forward merged
    in_progress --> done: a merge holds its commit, merged or merged_unreviewed
    in_progress --> in_progress: reopened with a new spec
    in_progress --> abandoned: abandoned with a reason
    in_progress --> failed: the worker stops on a broken environment or a contradictory spec
    failed --> in_progress: the planner reopens it
    failed --> abandoned: abandoned with a reason, or with its feature branch
    done --> [*]
    abandoned --> [*]
```

| State | Means |
|---|---|
| in_progress | Work may be done on it. The task's runs say whether an agent is on it. A stuck task stays in progress until the planner resumes or abandons it |
| in_review | Old records only: a task from before every task went on a feature branch, waiting for its review or its pull request |
| approved | Old records only: such a task, waiting for the user's local merge |
| done | Final. The task is fast-forward merged into its feature branch; the review or waiver is on the feature branch |
| abandoned | Final, with a reason in `abandon_reason`. The task that replaces it names it |
| failed | Its worker marked it failed on a broken environment or a contradictory spec ([Retry and escalation](#retry-and-escalation)). Not final: the planner reopens it or abandons it, and abandoning its feature branch abandons it too |

A record from before schema version 31 named these states `open`, `closed`, `ready` and `dropped`, and the reason `drop_reason`; the upgrade renames the stored values, and an old event reads with the new names.

**Done and abandoned are final.**

- **Example 1.** Done work needs rework. The rework is a new fix task on the feature branch.
- **Example 2.** A task is abandoned. Its work reaches no branch. A new task can name the abandoned task it replaces, so a chain of retries reads as one line.
- **Edge case 1.** Abandoning keeps what holds work ([3_GIT.md](3_GIT.md#closing-a-task)).

**Review is the default, and a waiver is the user's call.** Only the user waives, on a terminal; tmb refuses an agent's waiver ([PERMISSIONS.md](../architecture/PERMISSIONS.md#3-the-planner-never-takes-the-users-steps)).

- **Example 1.** A task closes unreviewed. Its review state is on the feature branch, not the task ([3_WORKFLOW.md](3_WORKFLOW.md#review-state)).
- **Example 2.** The user waives a review. A waiver is given per feature branch, with a reason, on a terminal with a typed yes. It counts as a pass on the current commit and is kept in the record as a waiver. An agent's waiver is refused, even on the user's ask.

**Auditing is a join.** A task's story is its events in order, joined with its runs, check runs and reviews.

- **Example.** A task went from failed back to in_progress. Its events give the move, and its note says why.

**Each move names its cause.**

- Each move names a cause from a fixed list ([ENUMS.md](../contributing/ENUMS.md#task-move-causes)) and the record it rests on, and the record refuses a move without it.
- A move the planner takes by hand, a reopen or an abandon, carries a note saying why, so no bypass is silent.

**Closing an issue with open work:**

- Closing an issue in tmb is refused while a task on it is in progress, in review, approved or failed, and the refusal names those tasks: abandon them with `task_abandon` or finish them first. `feature_abandon` has its own rule ([3_WORKFLOW.md](3_WORKFLOW.md#merge-gate)). A close on GitHub cannot be refused, so it leaves the tasks as they are.
  - **Example.** An issue has one task in progress. Closing it in tmb is refused and names the task; once the task is finished or abandoned, the close goes through.
  - **Edge case.** The issue is closed on GitHub while its task is in progress. The task stays in progress, and every session start lists it under the closed issue, with the way out: finish it, or abandon it with `task_abandon`.

**A freeze stops the work until the user lifts it** (trustmybot/tmb#64). The user types `tmb freeze --reason <text>` on a terminal, and `tmb unfreeze` to lift it; no agent can freeze. Reads stay allowed.

- **Refused while frozen:** every agent start whose role the host names (a worker's, a reviewer's, a created role's), at the gate as a recorded gate decision, and `task_start` and `task_close`, before they change anything. Each refusal names who froze, when and why, and says the user lifts it with `tmb unfreeze`.
- **Allowed while frozen:** reads, issues and their notes and decisions, reviews, waivers, abandoning a task or a feature (`feature_abandon`), a `task_close` that marks a task failed, and `feature_start`. The syncer keeps polling.
- **One freeze is in force at a time**, and the session start names it.
- **Edge case.** A `task_close` already running when the freeze lands is not interrupted.

### Reopening a task

**The planner reopens a task in review (old records only), failed or in progress with `task_start` and `reopen` naming it, and a note saying why. It goes back to in_progress on the same branch, and any spec fields given replace the old ones, which stay in the record.**

- **Example 1.** The worker marked a task failed on a contradictory spec. The planner reopens it with the corrected criteria, and the next worker reads the new spec.
- **Example 2.** A task in progress drifted from its design. The planner reopens it with a new intent; the task stays in progress.
- **Edge case 1.** The task's worktree is gone. The reopen adds it again at its path from the task's branch ([3_GIT.md](3_GIT.md#closing-a-task)). When the branch is gone too, the reopen is refused and names it.
- **Edge case 2.** A reopen with no note is refused.
- **Its title.** One given with the reopen replaces the task's and leaves the spec as it is. With none, a title the planner gave stays; one taken from the intent's first line follows a new intent.
- **Its cause.** The one given ([why a task is rework](#why-a-task-is-rework)); with none, `reopened`, resting on the task.

### Why a task is rework

**A task that fixes something found on earlier work says what asked for it: `task_start` takes `cause` and `cause_ref`, for a new task and for a reopen. With neither, a new task is new work.** So the record can answer which work passed the local review and then failed in CI ([TRAJECTORY.md](../architecture/TRAJECTORY.md#a-failed-check-leads-to-the-work-it-may-come-from)).

| `cause` | `cause_ref` |
|---|---|
| `failed_check` | The failed check's id |
| `review_comment` | The id of the comment on the pull request |
| `human_feedback` | The pull request's id, or the id of the comment, note or decision on the task's issue that holds the user's words |

- **Given together or not at all.** One without the other is refused, and so is an id of another kind of record. The refusal says what to pass.
- **Of the same work.** The pull request must be the one of the task's feature branch, or an old task's own. A failed check on a merge queue's commit must be of such a pull request, one of those the commit held. One on a base branch may be the cause of any task, as its pull requests merged already. Anything else is refused.
- **Example.** `test` fails on the pull request of `feat/login`. The planner starts a task on that branch with cause `failed_check` and the check's id.
- **Edge case 1.** A check fails on a pull request that no feature branch or task of the record opened. No task can name it as its cause; the task starts without one.
- **Edge case 2.** One task fixes two failed checks. It names one of them.

## Reading task status

The planner can call `task_brief` with the task's `id` and `status: true` to read one task's recorded state, run status and close evidence. The worker reads the full brief or uses `compact: true` for the spec and project folder. Status mode cannot be combined with `compact: true` or `spawn_alias`.

- `runs` counts the task's recorded runs, shows up to five without an end and gives its latest ended run. An unended run records a start. Follow `next` and check in if progress is unclear. If the check-in leaves progress unclear, use `run_list` with the task's `task_id` and `state: stale`, then follow [the stuck-task checks](#debugging-a-stuck-task).
- `outstandingCriteria` lists unfinished or unmarked criteria by number. Use the full `task_brief` for their wording and the recorded proofs.
- `checks` gives the latest recorded run for the current attempt, or the run referenced by the fold at its commit. `not_recorded` means status has no such result. Use `task_history` for the commands, output, and earlier attempts.
- `closeWarnings`, `scope` and `impact` surface recorded warnings and evidence gaps. Use the close receipt for full warnings and `feature_brief` for integrated impact and review readiness. Use `issue_get` for the issue's required outcomes and acceptance.

## Debugging a stuck task

**tmb has no watcher, so a stuck task is found at the next session start or by `tmb doctor`** ([TRAJECTORY.md](../architecture/TRAJECTORY.md)).

- **Example 1.** A task is in progress and nothing works on it. `tmb doctor` lists runs past their role's usual time and code tasks in progress with no run. The planner resumes the task or abandons it.
- **What the planner does with a run's judgment** ([how it is made](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)). `slow`: wait. `quiet`: read the task's trail, then close the task or start a worker again, with a reason. `unknown`: read the task's trail before deciding.
- **Example 2.** The session start checks each task in progress, in review, approved or failed against its newest run, and gives one line per task where something changed: the base moved (the close rebases it), the worktree or branch is gone (reopen it, or abandon it with `task_abandon`), or tmb's version changed (information). `tmb doctor` gives the same lines. It changes no task. An approved task has no worktree by design, so an approved task's missing worktree is no finding.
- **Example 3.** The task will not close. The refusal names the cause: a failing check, uncommitted work, a conflict with the feature branch, no checks set, an automated check finding on a doc line the commit wrote, or, for a docs task, a file that is not a docs type.
- **Edge case.** Every command stops. The record is unreadable or from a newer tmb. `tmb doctor` still runs and names the cause.

The other symptoms:

| Symptom | Where to look |
|---|---|
| No task will start | The repo has no base branch or first commit, no feature branch is open, or the issue is closed. The refusal says which |
| The worker will not start | Its start prompt must carry the task's id line from the brief, and the task must be in progress with its worktree present. In a multi-repo workspace tmb reads the repo from the task, wherever the start comes from |
| The reviewer's verdict is refused | No reviewer run is open, or the commit is not the branch's current tip |
| The push is denied | It goes to the base branch and carries a commit no pass or waiver covers, or the record cannot be read. The hook's message names the cause |
| The push gate is off | Another tool owns the pre-push hook: `tmb doctor --fix` or `tmb init --add-push-gate` |
| A branch stays approved after a local merge | The base branch changed the same lines again; abandon it with a reason that says where the work went |
