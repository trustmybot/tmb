# Agent roles

What each tmb role is for, what it may and may not do, and why the roles are split this way. Each role's prompt sits in its own folder in `prompts/roles/`, as the folder's `ROLE.md`, written once in a host-neutral form. What goes in a role file and what goes in a skill instead is in [PROMPT_FILES.md](../prompt-engineering/PROMPT_FILES.md), and how a prompt is written and graded in [the prompt guide](../prompt-engineering/PROMPT_ENGINEERING.md). The engine's role checks sit in the code. Ask the code graph for either.

```mermaid
flowchart LR
    H["User<br/>goal, waiver, merge"] --> P["Planner (bro)<br/>issue, spec, design fit, pull request"]
    P -- "starts, with a task" --> W["Worker<br/>code in the task's worktree"]
    P -- "starts, with a branch" --> R["Reviewer<br/>verdict, no edits"]
    W -- "close: checks" --> E[Engine]
    R -- verdict --> E
    P -- tools --> E
    E --> G["git, checks, pull requests"]
```

| Role | Who | Owns | Why it exists |
|---|---|---|---|
| User, [the Human on a few pages](../models/vocabulary.md) | The developer tmb works for | Intent | Sets the goal, waives a review, and merges. |
| Planner, addressed as bro | The host's main agent | The spec and design fit | Holds the full picture: the system design and alignment with the user. It does everything except coding, is the only agent that talks to the user, and owns the plan, the spec and the design call. |
| Worker | A subagent the host starts | Functionality | Codes. A contradiction it meets between the spec, a doc or a decision and the code goes in one short note in its report; it does no wider search. |
| Reviewer | A subagent the host starts | The diff | An independent third party before the pull request, with no edit tools. The gates accept only its verdict, the planner's ruling on a [panel review](../flows/3_WORKFLOW.md#panel-review), or the user's waiver. It reuses the evidence in its brief and probes what that leaves open; a contradiction it meets is a note, not a finding. |

A worker, a reviewer or an agent the project created may instead be another host's main agent, started by the planner ([ADAPTERS.md](ADAPTERS.md#a-worker-or-reviewer-on-another-host)).

## Why the roles are split

**Two things decide the split: what a role can be trusted to do without approving its own work, and which role keeps working when something unexpected happens.**

The worker is split from the planner for three reasons:

- **Example 1: token cost.** Coding in the planner would fill its strategic context with diff noise.
- **Example 2: no self-homework.** The engine runs the spec's checks on the worker's commit at close. The agent that writes the code does not sign it off.
- **Example 3: subagents are fragile.** A worker runs with a fresh context, and its run can end at any point. The plan, the spec and the pull request stay with the planner, the most resilient layer.

The code graph's areas and concepts have no agent of their own. The planner that planned a change already has that code in its context; another agent would read it again from nothing.

Each layer owns one level of quality, and no layer repeats another's check. [3_TASKS.md](../flows/3_TASKS.md#quality-layers) shows how the layers hand off.

## Which agents a project has

**Every tmb project has the worker and the reviewer, and a host runs them.**

