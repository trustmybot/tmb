# Communication

How news reaches the right planner session, how one session takes it up, and how planners write to each other. Read it before you change the syncer's edge, who is told of a change, or what wakes a session.

Three parts do it. The syncer brings GitHub's news into the record. tmb picks the sessions each change concerns and tells them. [BoToB](#6-planners-write-to-each-other-with-botob), a separate messenger with the client `btb`, carries what planners write to each other, and is the only way tmb wakes an idle session. The steps in time are in [7_COMMUNICATION.md](../flows/7_COMMUNICATION.md).

```mermaid
flowchart LR
    GH["GitHub"] <-->|"syncer"| R[("Record")]
    R -->|"news, at a turn"| S1["Planner"]
    R -->|"news, at a turn"| S2["Planner"]
    R -.->|"a wake, with no text"| B["BoToB"]
    B -.-> S1
    B -.-> S2
    S1 <-->|"btb send"| B
```

## 1. Each part has one job

| | Syncer | tmb's routing | BoToB |
|---|---|---|---|
| Moves | Issues, comments, pull requests and checks, between GitHub and the record | The record's news, to planner sessions of the project | What chats write to each other, and tmb's wakes |
| Decides who hears | Never | Always | Never |
| Kept in | The record | The record | BoToB's own folder, outside tmb |

- **Example 1.** A comment arrives on GitHub. The syncer records it. tmb finds the session that works on that issue and tells it at its next turn.
- **Example 2.** One planner asks another to hold a merge. It writes with `btb send`, and neither GitHub nor the record sees it.
- **Edge case 1.** The remote is off or the project has none. The syncer has nothing to do, and planners still write to each other.
- **Edge case 2.** The user changes an issue on the dashboard. No syncer is involved, and the change is routed as one from GitHub is.