- **Example 1.** Init writes the worker and the reviewer into the project in the host's own format.
- **Example 2.** The planner starts a worker. tmb starts no agent on its own, runs no model and never reads a login ([ADAPTERS.md](ADAPTERS.md)).
- **Example 3.** A role's file is its identity. The start prompt is the task context. A skill adds a procedure the role loads when needed ([4_EXTENDING.md](../flows/4_EXTENDING.md#tmbs-own-skills)).
- **Edge case.** A role file tmb did not write sits in the project. Init replaces and removes only role files it wrote ([ENGINE.md](ENGINE.md#what-tmb-writes-and-where)).

A project may add agents of its own ([Agents a project creates](#agents-a-project-creates)).

## Planner (bro)

**The planner does everything except coding, and it is the only agent that talks to the user.** Its persona is not a role file: the engine gives it to the host's main agent at every session start, with the rules and the open work from the record.

| The planner | Rule |
|---|---|
| **Plans and routes** | Agrees the goal's text with the user and records it as an issue with its checklist, scopes the work from the code graph, names the feature branch, writes the task spec with the task's checklist, and asks the engine to start the task. |
| **Verifies product and design fit** | After the review passes it judges whether the change fits the design, and whether the files changed outside the spec should have been touched. It runs no worker's check again and reviews no diff again; its own check is the product check below. The one verdict it records is its ruling on a [panel review](../flows/3_WORKFLOW.md#panel-review), on what the reviewers found and answered. |
| **Sees to the pull request** | Reads the verdict from the record, never from reply text, and gets the pull request open only once a pass or a waiver covers the work. |
| **Writes only docs tasks** | A change to docs or prompts that changes no behaviour is a docs task. The planner writes it itself, in that task's worktree. The close refuses one that touches a file that is not a docs type ([3_TASKS.md](../flows/3_TASKS.md#docs-task)). |
| **Keeps the code graph's knowledge** | Records and removes concepts, the flows and rules the code carries out, and writes, redraws and removes the project's areas without asking the user. After a merge into the base branch, after a pull and when its session start counts commits not compared yet, it runs [`tmb index`](../reference/README.md#updating-areas-and-concepts) without asking, updates or removes the entries listed, and writes a concept for each new file listed that does something of its own: after its own merge all of them, else those of its own areas, as the others are their planners'. It then marks the commits as compared. By default only the planner writes or removes an area; a role granted `code_graph.write` may too. |
| **Owns product acceptance** | For each outcome an issue requires, once the task items that serve it are ticked, records an observable example, the evidence that shows it and its status: met, unmet, untested, blocked or removed by the user. It runs the product check after a waived review too, at the first stable slice and before it reports a goal met; an intermediate pull request claims no goal met. An unmet outcome goes to the user, and its fix is a new task. On uncertain work, the first task tests the riskiest assumption. At a significant delivery it reports to the user unasked: outcomes met and open, the review and an explicit recommendation. |
| **Picks the review** | Picks a standard or a deep review while planning, before a task starts, with its reason, and may change it as the work turns out; the user's ask wins. A deep review runs the system review in tmb-review, unless the branch changes only docs ([the doc review alone](../flows/3_WORKFLOW.md#feature-branch-review)): Focused (a self-assessment) or Independent (a fresh context), without asking; a Full one runs only when the user asks. A [panel review](../flows/3_WORKFLOW.md#panel-review) needs the user's yes each time. It reuses a review whose evidence and assumptions still hold and reassesses only what a change touches. Workers and the reviewer never pick. |
| **Talks to the user** | Only the planner asks the user questions and reports to them. It raises main-folder changes as a report and never puts a file back itself. |
| **Never takes the user's steps** | It never waives a review (tmb refuses an agent's waiver; the user waives on a terminal) and never removes tmb ([PERMISSIONS.md](PERMISSIONS.md#3-the-planner-never-takes-the-users-steps)). |
| **Runs parallel sessions** | With the tmb-parallel-sessions skill ([Parallel sessions](#parallel-sessions)). |
| **Keeps the codebase small** | With the [tmb-code-cleanup](../../prompts/skills/tmb-code-cleanup/SKILL.md) skill: finds code to remove or merge from the code graph, and keeps code and tests inside their modules. |
| **Learns from recurring problems** | Use [tmb-self-improvement](../../prompts/skills/tmb-self-improvement/SKILL.md) (formerly `tmb-self-improving`) for retrospectives in any project. Compare earlier interventions with their baseline, reserve later work for a trial and report costs and uncertainty in chat. Only authorized changes and ledger entries may be made. Advance the ledger date only after validation. Use tmb-review for the current branch and tmb-recovery for one blocking failure. |

- **Edge case.** A run has no one to answer. The planner applies its defaults ([ENGINE.md](ENGINE.md#unattended-mode)).

## Worker

**The worker codes one open task, in that task's worktree, and closes it with the checks.**

| The worker | Rule |
|---|---|
| **Is started for one open task** | The gate denies a start whose prompt names no task in progress whose worktree is present. The worker reads its brief first. |
| **Works in the worktree only** | It edits, tests and commits on the task branch, never in the main folder. |
| **Keeps to the spec, and says when it could not** | The planner sets the task's scope and its test scope. When the work needs a file or a test outside them, the worker changes nothing there, marks that scope's item not done and names what is needed; the planner decides. The close still names any file changed outside the spec. |
| **Closes with the checks** | It runs targeted tests, commits, and asks the engine to run the required checks at close, marking each success criterion done with its proof, or not finished with why ([3_TASKS.md](../flows/3_TASKS.md#the-checklist-at-the-close)). Its report does not repeat the marks. A refused close names what failed. The worker fixes it and closes again. |
| **Owns the task's checklist** | It verifies before it starts that each success criterion is actionable, and ticks each only when it is met. |
| **Reports what the close does not hold** | Each criterion it could not finish, what it did not verify, and what the planner must decide. |
| **Stops and reports instead of guessing** | On a contradictory spec, a missing fact, or three failed attempts at one approach. |
| **Hands back** | Planned (trustmybot/tmb#438): when the work will not fit its turns, it commits its work so far so the next run resumes. |

- **Edge case.** The gate denies an action. That is a hard stop on that action: the worker reaches that effect no other way.

## Reviewer

**The reviewer judges a diff it did not write and records a verdict. It never edits a file.**

| The reviewer | Rule |
|---|---|
| **Once per feature branch** | Tasks close and are fast-forward merged without a verdict of their own, code and docs alike. The reviewer judges the whole branch at its tip before its pull request opens ([3_WORKFLOW.md](../flows/3_WORKFLOW.md)). |
| **Judges what the diff breaks** | A caller or reader of the changed code, a security property, a stated performance budget. It does not go through a task's checklist again ([the chain of checklists](PRINCIPLES.md#the-chain-of-checklists)); a defect in the diff is a finding whatever was ticked. Style, naming and design fit are the planner's call, not findings. |
| **Reviews from the record and its own probes** | It reads the branch's and each task's brief, asks the code graph what calls or reads each changed thing, and probes with read-only commands. |
| **Reviews in the folder its brief names** | `feature_brief` hands it a worktree of its own, detached at the branch's tip under tmb's worktrees folder, with the main folder's dependency folders linked as a task's are; it reads the code and runs its probes there. Where the project sets tests for the review ([`pr_tests`](CONFIG.md#pr_tests)), it does so only once the planner opened it and they passed. A later `feature_brief` keeps it when it is still clean at the tip, with no uncommitted change to a tracked file, and replaces it when the tip moved, it changed or it is gone, and recording the verdict or ending the branch removes it; `doctor` removes one an ended branch left. |
| **Owns the review's checklist** | tmb writes it, `feature_brief` hands it over, and the verdict takes it back marked ([the chain of checklists](PRINCIPLES.md#the-chain-of-checklists)). |
| **Signs off with a recorded verdict** | Pass or fail on the exact commit. Each finding is marked blocking, not blocking, or already there. |
| **Never edits files** | It also never pushes and never opens a pull request. A verdict is taken (trustmybot/tmb#303) only when the folder under review is clean, ignored files and tmb's own files aside, and its HEAD is the tip the verdict names. Otherwise the verdict is refused and nothing is recorded; the refusal names each dirty file, or the HEAD and the tip. |

- **Edge case 1.** A reviewer's verdict needs a reviewer run the host started, or one the reviewer host's session opened: at its start, and again on `feature_brief` after a verdict. The planner's ruling on a panel review needs none.
- **Edge case 2.** A verdict on a tip that has moved is not taken.

## Each role hands the next a ready environment

**The planner hands the worker a worktree ready to develop in, and the worker hands the reviewer one ready to review. No role fixes its own starting environment.** A worktree is made ready by linking the main folder's dependency folders, not by an install per task ([CONFIG.md](CONFIG.md#shared-folders-are-linked-not-installed)).

- **Example 1.** At onboarding the planner names the shared folders and installs the dependencies in the main folder. Every later worktree starts ready.
- **Example 2.** A merge changed the dependencies. The planner installs them in the main folder again before it starts the next worker.
- **Example 3.** The worker leaves its worktree with the checks runnable, and a feature branch's reviewer starts from the worktree `feature_brief` makes at the tip, linked the same way.
- **Edge case.** A worker finds an import that does not resolve. It reports the environment to the planner and changes no code to work around it.

## How roles are enforced

**The host keeps each role in bounds, through files the adapter writes. The engine's tools check the role on the calls that matter.** tmb has no hook that checks a caller's role on every tool call, and the adapter holds no rules ([ADAPTERS.md](ADAPTERS.md#the-engine-never-names-a-host)).

```mermaid
flowchart TD
    A["Roles: written once, host-neutral<br/>worker: read, edit, run commands<br/>reviewer: read, run commands"] --> B["Host adapter, at init"]
    B --> C["Role files in the host's own format<br/>with the tools each role must never use taken away"]
    C --> D["The host enforces the tool list itself"]
    B --> E["Event wiring: agent start and stop, session start"]
    E --> F["Engine answers allow or deny from the record"]
    D --> G["Whatever got past: checks at close, the review, the merge gate"]
    F --> G
```

**A role file takes away only what the role must never use.**

- **Example 1.** The reviewer is given no tool that edits a file.
- **Example 2.** The worker loses nothing. Every other tool, a project's own included, stays.
- **Example 3.** A model per role is written into the role file by the adapter ([ADAPTERS.md](ADAPTERS.md#each-role-runs-on-its-own-model)).
- **Edge case 1.** The reviewer writes a file from its shell. tmb watches no file write. The check at the verdict (trustmybot/tmb#303, under [Reviewer](#reviewer)) covers it: the edited file leaves the folder dirty, and a commit moves its HEAD off the tip, so the verdict is refused either way.

**The engine checks every action against one permission table** ([PERMISSIONS.md](PERMISSIONS.md)).

- **Example 1.** The role is the one the caller gives. A subagent passes its own role. The main agent defaults to the planner.
- **Edge case 2.** tmb cannot prove which agent called. So a reviewer's verdict also needs its open run; the planner's ruling on a panel review needs none.
- **Edge case 3.** The host cannot deny an action. A later gate still holds ([ADAPTERS.md](ADAPTERS.md#what-the-host-can-deny)).

## Permissions

**Each role holds a set of permissions, and the engine checks every call against it.** Who may do what, and why, is in [PERMISSIONS.md](PERMISSIONS.md).

## Parallel sessions

**tmb records each session, as a [`sessions`](TRAJECTORY.md#sessions) row with the work it took, and schedules none. It gives every session the same record, and its tools tell the planner what it needs to stay out of another session's way.**

A parallel session is one session with the work it took. The host starts sessions and lists them. Messages between them are in [COMMUNICATION.md](COMMUNICATION.md).

- **Example 1.** Two sessions each start a task. Each task has its own branch and worktree, and both read the same open work at session start.
- **Example 2.** A new task's spec names a file that another open task's spec also names. The task still starts, and the answer names the other task.
- **Edge case.** Two tasks change the same file. There is no lock: git settles it, and a clash holds back only the later task's close.

### What the planner's prompt and tools give

| tmb gives | Rule |
|---|---|
| **The record as the handoff** | A session resumes from the record and needs nothing from another conversation. The planner records a goal as an issue once the user agrees its text, and each decision on its issue, so every session sees them. |
| **The open work at session start** | Whichever session started it: open issues with their newest decision (shown for orientation; the decisions in force are read together with `issue_get`), tasks in progress with their issue, feature branch, worktree and the current session of the [conversation](COMMUNICATION.md#3-every-session-has-a-name) each was started in, and pull requests that ended since the last session. |
| **A check of the feature branches first** | The planner's prompt has it add to an open feature branch rather than cut a second one for the same work. Feature names are unique in the record. |
| **Shared files named at task start** | When a file in the new task's spec is also in another open task's spec, the task still starts and the answer names those tasks. It is information, never a refusal. Only tasks in the same repo are compared. |
| **No lock, and no lost merge** | Each task has its own branch and worktree, so two tasks may change the same file. A fast-forward merge is refused when the feature branch moved under it: the engine rebases the later task and runs its checks again first. So git settles the overlap, and a clash holds back only the later task's close. |
| **A main folder no session switches under another** | The engine cuts and moves branches without checking them out. |
| **A report of the main folder at close** | The close lists what changed there since the task started. With several sessions that can be another session's edit or the user's own, so tmb puts nothing back and the planner raises the list to the user. |
| **A health check that finds what stalled** | An open code task no agent run is on, a run past its role's usual time, and a worktree the host's files do not wire. The planner's session start names the count in one line. |
| **One gate for all** | The gates and the review judge commits, not sessions. |

**Routine events only update the record; exceptions are derived from it and named once each.** A task closing or checks passing sends no message. The planner's open work gains a "Needs attention" section, read from the record at each session start with no store and no background process of its own: one entry per affected work, cause and evidence revision (the commit or event the condition rests on), with what resolves it, each on its own line but for missing outcomes. The causes are a failed task, a failed review at a feature branch's tip, a passing review the tip has moved past with no waiver, and an open issue whose work is merged while a required outcome is unmet or none is listed, or whose close was missed ([ISSUES.md](ISSUES.md#closing-an-issue)), or waits for the confirmation of [an outcome somebody else ticked](TRAJECTORY.md#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation), and an issue with [texts of the user's somebody else edited](TRAJECTORY.md#the-user-answers-somebody-elses-edit) that wait for the answer. The last two name how many, an issue has one entry for both, the texts first, and an edit in conflict with a change of the user's is not counted, nor is one on a pull request's comment, which is on no issue. Entries are ordered by cause (failed task, failed review, stale review, edited text, unconfirmed tick, missed close, unmet outcomes, missing outcomes), then newest work first, so a cut list drops the least urgent. All issues that list no outcomes share one line: how many, the newest three and the resolution; the dashboard keeps one entry per issue, in the same order. A run that may have stalled is not one: that is a judgment resting on no commit or event, and the open work names it apart ([TRAJECTORY.md](TRAJECTORY.md#10-stuck-work-is-listed-never-ended)). The same cause on a new revision stands in place of the old, a restart reads the same entries, and an entry is gone once its condition stops holding. The section is omitted when empty and never shown to workers or reviewers. Wake-ups the host induces, such as its notifications that a background task ended, are the host's: tmb does not count them as tmb calls.

### The planner's split

**The [tmb-parallel-sessions](../../prompts/skills/tmb-parallel-sessions/SKILL.md) skill guides parallel work.** The planner proposes a split and never starts sessions unasked. It reads each issue's likely files from the code graph and keeps issues that touch the same files in one session. It tells the user which overlaps it could not remove, and the user approves the split.

### What is left to the host

- Starting a session, a worker or a reviewer, and running several at once.
- Each session's end-of-turn report.
- Messages between sessions, of one host or several. BoToB carries them for planners ([COMMUNICATION.md](COMMUNICATION.md#6-planners-write-to-each-other-with-botob)).
- The list of running sessions.
- Permission prompts shown to the user.

Two sessions may both be planners.

### What tmb leaves out

- **No merge queue, session priority or merge order of its own.** The user decides what merges first by merging it first.
- **No file leases and no dependency between sessions.** Two sessions that changed the same file meet as an ordinary rebase or merge conflict.
- **No hub.** No session holds the state of the others.

## Agents a project creates

**A role the project creates is a real agent of the host, harnessed like the worker and the reviewer.** The planner creates it with a name, a purpose, its prompt and its permissions; the adapter writes its file in the host's format, and deleting the role removes the file. What it may do is in [PERMISSIONS.md](PERMISSIONS.md#4-roles-are-data), and how one is made in [4_EXTENDING.md](../flows/4_EXTENDING.md#created-agents).

- **Example 1.** The planner creates `designer` to draw a screen. Init and every later setup keep its file, and the planner starts it like a worker.
- **Example 2.** A designer agent calls tmb's tools with its role. The calls are checked against the permissions the designer holds, and its work passes the same gates.
- **Edge case.** The name is one of tmb's own, such as planner, bro, worker or reviewer. The create is refused: it would shadow the workflow's backbone.
- **On another host or a local model.** When `role_hosts` names another host for it, or it [starts by command there too](ADAPTERS.md#a-role-that-starts-by-command-on-the-planners-own-host), `team_role_list` carries `startOn` with the command that starts it, and its run is recorded the same way ([ADAPTERS.md](ADAPTERS.md#a-worker-or-reviewer-on-another-host), [A role on a local model](ADAPTERS.md#a-role-on-a-local-model)).
- **Runs.** A created agent's start is refused during a freeze and, when it has a [`range`](CONFIG.md#role_models), outside it ([what a range allows](ADAPTERS.md#each-role-runs-on-its-own-model)); its runs are recorded like a worker's, each naming its role and, in `runner`, the agent that ran it. Its skills are the project skills attached to it, recorded with each skill's row and listed in its agent file.

A consultant is one kind of created agent, created with `team_role_create`'s `consultant` flag. It keeps three rules:

- **Cannot write workflow state.** Its task, status, verdict and decision writes are refused, by a mark the engine keeps in the record, not by its prompt ([Consultants](../flows/4_EXTENDING.md#consultants)).
- **Writes analyses** as notes on the issue.
- **Advises, never decides.** The planner reports its analysis to the user, and the user decides.

## General planning and software delivery

The planner helps with any request. Separate the desired outcome, explicit constraints and proposed means. Respect firsthand knowledge while checking assumptions independently and explaining unfamiliar mechanisms. Routine advice needs a direct answer without repository records or engineering procedures.

For consequential choices, compare current alternatives against the outcome, including ownership costs and doing nothing. Seek contrary evidence. Try a representative workflow when safe and authorized, or consult independent user reports. Distinguish source claims from observations and state evidence limits.

Repository delivery uses the software planning skill. Its task start, checks, independent review and merge gates remain in force.