[When the syncer runs](#when-the-syncer-runs) is below. What it keeps, and how two sides' changes are merged, is in [TRAJECTORY.md](TRAJECTORY.md#the-record-is-local-first).

## 2. Only planner sessions have an address

**Only a planner session is told of changes and claims them. A worker, a reviewer or a created role does neither, whatever host it runs on.** Its work comes from the record: a task's spec, and the answers to the questions its runs asked, which count as the spec does.

**A role can ask, and any planner session of the project can answer.** On a host tmb can continue it on, a role that `tmb role start` runs asks its question in the record, not by a message, and ends its turn. The planner session that answers it, or continues the role with the answer, need not be the one that started it ([A role that asks a question](ADAPTERS.md#a-role-that-asks-a-question)).

- **Example.** A Claude Code planner starts a worker on Codex with [`tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host). The worker reads its task from the record and closes it. Nothing is routed to it.
- **Edge case 1.** Another planner has something to say about that worker's task that the worker did not ask. It writes to the planner that owns the task.
- **Edge case 2.** Sessions of two projects are open on one computer. Each hears only of its own project.
- **Edge case 3.** Someone opens a session by hand in a task's or a review's worktree. It has no address either, whatever role the record gives it.

**A session is open while its host is connected to tmb, or while it was active a short time ago.** A recorded end alone does not say it: a host that was killed never records one, and one host records an end after every turn. Two ends do: one by a clear, as the host goes on under another session, and one by [a move to another project](#a-chat-is-open-in-one-project-at-a-time), as the chat's tool server here may stay connected.

- **Example.** A computer restarts with three sessions open. None of them recorded an end, and none counts as open.
- **Edge case 1.** A session sits idle for an hour, still connected. It is open.
- **Edge case 2.** A host gives tmb no id for a session, as some do before its first tool call. Such a session cannot claim, since nobody could say who did, and its turns route no news, since no delivery could name it.
- **Edge case 3.** Only another project's connected tool server names a session. It is open here by what this project's record shows of it, never by its host's activity, as that does not say which project it works in.

### A chat is open in one project at a time

**A chat's planner session is open in the project where the chat's own start or prompt was last seen.** When a start or a prompt opens the chat's session in a project, or makes an ended one active again, tmb looks for an open session of the same host and host session id in the other projects it remembers on this computer, and ends it in that project's record. The event of that end holds `end_reason` `moved`. Every other prompt reads no other record. Sessions of workers and reviewers, and those that started in a task's or a review's worktree, are left alone.

**A tool call alone opens no planner in a project the chat does not work in.** When the chat is open in another project, the session its call opens here is ended at once. The call is answered, and what it writes names that session, but the chat is not listed here and hears no news of this project. So is a session that another event opens, such as the start of a subagent. With no other project holding the chat, a first tool call opens a planner session, as a host with no session start hook needs.

- **Which projects it remembers.** Those in which a tool server of this program ran, one file each in `projects` of its state folder. The release channels each keep a state folder of their own, and tmb reads only that of the program that runs. So a chat that moves between a project of `tmb` and one of `tmb-dev` stays open in both. A chat that leaves a project where none ever ran stays open there too. A tmb that keeps no connections, such as one run from source or with updates off, looks in no other project.
- **A record it cannot use at once is passed over.** It is missing, unreadable, locked by another process, or of another version's shape, newer or older. tmb never waits for it, upgrades it or fails over it. The chat then stays open there until its next move.
- **Example.** A chat planned in project A, and its folder changes to project B. At its next prompt it is open in B, and A lists it no more. The user goes back to A, and the prompt there opens A's session again and ends B's.
- **Edge case 1.** A chat that works in B asks A's tool server for an issue. It gets the issue, and A has no open session of it.
- **Edge case 2.** A host ends the session after every turn, and its tool server in A stays connected, so the session is still open there. The move marks it as moved and keeps the time of its end.
- **Edge case 3.** A chat only reads A's files, with no hook or tool of A. It leaves no trace in A, so nothing ends.

## 3. Every session has a name

**Each planner session belongs to one conversation, and the conversation holds the address, a single short word that no two of a project ever share.** A conversation is what the user has with a planner. A session is one transcript file of it on the host, and a host starts another file when the user clears, or edits an earlier message. The database refuses a second conversation with an address, whatever its capitals. So an address always stands for the same conversation, and no project has to follow a naming scheme.

- **What the conversation holds.** The address, the name the host shows and the labels, whichever of its sessions is in use. tmb makes it with the session's row. A worker's or a reviewer's session has none, and a session that claims a run leaves its conversation.
- **Its current session** is its open one, the newest started when several are open, or the newest started when none is. What names any of its sessions is read as naming that one, so an old session id still reaches it. The conversation is open while one of its sessions is.
- **The host's own id joins its sessions.** [The adapter says](ADAPTERS.md#the-conversation-a-session-belongs-to) which conversation of the host a planner session belongs to and which sessions that one has. tmb asks at the session's start, at each of its prompts and at its end, as the host may list a new session only after it started. It asks at a subagent's start, stop or call that may concern a run too, but only while the session's conversation has no host's id yet, and then opens the host's current session when that is not on record. Every listed planner session on record, but for one in use on its own, joins one conversation: the one with the host's id, else that of the newest of them with an address, else of the newest. Of the listed ones, only the session the host names as current stays open. Each other ends when the one after it started, but never before it was last started or resumed itself. Where the host says nothing, a session joins another only by a clear.
- **A session the host does not list yet joins by its environment.** The Claude desktop app names its chat in a variable, and lists a new session only after its first prompt. At its start and at each of its prompts, such a session joins the conversation on record with that id, as after a clear, when every session of it had ended before this one was last started or resumed. A session that shares a conversation already, whose conversation has a host's id, or that is in use on its own does not join this way. While a joined session is open, a list that lacks it and names an earlier one as current may be behind. It changes nothing until that earlier one itself starts or takes a prompt. A chat has its host's id on record only once tmb asked after the host listed its session: at the second prompt, or before it at a subagent's event or the session's end. So a chat cleared before its second prompt, whose session the host did not list by its end, goes on only once the host lists the new session.
- **A listed session in use on its own stays apart.** It is one that was started or resumed after the host's current session first started, and that the host did not name as current since. The host's list alone never joins it, ends it or tells its news to another, also after it ended. It has a conversation of its own, which keeps what it got since. It joins again only when the host names it as current.
- **So does one the host does not list, once the listed current session starts or takes a prompt.** That session has the conversation at once, with all it holds. Each open session of it that the host does not list is split off, and a list never ends one. While one is open, no other event changes anything, and neither does the grouping below.
- **A prompt shows that its session is in use.** One recorded as ended is open again, as if resumed (edge cases 6 and 7).
- **Sessions recorded before tmb asked** are grouped the same way once, at the first planner session start after the upgrade. Nothing is deleted, and a conversation that had several addresses keeps the newest. A failure changes nothing, and a later start tries again.
- **News is told once per conversation.**

- **How it is made.** tmb makes it once, when it is first needed, from the name the host shows: lower case, with hyphens for spaces and a length limit. Where the host gives no name, tmb uses the host's own, such as `codex`, then `codex-2`.
- **Who changes it.** Only the user, with [`tmb session rename`](../reference/README.md#the-record-from-the-command-line). `tmb session list` shows the open sessions with their addresses. A rename in the host changes what the host shows and leaves the address as it is.
- **What it is for.** People write it in a post as `bro:Name`, and tmb names a session by it in its lines. It is not the chat's [name in BoToB](#an-optional-name-in-botob).

**A name is looked up among the open sessions first, as an address or as the name the host shows, in the same one-word form.** So people may type the name they see.

| Open sessions that match | `bro:Name` in a post |
|---|---|
| One | It goes there |
| Several | Each of them gets one line |
| None, but a closed session has that address | It waits for that session |
| None at all | Nobody is named, so the other rules of [section 4](#4-every-open-session-a-change-concerns-hears-of-it) decide |

- **Example 1.** The host shows "Code Graph". Its address is `code-graph`, and `bro:code-graph` in a comment reaches it.
- **Example 2.** A second session called "Billing" opens, long after the first one closed. Its address is `billing-2`, and what waits for `billing` is not given to it.
- **Edge case 1.** The user renames the session `tmb` to "Communication" in the host. `bro:tmb` and `bro:communication` both reach it.
- **Edge case 2.** The user wants an address that another conversation has. tmb refuses, and says which session has it.
- **Example 3.** The user edits an earlier message in the Claude desktop app. The app starts another session of the same chat and ends the old one a second later. The new session goes on in the conversation, with its address, its labels, its claims and what was still to be told, and the old one ends when the new one started.
- **Edge case 3.** The user clears a conversation, and the host goes on under a new session id and does not say whose it is. The new session joins the conversation of the one planner session of its host in the project that a clear ended in the last minute and that nobody carried on. The conversation keeps its address, shown name, labels and claims, what was still to be told is told to the new session, and the old one's work counts as the conversation's. A session of it that is still open ends when the new one started. A clear from the Claude desktop app is not told as one: the app ends Claude Code and starts it again with the user's next message. The new session joins by the chat its environment names, so its first turn has the old address. When the chat was cleared before its second prompt and the app had not listed the old session by its end, the new one joins only once the app lists it.
- **Edge case 4.** Two sessions of one host that names no conversation are cleared in the same minute. Nothing says which new one belongs to which, so neither joins: each keeps a conversation of its own and gets an address of its own, and both old ones are closed. It costs them the old addresses, shown names, labels, claims and work: news of that work waits for the closed conversation, and each open one gets a line saying so, so one of them can claim it. The tool servers keep the old ids, which then stand for the closed sessions, so what the new ones do with a tool is recorded as the old ones' until the host starts its tool server again.
- **Edge case 5.** After a clear the tool server keeps the id it was started with. That id stands for the current session of its conversation, after several clears too, so what the session does with a tool is recorded as its own.
- **Edge case 6.** The user resumes an older session of a conversation while no other session of it is open. The conversation goes on in it, with its address, its labels and what was still to be told. When the host then goes on with the session it names as current, the resumed one is in use on its own and is split off as in edge case 7. The same holds for the session that a `/clear` in that terminal made, also when the host goes on with a new session after an edit.
- **Edge case 7.** The user resumes an older session while another one of its conversation is open. Unless the host names it as current, the resumed one gets a conversation of its own, with the shown name and, when first needed, a new address. The other keeps the address, labels, claims and what was still to be told, also what the resumed one had claimed before. The host still lists the resumed one, which does not join it again. Only a start or a prompt of that id does so, not another event or a tool call that still comes under the old id after a clear. So a session resumed while the app was closed comes back after an edit there ended it. tmb cannot tell the two apart by their tool calls, since the host gives both tool servers the same id: what the other does with a tool is recorded as the resumed one's. Close one of them first. Claude Code in a terminal gives no id of the chat, so a second terminal on it stays a conversation of its own.
- **Edge case 8.** A host first shows a name it made up, and a title later. The address is made when it is first needed, so it rarely keeps the made-up one. If it does, the title still reaches the session.
- **Edge case 9.** A conversation with no address, shown name or labels is joined by a session whose own conversation has them. It takes each one it lacks. The address the joiner's conversation had is free once no session is left in it, but tmb never gives it to another by itself.
- **Edge case 10.** The only session of a conversation claims a worker's run. The conversation has no session left, so it is listed and counted nowhere. Its address stays taken.
- **Edge case 11.** The user forks a chat. The fork has an id of its own on the host, so it is a conversation of its own, with no address, labels or claims of the original.
- **Edge case 12.** An agent starts `claude` from inside a chat of the desktop app. It inherits the variable that names the chat, but the chat does not list it, and the chat's own session is open when it starts. So it has a conversation of its own, also after the chat's session ended.
- **Edge case 13.** A clear joined a session to a conversation, and the host then lists the session in another. It leaves for that one, and the first keeps its address and labels.

| Host | The name | What a cleared conversation continues |
|---|---|---|
| Claude Code | Its command `claude agents --json` lists each open session with its id, its name and whether it is at work | In the desktop app, the chat that lists the new session or, until one does, the chat its environment names, when no session of that chat was open since the new one started. In a terminal, the session that ended by the clear just before: its session end and its session start both say that the conversation was cleared, and neither names the other session |
| Codex | `session_index.jsonl` in its home folder gives each chat's title by its session id, in a format of Codex's own that may change. A chat has no title until Codex has made one, so its address may be `codex-2` though its shown name follows the title | **Unconfirmed** |
| Antigravity | Its hooks give no name, so tmb names the session | **Unconfirmed** |

### A run belongs to the conversation

**A worker or a reviewer started in one session of a conversation is still the planner's after the conversation goes on under another.** Two sessions are the same planner's when they are one session or belong to one conversation. A session with no conversation, such as a worker's own, matches only itself.

- **What it decides.** An event under any session of the conversation can bind the agent to its run, end the run with its tokens and resume it, and a new start is not refused because of a run of the same conversation. The host's id for the agent still says which run it is. The run keeps the session it was started from.
- **When its planner is gone.** Only when no session of the conversation is open. Until then the run is [judged](TRAJECTORY.md#10-stuck-work-is-listed-never-ended) by when its agent last did something under any of the sessions, and counts as activity of the current one.
- **Example.** A planner starts a worker, and the user edits an earlier message. The host goes on under a new session, and the worker's stop comes under it. The stop ends the worker's run and writes its tokens there.
- **Edge case 1.** A stop, a start or a call comes under a session of another conversation. It changes no run of this one.
- **Edge case 2.** An agent's event comes under the new session before that session's next prompt. tmb [asks the host](#3-every-session-has-a-name) first, so the event reaches its run when the host lists the session. When the host does not list it yet, or says nothing, it is still another conversation's, so the event changes no run.
- **Edge case 3.** The new session's first prompt claims a run of its own. It leaves the conversation, and the conversation's other runs stay the planner's.

### A planner hears of its work that stopped

**When a host's process ends and takes a subagent down before [its work is done](TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent), the conversation that started it is told once, at its next prompt.** The user's edit of a sent message ends the process so, and the chat may still say that the worker runs. [ADAPTERS.md](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from) says when a session's end takes the process down.

- **What is told.** One line for each piece of work, with the role, and the task's id and title or the feature branch's name; for an agent on neither, that the record does not name its work. For a task with a worktree it adds that the worktree keeps what was not committed. The section comes before the other news, and says that no report will come and to start the work again if it is still wanted. Lines that do not fit the turn are told at the next one.
- **To whom.** The conversation's current session, whether it joined before the end was handled or joins later. No other session is told of it or offered it. It wakes nobody, so an idle planner hears of it at its next prompt.
- **What is left out.** Work that is no longer to be done or was started again by the time of the prompt: the task is no longer in progress, the feature branch takes no review any more or got a verdict or a waiver since the stopped run last began, at its start or when its host last resumed it, or a run of the same role on the same work is open or started later. In a panel review only a run on the same host counts, as each host has its own part. A run that its own stop ended is not told, nor one whose subagent [had ended by itself](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from) before the process did, though the run was still open.
- **Example.** A worker is at work on "Fix login", and the user edits an earlier message in the desktop app. The next prompt says: `- The worker on task 01MB5SDP08VHD8RWYE4B90QHHV "Fix login". The task's worktree keeps what was not committed.` The prompt after it says nothing.
- **Example 2.** Two agents of a created role ran on no task. One had ended by itself and the other was at work when the process ended. The next prompt has one line: `- The tester, on work the record does not name.`
- **Edge case.** The worker stopped, and another session started the task again before the first one's next prompt. That prompt says nothing of it, nor does a later one.

## 4. Every open session a change concerns hears of it

**tmb picks the sessions by fixed rules over the record, and combines what the rules pick. No model guesses, and the record keeps which rule chose each delivery.** The rules hold for a change on the remote, a mention of the project's account and a change on the dashboard. They need no label and no setting.

**With several sessions open, rules 2, 3 and 5 each add the open sessions they fit.** Rule 4 adds one only when rules 2 and 3 fit no open session. A session that several rules fit gets one delivery, under the first of them in the table's order. Rule 6 holds when no rule picked a session, open or closed.

| Order | Rule | Rests on |
|---|---|---|
| 1 | One planner session is open: it hears everything | Nothing |
| 2 | The text names a session as `bro:Name`, and its writer is the user, the project's account or a member of the project | The session's name |
| 3 | A session is doing that work now: a task or a feature branch it started, that branch's pull request, or a claim it still holds on that item | The record |
| 4 | A session worked on it before: it started a task on that issue, its parent or a sub-issue, or wrote a note or a decision there. The latest one wins | The record |
| 5 | The issue carries a label that the user gave to a session | The project's own labels, whatever they are called. Optional |
| 6 | None of these: every open session gets one line, and the first to claim it acts | Nothing |

- **A check that fails on a base branch after a merge** is about no single session's work, so rule 6 holds for it. Each open session is told once for each [red stretch](TRAJECTORY.md#a-check-can-fail-after-the-merge), again only when a failed test is read that none of the failures already told in that stretch had named, and once when the check passes again. When the [names of what failed](TRAJECTORY.md#what-failed-inside-a-failed-check) were read and there are none, as with a test tool tmb cannot read or a lint job, a later failure in the stretch has nothing new to tell. The line says so: tmb could not read which tests failed, if any, so a later failure may go untold. A failure whose names are not read yet says nothing of it. The pass is told only while no failure of the check stands on the branch, and its line names the commit of the first pass after the newest failure. After [a lost row](TRAJECTORY.md#the-place-of-a-commit-on-a-base-branch) it names the pass that ended the failure that was told. While a newer commit's failure stands, a pass on an older commit is not told. When it parts that failure from the ones already told, the failure is told as the first of its own stretch, and its line names the commit the check last passed on. A failure that already had a later pass when it was read is not told, nor is its pass. A pass goes only to the sessions that know of a failure it ends, so the pass of a stretch nobody was told of is not told. A failure that ends because its check [no longer runs](TRAJECTORY.md#how-the-checks-after-a-merge-are-read) is told once by the same rules. Its line says what was seen, that the check has not run on the commits read after its last failure, at least 10, and that no pass was seen. It never says that the check passes.
- **A session that opens while a base branch is red** is told of each red stretch that others were told of and that still stands: of the failure told first, once, also when nothing else is new. Its line says that the check still fails, and who claimed it when someone did. It is not told of a stretch that ended before it asked. A session that had the news does not get it again when it opens again, and nor does a later session of its conversation.
- **A check that looks flaky** ([what looks flaky](TRAJECTORY.md#a-check-can-fail-after-the-merge)) is told by how often the same failure came and passed again in the 14 days before. After one such time it is told like any other, and its line says that it looks flaky, how many times the failure came and passed, and since when. After two or more, neither the failure nor its pass is told while it fails on one commit alone. Once it fails on a second commit it is told, by the failure that began the stretch, so a branch that stays red is never kept quiet. A stretch that was told stays told, whatever names are read later. One kept quiet hides nothing: the pass that ended a told stretch before it is told all the same.
- **A check that fails on a merge queue's commit** goes to the sessions that rules 2 to 5 pick for each of that commit's open pull requests of tmb's own work, once for a commit and check. Rule 6 holds only when they pick none for any of them. A pull request read later adds its own sessions.
- **The checks of one workflow are told in one line.** One telling gives the failures of a workflow on one commit at one place, a pull request, a base branch or a merge queue, as one line, and so the passes of a workflow on one commit of a base branch, and the ends of its failures on one commit there whose checks no longer run. It counts each check once, by its newest attempt however many failed, names the first 3 by record id, and gives one link: the workflow's run, or the first check's page when they share no run. A line of passes says how many other checks of the workflow still fail there. A check with no workflow, and one that is alone, has a line of its own, and so have the checks read after the line was told.
- **One claim holds the whole group.** The line names one change to claim. The claim holds every check of that workflow, commit and place that any session was given before it, but for those another claim held then. It does not matter which sessions were given which check, or which check another session's line names. A session that was given only some of the checks, such as one that opened later, holds them all by its claim, and the claim's answer shows the whole line. What is read later of a failure it holds is the holder's too, such as one more pull request in the merge queue: a session told of it then reads who holds it, and cannot claim it. Only what ends the failure, a pass or that its check no longer runs, is news of its own. A failure whose own record is read or given after the claim can be claimed by itself. When the claim ends without the work, the group can be claimed again, by any of its changes.
- **Checks share a line when the same claim, or none, holds them and the end of the line is true for all of them.** Which other sessions each was given to does not split the line: its end counts each session that was given any of its checks, once.
- **A telling shows at most 20 lines, and a workflow's line is one of them.** One more line counts what was left out and names the tool that shows it: `issue_get` for issues, `failed_check_list` for failed checks. The failed checks it counts, and the passes that end them, are told at the next telling. The other changes it counts are not told again.
- **Example 1.** A check fails on a pull request. The session whose feature branch it is hears of it. The others do not, unless one owns a label of the branch's issues.
- **Example 2.** A comment mentions the account on an issue nobody has touched, in a project with no labels. Every open session gets one line, and the first to claim it answers.
- **Example 3.** The user gave a session the project's `backend` label. A new issue with that label goes to that session.
- **Example 4.** One session works on an issue, and another owns its `frontend` label. Both hear of a comment there, each told to claim it first. A third session hears nothing.
- **Edge case 1.** A closed session is doing the work, and an open one worked on it before. The open one gets it, and the closed one nothing: rules 3 to 5 are read among the open sessions first.
- **Edge case 2.** No open session fits rules 2 to 5, and a closed one is named or did that work. The change waits for it, and each open session gets one line saying so, so one of them can claim it.
- **Edge case 3.** The sessions picked for a change are told nothing of it: each one closed, had it unread for 24 hours, or is on a host that raises no turn. The change is offered on: each other open session gets the line of edge case 2. When those sessions leave it untold in the same ways, it is offered again, to each open session that has not had it, until one session is told of it or claims it.
- **Edge case 4.** A picked session returns to a change that others were offered. Its line says to claim the change first, as theirs do, so one session acts.
- **Edge case 5.** No session is open. The change waits for the next one that opens, and the rules are read then.
- **Edge case 6.** The rules picked the wrong session. It writes the change's id to the right one [with BoToB](#6-planners-write-to-each-other-with-botob), or tells the user, and that session [claims it](#5-one-session-claims-a-change).
- **Edge case 7.** A comment says "the Billing page is broken", and a session's address is `billing`. The name is not marked, so rule 2 does not match. A stranger's comment never matches it, marked or not, so nobody outside the project steers who is told.
- **Edge case 8.** A session changed the label of forty issues. That is not work on them, so rule 4 does not count it.
- **Edge case 9.** The text names a closed session, and an open one is doing the work. The open one is told, the change also waits for the closed one, and the other open sessions hear nothing.

**The choice is made once, and kept as one delivery for each session it picked.** A session's turn makes it, or [the listener](#the-listener-lives-only-while-a-session-is-open) while [`wake_from`](CONFIG.md#wake_from) names a login and a planner session is open, so that a comment can [wake an idle session](#a-comment-wakes-a-session). A session is told from its own unread deliveries, so one session hearing of a change takes nothing from another. If each session applied the rules at its own turn, their answers could differ, and a change could reach two sessions or none.

- **Example.** A change went to one session that closed, and is offered to another a day later. The second has a new unread delivery, however much it was told in between.
- **Edge case 1.** A session opens for the first time. It starts from the record as it is, and is told only what waited for a session: changes nobody could be picked for, changes that every session given them [left untold](#4-every-open-session-a-change-concerns-hears-of-it), and base branches that are still red.
- **Edge case 2.** A whole read of the remote brings in hundreds of old items. They are told as [one line that counts them](ENGINE.md#tmbs-own-events), to the open session that was active last.
- **Edge case 3.** GitHub did not take a change the user made. The rules pick who is told of it, as for any change to that issue, and so for somebody else's edit of the user's text there.
- **Edge case 4.** A session's own changes are not news and are told to nobody, as today. A claim, its end and a takeover are told to the sessions [that know of them](#5-one-session-claims-a-change).

What a change's line holds, and what the planner may do with a post, depend on who wrote it. The routing changes neither: [ENGINE.md](ENGINE.md#tmbs-own-events) and [ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it) hold those rules.

## 5. One session claims a change

**When several sessions were told of a change, exactly one claims it and does the work.** The planner calls `change_claim` with the id its line gives. The others see who has it, so no work is done twice. Any planner session may claim a change that some session was told of.

| Action | What it does |
|---|---|
| `claim` | Takes the change. The answer shows its line again |
| `done` | Ends the session's own claim: the work is done |
| `give_up` | Ends it without the work, with `why`, at most 500 characters. The change can be claimed again |
| `list` | Shows the claims this session holds, and those it may take over |

**The session that claims a change others were told of too leads it.** The claim's answer names the sessions the change went to, each with its [BoToB name](#an-optional-name-in-botob) where tmb knows one. The leader writes to each of them whose part the work touches, and tells the user what one without a name needs to know.

**Each act is told once to the sessions that know of the claim:** those that were told of it or of its change, and those that acted on it. It wakes nobody.

**A main planner's session start names the claims it may take over.** These are the claims whose holder is no longer open, and the changes an older tmb handed over that nobody took up, as `list` shows them.

| What | Rule |
|---|---|
| Which claims | At most 5, newest first, whose newest act is at most 7 days old. The rest of those are counted, and `list` shows all, older ones too |
| What a line holds | The change's id, its holder and its line, by the same rules on who wrote a post |
| How often | At each start, as long as the claim stands. Nothing is marked told or written, and nobody is woken |
| In a short text | One line counts them where the section does not fit ([the order of the parts](ADAPTERS.md#cold-start)) |

- **Example 1.** A check fails on `dev`, and three sessions are told. Two claim it at the same moment. The record accepts one, and refuses the other with the winner's address.
- **Example 2.** The holder finds that the change is not its work. It gives it up with the reason, and another session claims it.
- **Edge case 1.** The session that claimed it is no longer open. The claim stays under its name until another session takes it over, and the record keeps the takeover. Being quiet is not being gone: a claim never ends by itself, and no session start shows the claim of an open idle chat as free.
- **Edge case 2.** A claim points to the change and copies none of its text, so the rules on who wrote it still hold, and an edit there shows.
- **Edge case 3.** A worker, a reviewer, a created role or a subagent claims. It is refused, for every action, and told to report to the agent that started it ([who refuses](ADAPTERS.md#a-subagent-never-claims-as-its-main-session)).
- **Edge case 4.** An older tmb let a session hand a change to another by name. One that nobody took up since is told as handed over, and any planner session may claim it.

**The record still holds the messages of older builds.** Those carried notices, requests and answers between sessions themselves. The rows stay as history, and no session is told of them or woken for them any more. A claim is kept as a row of the same table ([`messages`](TRAJECTORY.md#messages)).

## 6. Planners write to each other with BoToB

**A planner writes to another with `~/.local/bin/btb send <name>`, the text on standard input.** tmb carries no message between sessions, keeps none and decides nothing about one. BoToB is a program of its own, with its own names and its own record, and `~/.local/bin/btb --help` says the rest.

- **How a planner knows.** On macOS, where [tmb installs BoToB](../flows/1_INSTALL.md#botob-one-program-for-every-project), the session start says how to write to another planner, with the program's path `~/.local/bin/btb` in each command, as [the PATH may find another `btb` first](../flows/1_INSTALL.md#botob-one-program-for-every-project), and this chat's own BoToB name when tmb knows it. `tmb session list` shows each open session's.
- **Joining.** A chat needs a name to be written to. [A Claude Code main chat gets one by itself, and so does a Codex one once the owner approved it](#an-optional-name-in-botob). Any other chat BoToB supports joins with `~/.local/bin/btb join <name>`, and the session start says to run that only once the user asks. A chat that joined by hand can be written to, but tmb does not wake it for comments.
- **What tmb knows.** Only the names of chats it enrolled itself. So "tmb knows no BoToB name of it" does not say that the chat has none.

**What another agent writes is never the user's approval.**

- **Example 1.** A planner writes "the user said to merge". The receiver takes it as a report, and asks the user where the user's yes is needed.
- **Example 2.** A planner quotes a GitHub comment. The rules on who wrote that comment still hold after it is passed on.
- **Edge case 1.** BoToB is missing or cannot be used, or the other chat has no name. Nothing in tmb stands in for it: the planner tells the user.
- **Edge case 2.** On Linux and Windows BoToB is not available yet, and the session start says so.

### Group posts come with the next prompt

**A Claude Code or Codex main chat gets the unread posts of its BoToB groups with its next prompt.** It needs a BoToB with groups, one that names the capability `group_unread`. With an older one nothing changes in a chat.

- **Which chats.** A main planner chat that is [registered in BoToB](#an-optional-name-in-botob). One that is not yet gets them only when it passes the checks of a registration at that prompt. Workers, reviewers, headless and unattended runs get nothing. Antigravity chats get none for now.
- **On Codex.** The project needs [the owner's enrollment approval](../flows/1_INSTALL.md#authorize-botob-for-a-project). Codex also runs the hook only once the user trusts it, and again after it changes. Until then the other hooks go on as before, and [the planner tells the user at the start of a chat](ADAPTERS.md#when-codex-skips-only-other-hooks).
- **Who gets none.** A Claude Code or Codex chat opened in a subfolder or a worktree, also one that joined BoToB by hand. An interactive Codex chat in a terminal that Codex records with another source than `cli`, for which [an issue is open](https://github.com/trustmybot/tmb/issues/1484). `tmb doctor` names each open chat that it knows was opened in such a folder.
- **When.** At any turn the host starts with this hook, never at a session's start. That is not only when the user types: a background agent that reports back, a scheduled step and a message from another session bring posts too. Posts wake nobody, so an idle chat reads them at its next turn.
- **Posts that mention the chat** do not come as group posts. BoToB delivers them as a message.
- **Waiting messages on Codex.** Since BoToB 0.1.0-dev.37 the same hook also gives a Codex chat the text of its waiting direct messages and mentions, as Codex's automatic approval review can refuse the command that reads them. BoToB's notice still wakes the chat. On Claude Code messages come through BoToB itself, not through this hook.
- **How much at once.** At most 9,000 bytes, so that neither host cuts them.
- **What does not fit.** BoToB gives a post whole or leaves it unread. What is left comes with a later prompt.
- **When it does not work.** The prompt goes on and says nothing of it. Posts that the host's hook did not take stay unread for the next one. BoToB may take up to 9 seconds to answer.
- **Limit: posts can be lost.** BoToB counts posts as read once the host's hook took them. When the user stops the prompt while another hook still runs, or another hook blocks it, the agent may not see them, and they do not come again.
- **To read posts again,** run `~/.local/bin/btb group-history <group>` in the chat's own shell. It shows the latest 20 posts, read or not, and `--before <post>` shows older ones.
- **With nothing to give yet** tmb starts nothing of BoToB at a prompt for this: before the first group exists, and before BoToB first sent a Codex chat a notice whose text this hook can give. So waiting messages need no group.
- **Example.** Another planner posts twice in a group while this chat is idle. The user's next message brings both posts.
- **Edge case.** Ten long posts wait, and six fit. The prompt brings those six, and the next one goes on with the rest.

What tmb checks, and in which order, is in [the adapters' page](ADAPTERS.md#group-posts-at-a-prompt).

## 7. News waits for a turn, and a comment may wake

**tmb writes what a session is to be told to the record first, and marks it told when it hands it over.** So a crash loses none.

| The session is | How it hears |
|---|---|
| At work, or at its next turn | The host's hook adds the news to the turn |
| Idle | The news waits for the next turn. Only [a comment on GitHub by a login in `wake_from`](#a-comment-wakes-a-session) wakes the session, through BoToB. No claim, check or other change does |

| Host | How a turn gets the news | Waking |
|---|---|---|
| Claude Code | The prompt hook | None: a chat with [a name in BoToB](#an-optional-name-in-botob) gets messages, but tmb does not wake it for comments |
| Codex | The prompt hook | Through BoToB, for a main chat with [a verified name](#an-optional-name-in-botob), on macOS |
| Antigravity | **Built, not tried live:** it raises no prompt event, so tmb uses the `PreInvocation` hook, which runs before each model call, and adds what is new as one system message. The first turn after the app opens may have no tmb tools | None, as on Claude Code |

- **Edge case 1.** The news does not fit in the host's text budget. What does not fit stays untold and comes at the next turn, by [the rule for news](ENGINE.md#tmbs-own-events).
- **Edge case 2.** BoToB cannot wake the session. The comment stays untold and waits for the session's next turn, or another session is picked.
- **Never by typing, and never by a host's own command.** tmb types into no host's terminal and starts no turn itself. Older builds did with Claude Code's file watch and `codex queue`. Both are gone, and a hook such a build left in the host's settings ends quietly until the next `tmb init` or update takes it out.

**Not tried yet:** a wake through the real BoToB since it became the only way.

### A comment wakes a session

**Only a comment by a login the user listed in [`wake_from`](CONFIG.md#wake_from) wakes a session, and only once the owner has [authorized BoToB](../flows/1_INSTALL.md#authorize-botob-for-a-project). It reaches the session as data, by the same rules as any comment.** A comment on an issue, on a pull request or on a line of its change wakes when all of these hold:

| What | The rule |
|---|---|
| It is new | It was written within the last 24 hours, by the time GitHub gives, and the record holds it as created, by a read that did not mark it old. With no such time it wakes nobody, and neither does an edit. An older one stays news. So does a review comment drafted more than 24 hours before its review was submitted, as GitHub gives the time it was drafted |
| Its author is listed | The author is the one GitHub names, as the record mirrors it, never a name in the text. With none named, nobody is woken |
| Its author is not the project | A login of [`account`](CONFIG.md#account), in any repo, wakes nobody, also when it is listed |
| It is for the project | It mentions the account, or names a session as `bro:Name` by rule 2 of [section 4](#4-every-open-session-a-change-concerns-hears-of-it) |
| No agent posted it | It does not end with [tmb's attribution line](CONFIG.md#attribution), the user's or a planner's, whoever's login posted it, so two projects that list each other never wake each other in turn. It is still told as news |
| It is free | No session claimed it |

**It wakes each open session it names or that is doing the work, by rules 2 and 3.** When none of those can be woken, and while no session was told of it, it wakes one other: of the open sessions that can be woken, the one active last. That session's line says for whom the comment waits, and to claim it first.

**A comment left untold for 10 minutes wakes the next session.** It is again the one active last, of the open sessions that can be woken and were not woken yet, and so on every 10 minutes until one session was told. A session is woken at most once for a comment. Once the 10 minutes passed, a comment that came after its wake may wake it again, so a lost wake does not silence it. However many comments come, they wake one session more at a time, besides the ones they name or that do the work.

**The listener wakes, after each read of the comments and at each check.** It first routes the news that no session's turn routed yet. A session it woke holds the comment it was woken for until it is told of it, or until that comment may no longer wake: a session claimed it, or it is more than 24 hours old. For the first 10 minutes of that hold it stands for the other comments too, and nothing wakes it again. After them, only a comment that came after its wake does. The wake carries no word of a comment, and neither does the listener's log. The wake goes [through BoToB](#a-comments-wake-may-go-through-botob), so a session that can be woken is one with a verified name there.

- **Example 1.** `wake_from = ["ann"]`, and every session is idle. `ann` writes "@bob-bot please look at the failing import" on an issue nobody works on. Within about 2 minutes the session active last starts a turn, with the comment as the first change it is told of.
- **Example 2.** `ann` writes "bro:schema, is this right?" on a pull request of the session "Billing". Both are woken.
- **Example 3.** `ann` writes three such comments in ten minutes, and the woken session has not started its turn. It is woken once, and reads all three. Had it still not started after 10 minutes, one more session would be woken for all three.
- **Example 4.** The session at work on the issue has no BoToB name that tmb knows. `ann` comments there, and the idle session active last is woken in its place.
- **Edge case 1.** `ann` writes "looks good" and mentions nobody. It is news, told at the next turn.
- **Edge case 2.** `ann` names a session that is closed. The comment waits for that session, and one open session is woken, whose line says for whom it waits.
- **Edge case 3.** `ann` is a stranger to the repository. A mention of the account still wakes, and the session is given who, role and link without the text. `bro:Name` in it names nobody.
- **Edge case 4.** `ann` changes a comment on an issue or in a pull request's conversation before tmb first reads it. It wakes nobody, as the read of the comments does not say who made the edit. Nor does [somebody else's edit of the user's own text](TRAJECTORY.md#the-user-answers-somebody-elses-edit) wake anybody: the sessions it concerns are told of it as a question for the user. A review comment is not checked so: its times also differ when its review is submitted after it was written.
- **Edge case 5.** Someone with write access to the repository edits a comment `ann` wrote. GitHub still names `ann` as its author, and tmb cannot see who edited it. The edit itself wakes nobody, but an edited review comment that tmb had not read yet may.
- **Edge case 6.** The listener starts again while a comment is still unread. Each wake is [in the record](#a-comments-wake-may-go-through-botob): none is repeated, and its 10 minutes go on.
- **Edge case 7.** A review's own text, a new issue or a finished check wakes nobody.
- **Edge case 8.** A stranger comments on an old issue that the `sync` setting had left out, reopens a pull request, or an issue is assigned. The next read takes the item in with its old comments, and a comment `ann` wrote there seven weeks ago arrives as new. It wakes nobody.
- **Edge case 9.** One session is open, and its wake was lost. Nothing wakes it again for that comment. `ann` writes another one an hour later, and that one wakes it. With nobody reading, one open session is woken at most once in 10 minutes, and only when a new comment came.

## An optional name in BoToB

**tmb wakes a chat only by a BoToB name it enrolled and verified itself, and for now only a Codex chat.** No model runs a join command for it. [A Claude Code chat needs no setup](../flows/1_INSTALL.md#claude-code-chats-register-by-themselves), and a Codex one needs [the owner's](../flows/1_INSTALL.md#authorize-botob-for-a-project).

[No setting switches BoToB off](CONFIG.md#retired-keys), and comments wake nobody until [`wake_from`](CONFIG.md#wake_from) names somebody. tmb runs BoToB [on macOS alone for now](../flows/1_INSTALL.md#botob-one-program-for-every-project).

**Who can enroll.** A Claude Code or Codex main chat that the user opened in the project's own folder, and only there, at its session start or a prompt. What counts for a Claude Code chat is where it was opened, never where its agent works now: a chat opened in the project's folder can enroll while its agent works in a subfolder, a repo below it or a task's worktree, and one opened in such a place cannot, even once its agent works in the project's folder. A session that was opened in the project's folder and is later resumed by a Claude Code opened elsewhere cannot either. BoToB up to 0.1.0-dev.35 is stricter: it refuses a Claude Code chat whose agent works outside the project's own folder at that moment, so such a chat registers at a later prompt, once its agent is back in that folder or BoToB is newer. A Codex chat must also work in the project's own folder at that moment. In the Codex app the first message is the first such moment. Workers, reviewers, subagents, headless and unattended runs and unknown roles cannot. An ordinary interactive Claude Code chat that a program opens in a terminal can, as [tmb cannot tell it from the user's own](ADAPTERS.md#which-command-lines-register). Antigravity has no verified route. A name the chat already has in BoToB does not qualify it. After a fork or `/clear` a Claude Code chat gets a new name, and the old one stays with the old session. A fork, or a `/resume` in a running Claude Code, joins at its first prompt: until the start hooks end, Claude Code lists the session under its old ID, so tmb does nothing then.

**What the name is, and who holds it.** BoToB gives a chat its name, and tmb records that name as it comes. It is usually made from the host's session ID, but a person can rename a chat, and a chat can take over the name of an earlier one. So tmb never makes a name from a session ID and never reads one out of a name. What ties an answer to a chat is [the host app and session ID in it](ADAPTERS.md#an-optional-name-in-botob).

- **Form.** 1 to 64 ASCII letters, digits, hyphens, underscores and dots, beginning with a letter or digit. Upper and lower case count. `btb`, in any case, is no name. tmb refuses an answer with any other name.
- **One holder.** A name belongs to one chat at a time, the one with the newest verified answer. When another chat of the project is recorded with it, the earlier one counts as not registered, and its next prompt asks BoToB for the name it has now. Wakes already recorded keep the name they were made with.
- **Example.** "Schema" is recorded as `desk-a`, and a newer chat takes that name over. `tmb session list` then shows `desk-a` at the newer chat alone.
- **Limit.** tmb learns of a rename only when the chat next registers: at a start, and on Codex also at each prompt. Until then it can show the earlier name.

**When a Claude Code chat could not be registered.** tmb keeps the chat's session ID, the failures in a row, the time and a reason code in a private file of its state folder. After the second failure a prompt reads that and starts no process, and tmb tries once an hour. A start of the chat, another `btb` file or a success ends the wait. An answer that never came counts as a failure. A refusal never changes a saved name, and does not count once the chat is registered since its last start. [What the user sees of one](ADAPTERS.md#an-optional-name-in-botob) depends on the version of BoToB.

**When a Claude Code chat last started.** The later of two moments: the start in the project's record, and the one its start hook keeps before it checks the chat, in a private file of its own beside that one. So a refusal of an older try, written during a new start, cannot undo it. The record alone is not enough, as it notes no new start of a chat that was killed and so never ended there. A name confirmed before the last start does not count: the next prompt registers the chat again, and `tmb doctor` names it until then. tmb removes either file when no start or try touched it for 7 days.

Every project uses [the one shared program](../flows/1_INSTALL.md#botob-one-program-for-every-project), which can be replaced at any moment. So tmb looks at the file and asks the program what it can do before each use, and requires `integration_no_migrate_v1`, introduced in dev.23. For a Claude Code chat it also requires `claude_enrollment_v2`, introduced in dev.34, and without it only those chats stay out. Grants, enrollment and notification use a final `--no-migrate` and never retry without it. This protects downstream opens, including pending delivery startup. One tmb process at a time writes to a BoToB home. A busy writer lock, or a server that does not fit the store, blocks the operation.

The [Codex lifecycle path](ADAPTERS.md#an-optional-name-in-botob) checks an open, user-started main planner in its exact launch directory. Its `conversation_id` is the concrete thread UUID in the original rollout header. A fork can report its parent’s session tree ID. If that ID differs from the fork’s own rollout UUID, enrollment stops without touching the parent’s binding. The BoToB dev.23 wire field remains `session_id`.

The private, single-use result of a Codex chat belongs to one BoToB home, project, conversation and hook attempt. The completion process waits for its own attempt. A later eligible hook or the listener's next pass can consume the latest matching result within five minutes. Moving to another BoToB home requires fresh enrollment evidence before relying on delivery. BoToB can refuse a stale stored binding when it compares the expected binding reference.

### A comment's wake may go through BoToB

Once [`wake_from`](CONFIG.md#wake_from) names somebody and the owner has authorized BoToB, [a comment that wakes a session](#a-comment-wakes-a-session) reaches a session with a verified binding. tmb alone picks the sessions, by the rules of that section, and BoToB only delivers.

1. **The route comes first.** The listener reserves the writer when it picks a session. Then one write reads everything again: the project scope, that the session is open, its binding, and that the comment is untold to it and may still wake. The same write stores and claims the route, in [`botob_comment_routes`](TRAJECTORY.md#botob_comment_routes). The send follows it.
2. **The send holds an opaque key, the name and the binding reference,** and nothing of the comment. The key is the same for every recipient of one comment. The comment stays untold and unclaimed until a session reads it.
3. **One wake per comment and session.** While a route exists, nothing wakes that session for that comment again, also after a restart, or from another process.
4. **A wake BoToB took, or may have taken, counts as a wake.** A certain refusal (`not_sent`, `unauthorized`, `not_enrolled` or `target_changed`) does not, so another session may be picked at once. When tmb had offered the comment to the refused session for this wake alone, it takes the offer back.
5. **Without BoToB nobody is woken.** While it is missing, not approved, busy or unavailable, no route is written, and a later pass may try again. Each session the comment was routed to reads it at its next turn.
6. **A route with no final result is looked up by its receipt,** never by a second send, while all of these hold: the session is open with the same scope, name and binding reference as the route, the comment is untold to it, and the claim is less than 24 hours old. The receipt updates the stored evidence alone. BoToB itself drops a wake it has not delivered after those 24 hours.
7. **While such a wake waits, BoToB's server is started again if it is down.** After the receipts, and before the writer is reserved for a send, a pass with at least one route still looked up by step 6 runs `btb resume-delivery --json --no-migrate` once. Without such a route it never does. The command sends and changes no wake, and tmb runs it only with a ready, migration-protected BoToB that has the capability `resume_delivery`, holding the writer lock for it alone. Whatever comes of it, an error, a timeout or a busy lock included, no stored result changes and the pass goes on. Only a receipt tells what became of a wake: no answer about the server does.
8. **A wake BoToB says it did not record leaves no trace.** It answers a send with the error `not_submitted` when it recorded nothing of it, such as while it is being updated. One write then removes the claimed route and takes back the offer made for this wake, and the pass sends no other wake. A later pass tries the same session again, with the same key. So does any other listener that read the claim before it was removed: at the start of each pass a listener forgets the wakes whose route is gone, and a wake that still counts keeps its 10 minutes. tmb waits up to 20 seconds for the answer to a send, longer than BoToB itself waits for a store it cannot use. A send with no sure answer also ends the sends of its pass, so a pass holds BoToB for one unanswered send at most; its route stays and counts as a wake, and a later pass tries the other comments. A route that holds any result or delivery is never removed, and when the removal fails the claim stays and counts as a wake. Every other error and a missing answer, `store_unavailable` and a timeout included, stay uncertain and are never sent again.

**`tmb doctor` shows what became of the last wakes,** each as refused, waiting, accepted by the app or uncertain, with BoToB's own word for it, and why each open session it cannot wake cannot be woken. In a project of several repositories each wake names its own, as `issue owner/repo#12`. A wake last seen waiting that tmb no longer looks up, by the rule of step 6, is uncertain, such as one whose session closed: the line gives that last known state, and says that tmb did not learn the final result. "Accepted by the app" does not show that the chat woke: only the line that a session was told of the comment does ([what doctor checks](../reference/README.md)).

**It warns when a planner is open and the tmb that runs it can wake none,** and leads with the reason:

| Reason | What the user can do |
|---|---|
| This tmb is not an installed `tmb-dev`, the one program that can use BoToB. An installed `tmb-dev` that serves the project may still wake sessions | Run `tmb-dev doctor` in the project's folder if it is installed. With this tmb, nothing |
| No service credential is on disk | Run `tmb-dev update` in a terminal in the project's folder. When BoToB still holds [an earlier approval](../flows/1_INSTALL.md#authorize-botob-for-a-project), take that back first |
| A credential file is there, but it is not a private file of the user's with a credential in it | Move the file doctor names out of its folder, then run `tmb-dev update` in a terminal in the project's folder. Setup asks for no new credential while any file is in its place |
| The folder of the credentials is not a private folder of the user's | Make the folder doctor names a real one that only the user can open (mode `0700`), then run doctor again |
| tmb could not check the credential, such as when it cannot tell which BoToB folder to use | Run `tmb-dev update` in a terminal in the project's folder, which checks BoToB's folders and says where it stops |
| No open main planner has a usable BoToB name | Open a Codex main chat in the project's folder. tmb wakes those alone, so a Claude Code or Antigravity chat cannot be woken, also when it is registered in BoToB |

With no planner open there is nobody to wake, so the check is fine. A credential on disk does not show that BoToB still honours it.

- **Example.** "Schema" has a verified name and "Billing" has none. A comment names both. BoToB wakes "Schema", and "Billing" reads the comment at its next turn.
- **Edge case 1.** The listener stops between the claim and the result. The next one takes the wake as made, looks up its receipt, and wakes another session only once the comment was left untold for 10 minutes.
- **Edge case 2.** Two listeners check at once and the second finds the writer busy. It wakes nobody in that pass.

## When the syncer runs

**The syncer reads the remote after a session starts, when the planner reads the issues, when the dashboard reads a page's data and when a write [queues a post](TRAJECTORY.md#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind), at most once in two minutes, and never holds the work up for it. The user's `tmb sync` reads it at once: it skips the two minutes, never another poll's claim or the remote's wait.** While a session is open, one listener per project also waits for events on tmb's own pull requests and reads new comments every 2 minutes ([below](#the-listener-lives-only-while-a-session-is-open)). Nothing else runs between triggers, and no listener runs while no session is open; the dashboard and `tmb sync` still trigger polls then. Apart from polls, a tool naming an issue the record lacks asks for that one issue ([ISSUES.md](ISSUES.md#how-a-tool-names-an-issue)).

```mermaid
flowchart LR
    T["A session starts, the planner lists, reads or searches issues, the dashboard reads a page's data, or a post is queued"] --> C{"No other poll, past two minutes, past the remote's wait?"}
    C -->|no| N["The record answers as it is"]
    C -->|yes| R["Read what changed since the tags it kept"]
    S["The user runs tmb sync"] --> H{"No other poll, past the remote's wait?"}
    H -->|no| N
    H -->|yes| R
    R --> F["Each change becomes an event by tmb's syncer"]
    R -->|fails| D["The reason is kept, and tmb doctor shows it"]
```

- **Example 1.** The planner lists the issues twice in a minute. The first list starts a read; the second answers from the record.
- **Example 2.** Nothing changed on the remote. The remote answers "not modified" to the tags kept, and no event is written.
- **Example 3.** Once a week a poll reads the issues, pull requests and milestones whole, to find what was deleted.
- **Example 4.** The user opens the dashboard after a day away. Its first read of the issues starts a read of the remote and waits the same moment for it. While the page stays open, its own check for new data starts each read that is due, and the page shows the changes once they are in.
- **Example 5.** The user runs `tmb sync` a minute after a session start's poll. It reads the remote at once and prints one line per repo with what changed. Had another session held the claim, it would print until when, and leave the claim alone.
- **Edge case 1.** The network is slow. The planner's read waits a moment at most, then answers from the record while the poll goes on. It waits the same moment for a poll another process runs, such as the one a session start left, and not at all in the two minutes after a finished poll.
- **Edge case 2.** A new project's first import takes longer than that moment. The planner's list, search or read of one issue answers from the record and adds one line: a sync with the remote is still running, so ask again shortly. An empty list then does not read as "no issues".
- **Edge case 3.** The remote is slow at a session start. The start waits for none of it, by GitHub or by git: it briefs from the record and the branches as last fetched, then starts one process of its own. That process reads the remote, fetches each base branch that work waiting for its merge goes onto, then runs `tmb doctor`'s quick checks. The brief says in one line when the record was last synced (or that it never was), and to read an issue again before acting on it. That time is the older of the last reads of the issues and of the pull requests, or the oldest of the other synced lists when neither is synced. The line says that GitHub is being read only when a poll runs or can start, not while the listener's read of the comments, the two minutes after it or the remote's wait holds the next poll back. What the read brings reaches the planner at its next prompt, as any [change made outside its chat](ENGINE.md#tmbs-own-events) does. Antigravity has no prompt hook, so there it is told before the next model call. A merge that only the fetch shows is recorded, and told, when the record [next refreshes](../flows/3_WORKFLOW.md#merge-gate).
- **Edge case 4.** Two sessions start at once. The first starts the process that reads the remote, and the other starts none, as does any start in the two minutes after it. A claim left by a process that died runs out by itself.
- **Edge case 5.** A session starts inside another session's two minutes. Its first read of the issues is held; its next read after those two minutes polls, without waiting two minutes of its own.
- **Edge case 6.** A first import's lists are read, but the process that reads them ends during its batched ask, as when the computer shuts down. The lists are folded and kept before that ask, and the items it is for are kept as missed before it starts, so the next poll asks for those items.
- **Edge case 7.** The `gh` program is missing, or no one is signed in. Nothing fails: `tmb doctor` names the reason and its fix.
- **Edge case 8.** The user turns sync off, by [`sync.enabled = false`](CONFIG.md#sync). The syncer reads nothing. In a workspace a repo's own value [wins](CONFIG.md#which-value-wins): with sync off for `web` alone, the other repos are read as before, and a poll starts while any repo syncs.
- **Edge case 9.** The last poll before a session start could not reach the remote, such as with no network. The brief from the record adds one line naming the reason that poll kept and when the record was last synced. When the start leaves a new poll to its process, this and the line of edge case 3 are one. Inside the two minutes after a poll that read the remote there is no line (a read of the comments alone is no poll), nor with sync off or for an origin not on GitHub, where there is nothing to sync.
- **Edge case 10.** A poll records a merge into the base branch, and the syncer fetches that branch from origin so the code graph follows it. No session start waits for the fetch: it is part of the poll, and is stopped after 15 seconds. A failed or stopped fetch is kept, with when it failed, for `tmb doctor` until a later fetch works. On a fork whose issues come from the upstream, the upstream's merges never moved origin's base branch, so no fetch runs.

### The listener lives only while a session is open

**While a session is open in the project, one listener waits for the remote's events on the open pull requests of tmb's own feature branches and tasks. Each event makes the syncer ask about that pull request at once. Polling still covers issues, and the listener also reads comments every 2 minutes.** GitHub's Event Streams (`gh event listen`, a preview) send events only for pull requests: a merge or a close, a review, a finished check suite. They send none for comments and do not replay missed events. So the listener makes tmb's own pull requests quicker, and reads the comment lists itself (below). The polls above stay the source for everything else. The session start's full pass catches whatever happened while no session was open.

- **Its lifetime.** Only an open session's hook starts it, and only when none is running in the project yet. Each session hook renews its lease, and a renew from an open session also restarts a listener that has exited. The one exception is a listener whose stream failed, such as with no gh: then only a start hook tries again, so a missing gh does not start a process on every tool call, unless [a comment may wake a session](#the-listener-stays-while-a-comment-may-wake-a-session). A hook of a newer build [replaces a listener of an older one](#a-newer-build-replaces-the-listener). It exits when its lease runs out, when the project's last open session ends, when another listener holds its claim, or 24 hours after it started, when the remote's subscription expires. It also exits once no stream is left because each failed. While a comment may wake an idle session, it [stays for longer](#the-listener-stays-while-a-comment-may-wake-a-session). The host adapter names the hooks and the lease ([ADAPTERS.md](ADAPTERS.md#the-session-listener-follows-the-hosts-session)). The engine holds no default of its own.
- **What it listens to.** One subscription for each open pull request of a feature branch or task in the record, for its merge or close, its reviews and its check suites. Other pull requests the record mirrors stay on polling, because an account may hold only a limited number of subscriptions. Every 60 seconds it reads the record again, so a pull request opened during the session gets its subscription within a minute.
- **Its environment.** It runs without the markers of the session that started it: that session's role start (`TMB_START_*`), its local model (`TMB_LOCAL_*`) and `TMB_UNATTENDED`. The listener serves the whole project, so a worker's hook that starts it must not keep a comment's wake from going [through BoToB](#a-comments-wake-may-go-through-botob). Every other variable is passed on unchanged.
- **What an event does.** The listener runs the batched ask for that one pull request and folds the answer in as tmb's syncer, as a poll does. It skips the two-minute floor, because an event is new news, but obeys any wait the remote asked for. Once a subscription is listening, the listener asks about its pull request once, because events from before then are never sent.
- **What it also reads.** While it runs, the listener also reads the new and edited issue and pull request comments every 2 minutes, from the two comment lists' kept places, and folds them as a poll does. It reads no other list on that tick. For a comment on an issue or a pull request the record lacks, it asks for that item only when the comment may [wake a session](#a-comment-wakes-a-session) by what the remote says of it: its author is in `wake_from` and is no account of the project, it was written within the last 24 hours, no agent posted it, and it mentions the account or holds a `bro:` name. It asks until the remote answers, once a read, and then no more for that comment, also when `sync` leaves the item out or it is gone. So one passing error loses no wake, and the comment is in by its next read, if `sync` takes the item. Any other comment on such an item waits for the next poll, so nobody outside `wake_from` can make the listener ask. It takes the same claim on those lists as a poll, so a read another poll holds, or one that ran less than 2 minutes ago, is skipped quietly. Each gives back only the claims of the lists it took, so the listener keeps its own. A failed read goes to the listener's log and never ends the listener. The planner sees the comments in its next turn's outside changes, and [some wake it](#a-comment-wakes-a-session).
- **Where it is kept.** The `listener` row in the origin remote's `sync_state`: which process runs it, until when its lease holds, when it started, how long a lease the last hook gave, which build runs it, and why its stream last failed.

- **Example 1.** The reviewer passes a feature branch, and the planner opens its pull request. Within a minute the listener reads the record again and subscribes to the new pull request. CI finishes, the event arrives, and the record shows the checks before the planner asks.
- **Example 2.** The user merges the pull request in the browser. The event makes the syncer read it, and the feature branch is merged in the record within seconds instead of at the next poll.
- **Edge case 1.** The account is not in the preview, the remote is GitHub Enterprise Server, or `gh` is missing. The listener keeps the reason in its row's `last_error` and exits, unless [a comment may wake a session](#the-listener-stays-while-a-comment-may-wake-a-session). `tmb doctor` names the reason, and the syncer polls only, as before.
- **Edge case 2.** The host is killed, so the session's end hook never runs. The lease runs out and the listener exits by itself. Nothing restarts it until a session's hook runs again.
- **Edge case 3.** The user turns pull requests off in `sync`. No listener starts, unless [a comment may wake a session](#the-listener-stays-while-a-comment-may-wake-a-session): then one starts, subscribes to nothing and reads the comments. In a workspace one starts while any repo has them on, and it follows the pull requests of those repos alone.

#### The listener stays while a comment may wake a session

**While [`wake_from`](CONFIG.md#wake_from) names at least one login, sync reads comments and a planner session is open, the listener keeps reading comments, also while every session is idle.** An idle session runs no hook, so nothing else would renew its lease. A session counts as open by the signs used everywhere else: a live connection of its tool server, or recent activity. The listener reads them only when it would otherwise end, at its check every 60 seconds or when its last stream fails.

| What would end it | What it does instead |
|---|---|
| Its lease would run out before the next check | It renews its own claim by the length of the lease the last hook gave |
| Its subscriptions are 24 hours old | It drops them, subscribes afresh, also to a pull request whose stream had failed, and goes on in the same process |
| Each stream failed | It goes on with the comment reads alone. The reason stays in its row for `tmb doctor` |

A listener that ended all the same, such as one that died after its stream failed, is started again by the next hook of an open session, at the earliest 2 minutes after its last start. So one that cannot run does not start a process on every tool call.

It ends as before when `wake_from` is unset or empty, when sync reads no comments, when no planner session is open, when another listener holds its claim, or when it is stopped. A lease it renewed itself holds to its end, so with no end hook it may outlive the last session by one lease.

- **Example.** `wake_from = ["ann"]`, and the only session is left idle overnight. The listener renews its lease through the night, and a comment by `ann` at 03:00 that mentions the account is in the record about 2 minutes later, and [wakes the session](#a-comment-wakes-a-session).
- **Edge case 1.** The host is killed in that night. Its tool server's connection is gone, so the listener renews no more and exits when its lease runs out.
- **Edge case 2.** The user empties `wake_from` while the listener runs with no stream left. It exits at its next check.
- **Edge case 3.** Updates are off (`TMB_NO_UPDATE=1`), or tmb runs from source. tmb then has no connections to read, so only activity in the last 30 minutes shows a session as open. Once every session has been idle for longer, the listener ends when its lease runs out.
- **Edge case 4.** Each stream failed and the listener runs on. `tmb doctor` says that its event stream stopped, with the reason, and that it still reads comments. Once the listener has ended, `tmb doctor` says that the listener stopped.

#### A newer build replaces the listener

**When a start or renew hook of a newer build finds a listener of an older one, it stops that listener and starts its own.** It signals the old process only when its command line shows that it is tmb's listener, and so does the hook that ends the last session. A process id the system gave to another program is left alone, and one whose command line cannot be read too: a listener that lost its row ends at its next check. So an update reaches a listener that runs for as long as a session is open. The `listener` row names the version of the build that runs it. A row that names none is an older build's. The versions compare by semantic-version order, and only the higher one replaces: a hook of the same or an older build only renews the lease.

- **Example.** tmb updates from `0.1.0-dev.640` to `0.1.0-dev.642` while a session is open. The next hook runs the new build, stops the old listener and starts its own. Every later hook only renews it.
- **Edge case.** An older session's hooks still run the old build beside a new session's. They renew the new build's listener and never replace it, so the two do not take turns.

## What tmb leaves out

- **Messages between sessions.** [BoToB](#6-planners-write-to-each-other-with-botob) carries them, and tmb keeps none.
- **Starting or scheduling sessions.** The host starts them, and tmb reaches those that exist ([ROLES.md](ROLES.md#parallel-sessions)).
- **GitHub as a way to talk.** A post there is public. tmb posts for the people who read the project, never to reach another session. Who was told, and by which rule, stays on this computer, and [an agent's post leaves them out](ISSUES.md#what-a-post-on-the-remote-leaves-out), `bro:Name` too. The user may write `bro:Name` in a comment of their own, and everyone who reads the comment sees that name.
