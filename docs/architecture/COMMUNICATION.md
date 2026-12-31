# Communication

How news reaches the right planner session, and how planner sessions on one computer talk to each other. Read it before you change the syncer's edge, who is told of a change, or a message between sessions.

The syncer is built, and so are bro2bro's routing, notices, requests, claims and addresses, and waking an idle session on Claude Code and Codex. **Planned (trustmybot/tmb#1146):** waking one on Antigravity, and the A2A service, each marked where it stands below. The steps in time are in [7_COMMUNICATION.md](../flows/7_COMMUNICATION.md).

```mermaid
flowchart LR
    GH["GitHub"] <-->|"syncer"| R[("Record")]
    R <--> B["bro2bro: who hears of what"]
    B <--> S1["Planner on Claude Code"]
    B <--> S2["Planner on Codex"]
    B <--> S3["Planner on Antigravity"]
    S1 --- W["Its workers and reviewers"]
```

## 1. Two services, each with one job

**The syncer moves data between GitHub and the record. bro2bro decides which planner sessions hear of something, and delivers it.** Neither does the other's job, and the record keeps what both handle.

| | Syncer | bro2bro |
|---|---|---|
| Between | GitHub and this computer | Planner sessions on this computer |
| Carries | Issues, comments, pull requests, checks | Messages, and the news the syncer recorded |
| Decides who hears | Never | Always |
| Reaches the network | Yes | No |

- **Example 1.** A comment arrives on GitHub. The syncer records it. bro2bro finds the session that works on that issue and tells it.
- **Example 2.** One session tells the others to hold merges. bro2bro delivers it, and GitHub never sees it.
- **Edge case 1.** The remote is off or the project has none. The syncer has nothing to do, and sessions still message each other.
- **Edge case 2.** The user changes an issue on the dashboard. No syncer is involved, and bro2bro routes the change as it routes one from GitHub.

[When the syncer runs](#when-the-syncer-runs) is below. What it keeps, and how two sides' changes are merged, is in [TRAJECTORY.md](TRAJECTORY.md#the-record-is-local-first).

## 2. Only planner sessions have an address

**A planner session sends and receives messages. A worker, a reviewer or a created role does neither, whatever host it runs on.** Its work comes from the record: a task's spec, and the answers to the questions its runs asked, which count as the spec does.

**A role can ask, and any planner session of the project can answer.** On a host tmb can continue it on, a role that `tmb role start` runs asks its question in the record, not by a message, and ends its turn. The planner session that answers it, or continues the role with the answer, need not be the one that started it ([A role that asks a question](ADAPTERS.md#a-role-that-asks-a-question)).

- **Example.** A Claude Code planner starts a worker on Codex with [`tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host). The worker reads its task from the record and closes it. No message is sent, because starting an agent is not a conversation.
- **Edge case 1.** Another planner has something to say about that worker's task that the worker did not ask. It tells the planner that owns the task.
- **Edge case 2.** Sessions of two projects are open on one computer. Each hears only of its own project.
- **Edge case 3.** Someone opens a session by hand in a task's or a review's worktree. It has no address either, whatever role the record gives it.

**A session is open while its host is connected to tmb, or while it was active a short time ago.** A recorded end alone does not say it: a host that was killed never records one, and one host records an end after every turn. Only an end by a clear does, as the host goes on under another session.

- **Example.** A computer restarts with three sessions open. None of them recorded an end, and none counts as open.
- **Edge case 1.** A session sits idle for an hour, still connected. It is open.
- **Edge case 2.** A host gives tmb no id for a session, as some do before its first tool call. Such a session can neither send nor claim, since nobody could say who did, and its turns route no news, since no delivery could name it.

## 3. Every session has a name

**Each planner session belongs to one conversation, and the conversation holds the address, a single short word that no two of a project ever share.** A conversation is what the user has with a planner. A session is one transcript file of it on the host, and a host starts another file when the user clears, or edits an earlier message. The database refuses a second conversation with an address, whatever its capitals. So a message cannot reach the wrong session because of a name, and no project has to follow a naming scheme.

- **What the conversation holds.** The address, the name the host shows and the labels, whichever of its sessions is in use. tmb makes it with the session's row. A worker's or a reviewer's session has none, and a session that claims a run leaves its conversation.
- **Its current session** is its open one, the newest started when several are open, or the newest started when none is. What names any of its sessions is read as naming that one, so an old session id still reaches it. The conversation is open while one of its sessions is.
- **The host's own id joins its sessions.** [The adapter says](ADAPTERS.md#the-conversation-a-session-belongs-to) which conversation of the host a planner session belongs to and which sessions that one has. tmb asks at the session's start, at each of its prompts and at its end, as the host may list a new session only after it started. It asks at a subagent's start, stop or call that may concern a run too, but only while the session's conversation has no host's id yet, and then opens the host's current session when that is not on record. Every listed planner session on record, but for one in use on its own, joins one conversation: the one with the host's id, else that of the newest of them with an address, else of the newest. Of the listed ones, only the session the host names as current stays open. Each other ends when the one after it started, but never before it was last started or resumed itself. Where the host says nothing, a session joins another only by a clear.
- **A session the host does not list yet joins by its environment.** The Claude desktop app names its chat in a variable, and lists a new session only after its first prompt. At its start and at each of its prompts, such a session joins the conversation on record with that id, as after a clear, when every session of it had ended before this one was last started or resumed. A session that shares a conversation already, whose conversation has a host's id, or that is in use on its own does not join this way. While a joined session is open, a list that lacks it and names an earlier one as current may be behind. It changes nothing until that earlier one itself starts or takes a prompt. A chat has its host's id on record only once tmb asked after the host listed its session: at the second prompt, or before it at a subagent's event or the session's end. So a chat cleared before its second prompt, whose session the host did not list by its end, goes on only once the host lists the new session.
- **A listed session in use on its own stays apart.** It is one that was started or resumed after the host's current session first started, and that the host did not name as current since. The host's list alone never joins it, ends it or tells its news to another, also after it ended. It has a conversation of its own, which keeps what it got since. It joins again only when the host names it as current.
- **So does one the host does not list, once the listed current session starts or takes a prompt.** That session has the conversation at once, with all it holds. Each open session of it that the host does not list is split off, and a list never ends one. While one is open, no other event changes anything, and neither does the grouping below.
- **A prompt shows that its session is in use.** One recorded as ended is open again, as if resumed (edge cases 6 and 7).
- **Sessions recorded before tmb asked** are grouped the same way once, at the first planner session start after the upgrade. Nothing is deleted, and a conversation that had several addresses keeps the newest. A failure changes nothing, and a later start tries again.
- **News is told once per conversation.** A notice in force is told again to each new session, as its transcript may not hold it.

- **How it is made.** tmb makes it once, when it is first needed, from the name the host shows: lower case, with hyphens for spaces and a length limit. Where the host gives no name, tmb uses the host's own, such as `codex`, then `codex-2`.
- **Who changes it.** Only the user, with [`tmb session rename`](../reference/README.md#the-record-from-the-command-line). `tmb session list` shows the open sessions with their addresses. A rename in the host changes what the host shows and leaves the address as it is.
- **What it is for.** People and sessions write it. A message itself is tied to the session, and is read by its conversation, not by the word.

**A name is looked up among the open sessions first, as an address or as the name the host shows, in the same one-word form.** So people may type the name they see.

| Open sessions that match | A message between sessions | `bro:Name` in a post |
|---|---|---|
| One | It goes there | It goes there |
| Several | Refused, with their addresses | Each of them gets one line |
| None, but a closed session has that address | It waits for that session | It waits for that session |
| None at all | Refused, with the open sessions | Nobody is named, so the other rules of [section 4](#4-every-open-session-a-change-concerns-hears-of-it) decide |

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

- **What is told.** One line for each piece of work, with the role, and the task's id and title or the feature branch's name; for an agent on neither, that the record does not name its work. For a task with a worktree it adds that the worktree keeps what was not committed. The section comes before the messages, and says that no report will come and to start the work again if it is still wanted. Lines that do not fit the turn are told at the next one.
- **To whom.** The conversation's current session, whether it joined before the end was handled or joins later. No other session is told of it or offered it. It wakes nobody, so an idle planner hears of it at its next prompt.
- **What is left out.** Work that is no longer to be done or was started again by the time of the prompt: the task is no longer in progress, the feature branch takes no review any more or got a verdict or a waiver since the stopped run last began, at its start or when its host last resumed it, or a run of the same role on the same work is open or started later. In a panel review only a run on the same host counts, as each host has its own part. A run that its own stop ended is not told, nor one whose subagent [had ended by itself](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from) before the process did, though the run was still open.
- **Example.** A worker is at work on "Fix login", and the user edits an earlier message in the desktop app. The next prompt says: `- The worker on task 01MB5SDP08VHD8RWYE4B90QHHV "Fix login". The task's worktree keeps what was not committed.` The prompt after it says nothing.
- **Example 2.** Two agents of a created role ran on no task. One had ended by itself and the other was at work when the process ended. The next prompt has one line: `- The tester, on work the record does not name.`
- **Edge case.** The worker stopped, and another session started the task again before the first one's next prompt. That prompt says nothing of it, nor does a later one.

## 4. Every open session a change concerns hears of it

**bro2bro picks the sessions by fixed rules over the record, and combines what the rules pick. No model guesses, and the record keeps which rule chose each delivery.** The rules hold for a change on the remote, a mention of the project's account and a change on the dashboard. They need no label and no setting.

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
- **A session that opens while a base branch is red** is told of each red stretch that others were told of and that still stands: of the failure told first, once, also when nothing else is new. Its line says that the check still fails, and who claimed it when someone did. It is not told of a stretch that ended before it asked. A session that had the news, by a line or by a message, does not get it again when it opens again, and nor does a later session of its conversation.
- **A check that looks flaky** ([what looks flaky](TRAJECTORY.md#a-check-can-fail-after-the-merge)) is told by how often the same failure came and passed again in the 14 days before. After one such time it is told like any other, and its line says that it looks flaky, how many times the failure came and passed, and since when. After two or more, neither the failure nor its pass is told while it fails on one commit alone. Once it fails on a second commit it is told, by the failure that began the stretch, so a branch that stays red is never kept quiet. A stretch that was told stays told, whatever names are read later. One kept quiet hides nothing: the pass that ended a told stretch before it is told all the same.
- **A check that fails on a merge queue's commit** goes to the sessions that rules 2 to 5 pick for each of that commit's open pull requests of tmb's own work, once for a commit and check. Rule 6 holds only when they pick none for any of them. A pull request read later adds its own sessions.
- **The checks of one workflow are told in one line.** One telling gives the failures of a workflow on one commit at one place, a pull request, a base branch or a merge queue, as one line, and so the passes of a workflow on one commit of a base branch, and the ends of its failures on one commit there whose checks no longer run. It counts each check once, by its newest attempt however many failed, names the first 3 by record id, and gives one link: the workflow's run, or the first check's page when they share no run. A line of passes says how many other checks of the workflow still fail there. A check with no workflow, and one that is alone, has a line of its own, and so have the checks read after the line was told.
- **One claim holds the whole group.** The line names one change to claim. The claim holds every check of that workflow, commit and place that any session was given before it, but for those another request held then. It does not matter which sessions were given which check, or which check another session's line names. A session that was given only some of the checks, such as one that opened later, holds them all by its claim, and the claim's answer shows the whole line. What is read later of a failure it holds is the holder's too, such as one more pull request in the merge queue: a session told of it then reads who holds it, and cannot claim it. Only what ends the failure, a pass or that its check no longer runs, is news of its own. A failure whose own record is read or given after the claim can be claimed by itself. When the claim ends without the work, the group can be claimed again, by any of its changes.
- **Checks share a line when the same request, or none, holds them and the end of the line is true for all of them.** Which other sessions each was given to does not split the line: its end counts each session that was given any of its checks, once.
- **A telling shows at most 20 lines, and a workflow's line is one of them.** One more line counts what was left out and names the tool that shows it: `issue_get` for issues, `failed_check_list` for failed checks. The failed checks it counts, and the passes that end them, are told at the next telling. The other changes it counts are not told again.
- **Example 1.** A check fails on a pull request. The session whose feature branch it is hears of it. The others do not, unless one owns a label of the branch's issues.
- **Example 2.** A comment mentions the account on an issue nobody has touched, in a project with no labels. Every open session gets one line, and the first to claim it answers.
- **Example 3.** The user gave a session the project's `backend` label. A new issue with that label goes to that session.
- **Example 4.** One session works on an issue, and another owns its `frontend` label. Both hear of a comment there, each told to claim it first. A third session hears nothing.
- **Edge case 1.** A closed session is doing the work, and an open one worked on it before. The open one gets it, and the closed one nothing: rules 3 to 5 are read among the open sessions first.
- **Edge case 2.** No open session fits rules 2 to 5, and a closed one is named or did that work. The change waits for it, and each open session gets one line saying so, so one of them can claim it.
- **Edge case 3.** The sessions picked for a change are told nothing of it: each one closed, had it unread for 24 hours, or is on a host that raises no turn. The change is offered on: each other open session gets the line of edge case 2. When those sessions leave it untold in the same ways, it is offered again, to each open session that has not had it, until one session is told of it or a request holds it.
- **Edge case 4.** A picked session returns to a change that others were offered. Its line says to claim the change first, as theirs do, so one session acts.
- **Edge case 5.** No session is open. The change waits for the next one that opens, and the rules are read then.
- **Edge case 6.** The rules picked the wrong session. It hands the change over ([section 6](#6-a-request-is-claimed-by-one-session)).
- **Edge case 7.** A comment says "the Billing page is broken", and a session's address is `billing`. The name is not marked, so rule 2 does not match. A stranger's comment never matches it, marked or not, so nobody outside the project steers who is told.
- **Edge case 8.** A session changed the label of forty issues. That is not work on them, so rule 4 does not count it.
- **Edge case 9.** The text names a closed session, and an open one is doing the work. The open one is told, the change also waits for the closed one, and the other open sessions hear nothing.

**The choice is made once, and kept as one delivery for each session it picked.** A session's turn makes it, or [the listener](#the-listener-lives-only-while-a-session-is-open) while [`wake_from`](CONFIG.md#wake_from) names a login and a planner session is open, so that a comment can [wake an idle session](#a-comment-wakes-a-session). A session is told from its own unread deliveries, so one session hearing of a change takes nothing from another. If each session applied the rules at its own turn, their answers could differ, and a change could reach two sessions or none.

- **Example.** A change went to one session, which hands it to another a day later. The second has a new unread delivery, however much it was told in between.
- **Edge case 1.** A session opens for the first time. It starts from the record as it is, and is told only what waited for a session: changes nobody could be picked for, changes that every session given them [left untold](#4-every-open-session-a-change-concerns-hears-of-it), base branches that are still red, and active notices.
- **Edge case 2.** A whole read of the remote brings in hundreds of old items. They are told as [one line that counts them](ENGINE.md#tmbs-own-events), to the open session that was active last.
- **Edge case 3.** GitHub did not take a change the user made. The rules pick who is told of it, as for any change to that issue, and so for somebody else's edit of the user's text there.
- **Edge case 4.** A session's own changes are not news and are told to nobody, as today. A claim, a handover and a takeover are told to the sessions they concern.

What a change's line holds, and what the planner may do with a post, depend on who wrote it. bro2bro changes neither: [ENGINE.md](ENGINE.md#tmbs-own-events) and [ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it) hold those rules.

## 5. A notice tells every session

**A notice reaches every open planner session once, and stays active until its sender lifts it.** It asks for no answer. A session sends one, and so does the user.

- **Example 1.** "Hold merges into dev." Each session reads it at its next turn. When the sender lifts it, each session is told that too.
- **Example 2.** A session opens while the hold is active. It gets the notice at its session start.
- **Edge case 1.** The sender's session ended and the notice is still active. Any planner session may lift it when the user says so.
- **Edge case 2.** A session is idle. A session's notice does not wake it. It reads the notice before it does anything else.
- **Edge case 3.** A session was closed when the notice was sent, and is resumed while it holds. It gets the notice at its next turn: at every turn tmb looks for active notices, and for requests to everyone that nobody claimed, that the session was not told of.
- **Edge case 4.** The user clears a session that was told of the notice. The new session is told once more, because its transcript is empty.

**The user's own notice goes through the dashboard's server, and only the user ends it.** On the Messages page, **Message all bros** sends one, with no choice of receivers. An active one can be ended there, or replaced: the old one ends and the new one is sent in one write, so neither happens alone. An ended one can be sent again as a new one. `POST /api/broadcasts` with `{"text": "..."}` sends one, and with `"replaces": "<id>"` too it replaces that one; `POST /api/broadcasts/<id>/end` with `{}` ends one. Each answers with the notice's `id` and `state`, and takes the token the dashboard's page is given, as every change there does. `GET /api/broadcasts` answers the most characters a notice may have. No tool an agent has sends, replaces or ends one.

- **Example.** The user announces "Finish what you hold, then stop starting tasks". Every open session reads it as the user's instruction: an idle one [is woken](#7-a-message-is-saved-first-then-delivered) for it where its host has a way, and any other reads it at its next turn. So does one opened the next day, until the user ends it.
- **Edge case 1.** A session tries to end or answer it. It is refused, and told that the user ends it on the dashboard.
- **Edge case 2.** The user tries to end a session's notice there. It is refused: a session ends it.
- **Edge case 3.** The user replaces a notice. A session that read the old one is told of both, the new one first, and one that did not is told of the new one alone.
- **Edge case 4.** The user ends a notice. That wakes nobody: a session that read it is told at its next turn.
- **Edge case 5.** The user replaces a notice that is over already. It is refused and nothing is sent, and the page keeps the text. When a newer notice of the user's is active, as when another tab replaced the first, the page says so and shows it, and the text then replaces that one. When none is, the text goes out as a new one.
- **Edge case 6.** A session's address is `user`, or its text says "from the user". Neither makes its message the user's: the record's own columns say who sent one ([`messages`](TRAJECTORY.md#messages)), and the text above the messages names each of the user's notices by its id. The Messages page writes "You" for the user, so a session whose name reads as that word, also in letters that only look like its own, is shown there as bro “You”.

## 6. A request is claimed by one session

**A request asks for work. It goes to one named session or to all of them, and exactly one session claims it.** The others see who has it, so no work is done twice. A session claims a change on GitHub in the same way, by the id its line gives, when several sessions were told of it.

**The session that claims a change others were told of too leads it.** The rules cannot know every part a change touches. So the leader sends a request to each open session whose part the work touches and that was not told of the change. The claim's answer says so, with the names of the sessions the change went to.

- **Example 1.** "Please review the schema draft", to the session "Trajectory". It claims the request, does it and answers in the same thread.
- **Example 2.** "Who can fix this check?", to everyone. The first claim wins, and a later one is refused with the winner's name.
- **Example 3.** A session that claimed something it should not have hands it to another by name. The record keeps who passed what to whom.
- **Edge case 1.** Two sessions claim at the same moment. The record accepts one.
- **Edge case 2.** The session that claimed it is no longer open. The claim stays under its name, and the others see that its holder is gone. One of them may take it over, and the record keeps the takeover. Being quiet is not being gone: a claim never ends by itself.
- **Edge case 3.** The named session declines. The sender is told, with the reason, and [is woken](#7-a-message-is-saved-first-then-delivered) if it is idle, as when the request is completed or fails.
- **Edge case 4.** What was claimed is a change on GitHub. The request points to the change and copies none of its text, so the rules on who wrote it still hold, and an edit there shows. If the request is withdrawn, declined or fails, the change can be claimed again.

Messages about one subject form a thread.

## 7. A message is saved first, then delivered

**tmb writes a message to the record before it delivers it, and marks it read when it hands it to the session.** So a crash loses none, and no agent spends a turn on answering "received".

A session gets its messages at two moments:

| Moment | How |
|---|---|
| At work, or at its next turn | The host's hook adds the message to the turn |
| Idle | It waits for the next turn, but for four things that wake the session, where the host has a supported way: a request for it, the final outcome of a request it sent, the user's own message to every session, and [a comment on GitHub by a login in `wake_from`](#a-comment-wakes-a-session). No other message or change does. |

| Host | At work or at its next turn | Waking an idle session |
|---|---|---|
| Claude Code | The prompt hook tmb already uses | **Built:** Claude Code watches one file of the session's own, and a change to it runs tmb's `wake` hook, which starts a turn with what woke it. Tried in throwaway sessions that another program drives, and in the desktop app. **Not tried yet:** the interactive terminal, and in the desktop app a session whose folder changed, since tmb names the file again |
| Codex | The prompt hook tmb already uses | **Built:** tmb runs `codex queue`, which gives the session one fixed line and so starts a turn. Tried with the session open in the desktop app: the turn started within about 2 seconds. **Not tried yet:** a session in the terminal program, and one with every Codex program closed, where the line waits |
| Antigravity's app | **Built, not tried live:** it raises no prompt event, so tmb uses the `PreInvocation` hook, which runs before each model call, and adds what is new as one system message. A message that arrives during a turn is told at that turn's next model call. This follows Antigravity's documentation; no live run in the app or in `agy` has confirmed it yet. The first turn after the app opens may have no tmb tools | **Planned (trustmybot/tmb#1146), not tried:** a program that a plugin runs beside the app may send a message to a conversation, by its docs. The plugin is the user's to install and turn on |
| Antigravity's command line | As in the app | No supported way is known: the message waits |

**How a message wakes a session on Claude Code.** Nothing runs and no token is spent while the session waits.

1. The session's start makes the folder `.tmb/wake/<the host's session id>/` and names the file `tmb-wake` in it for Claude Code to watch. Only a planner's session gets one. Claude Code drops that watch when the session's working folder changes, so the `cwd-changed` hook then names the same file again, whatever folder the session is in now, and adds no text to the chat. A subagent's `cd` raises no such hook and leaves the watch in place.
2. tmb writes the time to that file, never any text, once the act or the comment is in the record.
3. Claude Code runs the `wake` hook. It hands over the messages between sessions that this session was not told of, marks them told, and exits with code 2, which starts the turn. The messages that wake a session come first, oldest first, then the others, oldest first. While the session was not told of a comment that may wake it, the hook adds what changed outside its chat, as at a prompt, that comment first. With nothing left to tell it says nothing, so no turn starts and nothing can loop. It also says nothing, and marks nothing told, when the file was deleted or the record holds the session as ended: a resume tells what waits.
4. The folder goes when the session ends. A later session start removes one that was left behind, once the record holds its session as ended.

**How a message wakes a session on Codex.** Nothing runs here either while the session waits.

1. Once the act or the comment is in the record, tmb looks whether the session was told of it meanwhile. If so, it stops here.
2. It starts `codex queue --thread <the host's session id> --message <line>` in a process of its own and does not wait for it.
3. The line starts a turn, and the prompt hook adds the messages and the changes to it. The line shows in the chat like a typed prompt, so it says that tmb sent it, holds nothing of the message or the comment, and tells the session to end the turn if nothing new came with it.

| Act | Whom it wakes |
|---|---|
| A request to a named session, a hand-over | That session, if it is open. A request's wake [may go through BoToB](#a-requests-wake-may-go-through-botob) |
| A request to everyone | One: of the other open sessions that can be woken, the one active last, whether it is idle or at work |
| A request's final outcome: its holder completes it with an answer or gives it up, or the named session declines it | The session that sent it, once, if it is open |
| The user's own message to every session, sent from the dashboard | Every open session that can be woken and was not told of it |
| A new comment on GitHub by a login in `wake_from` that mentions the project's account or names a session | [The open sessions it is for](#a-comment-wakes-a-session). A wake [may go through BoToB](#a-comments-wake-may-go-through-botob) |
| A session's notice, the end of any notice, a claim, any other answer, a withdrawal, any other news | Nobody |

**The Messages page says how each session that has not read a waiting message will hear of it:** tmb wakes it if it is idle, or it reads the message at its next turn, or only when it starts or lists its messages. Of a request to everyone it names no session as woken, as the record does not say which one was.

- **Example 1.** A planner asks the idle session "Schema" for a review. "Schema" starts a turn, reads the request and claims it.
- **Example 2.** A request goes to everyone. "Schema" was active a minute ago, the others hours ago. "Schema" alone is woken, and each other session reads the request at its next turn.
- **Example 3.** "Schema" answers the request, which completes it. The planner that asked has gone idle, and starts a turn with the answer. Its "thanks" in the thread wakes nobody.
- **Edge case 1.** The host cannot wake a session. The message waits for its next turn, and the sender can see that it is still unread.
- **Edge case 2.** A message does not fit in the host's text budget. The messages that wake a session are told first, on each host and at each read, so notices and claims that piled up do not hide a request. What does not fit stays untold and comes at the next turn, by [the rule for news](ENGINE.md#tmbs-own-events).
- **Edge case 3.** The session that a request to everyone wakes is in the middle of a turn. It finishes that turn first, then hears the request.
- **Edge case 4.** The file cannot be written, or is written in the instant between a folder change and the hook's answer, the session started before tmb had this hook, or `codex` is missing or fails. The act still succeeds, and the message waits for the next turn.
- **Edge case 5.** The service of [section 8](#8-sessions-speak-a2a-and-the-record-keeps-the-messages) is not running, or not built yet. Nothing is lost: hooks read the messages from the record, and waking needs no service.
- **Edge case 6.** The user sends a prompt to a Codex session just after tmb queued its line. The prompt's turn gets the messages, and the line then costs one empty turn, which is accepted. Two requests in a row may queue two lines, with the same cost.
- **Edge case 7.** The user's message and a comment both wait for a woken session. It gets the messages first, then the changes, the comment first among them.
- **Never by typing.** tmb does not type into a host's terminal, because it would mix with what the user types there.

Tried on 2026-12-25 with Claude Code 2.1.328 and Codex 0.179.0, and waking on Codex with 0.180.0. On 2026-12-26, Claude Code 2.1.328 also ran a `FileChanged` hook that the session's own start had written to the settings, and it started a turn. In the desktop app that day, one idle session was woken in under a second, and two whose folder had changed were not, as tmb did not name the file again yet. With the `cwd-changed` hook, throwaway sessions on Claude Code 2.1.358 were woken after a `cd` inside and outside the project; without it they were not. Antigravity 1.6.4 was only read about. A line marked not tried is tried before waking is built on that host; on Claude Code and Codex, before waking is relied on there.

### A comment wakes a session

**Only a comment by a login the user listed in [`wake_from`](CONFIG.md#wake_from) wakes a session, and it reaches the session as data, by the same rules as any comment.** A comment on an issue, on a pull request or on a line of its change wakes when all of these hold:

| What | The rule |
|---|---|
| It is new | It was written within the last 24 hours, by the time GitHub gives, and the record holds it as created, by a read that did not mark it old. With no such time it wakes nobody, and neither does an edit. An older one stays news. So does a review comment drafted more than 24 hours before its review was submitted, as GitHub gives the time it was drafted |
| Its author is listed | The author is the one GitHub names, as the record mirrors it, never a name in the text. With none named, nobody is woken |
| Its author is not the project | A login of [`account`](CONFIG.md#account), in any repo, wakes nobody, also when it is listed |
| It is for the project | It mentions the account, or names a session as `bro:Name` by rule 2 of [section 4](#4-every-open-session-a-change-concerns-hears-of-it) |
| No agent posted it | It does not end with [tmb's attribution line](CONFIG.md#attribution), the user's or a planner's, whoever's login posted it, so two projects that list each other never wake each other in turn. It is still told as news |
| It is free | No session claimed it, and it was handed to none |

**It wakes each open session it names or that is doing the work, by rules 2 and 3.** When none of those can be woken, and while no session was told of it, it wakes one other: of the open sessions that can be woken, the one active last. That session's line says for whom the comment waits, and to claim it first.

**A comment left untold for 10 minutes wakes the next session.** It is again the one active last, of the open sessions that can be woken and were not woken yet, and so on every 10 minutes until one session was told. A session is woken at most once for a comment. Once the 10 minutes passed, a comment that came after its wake may wake it again, so a lost wake does not silence it. However many comments come, they wake one session more at a time, besides the ones they name or that do the work.

**The listener wakes, after each read of the comments and at each check.** It first routes the news that no session's turn routed yet. A session it woke holds the comment it was woken for until it is told of it, or until that comment may no longer wake: a session claimed it, or it is more than 24 hours old. For the first 10 minutes of that hold it stands for the other comments too, and nothing wakes it again. After them, only a comment that came after its wake does. The wake carries no word of a comment, and neither does the listener's log. A session bound in BoToB is woken [through it](#a-comments-wake-may-go-through-botob) while the project has that on.

- **Example 1.** `wake_from = ["ann"]`, and every session is idle. `ann` writes "@bob-bot please look at the failing import" on an issue nobody works on. Within about 2 minutes the session active last starts a turn, with the comment as the first change it is told of.
- **Example 2.** `ann` writes "bro:schema, is this right?" on a pull request of the session "Billing". Both are woken.
- **Example 3.** `ann` writes three such comments in ten minutes, and the woken session has not started its turn. It is woken once, and reads all three. Had it still not started after 10 minutes, one more session would be woken for all three.
- **Example 4.** The session at work on the issue runs on a host tmb cannot wake. `ann` comments there, and the idle session active last is woken in its place.
- **Edge case 1.** `ann` writes "looks good" and mentions nobody. It is news, told at the next turn.
- **Edge case 2.** `ann` names a session that is closed. The comment waits for that session, and one open session is woken, whose line says for whom it waits.
- **Edge case 3.** `ann` is a stranger to the repository. A mention of the account still wakes, and the session is given who, role and link without the text. `bro:Name` in it names nobody.
- **Edge case 4.** `ann` changes a comment on an issue or in a pull request's conversation before tmb first reads it. It wakes nobody, as the read of the comments does not say who made the edit. Nor does [somebody else's edit of the user's own text](TRAJECTORY.md#the-user-answers-somebody-elses-edit) wake anybody: the sessions it concerns are told of it as a question for the user. A review comment is not checked so: its times also differ when its review is submitted after it was written.
- **Edge case 5.** Someone with write access to the repository edits a comment `ann` wrote. GitHub still names `ann` as its author, and tmb cannot see who edited it. The edit itself wakes nobody, but an edited review comment that tmb had not read yet may.
- **Edge case 6.** The listener starts again while a comment is still unread. It keeps no memory of whom it woke by a host's own way, so it may wake a session once more, and the 10 minutes start again. A wake [through BoToB](#a-comments-wake-may-go-through-botob) is in the record: it is not repeated, and its 10 minutes go on.
- **Edge case 7.** A review's own text, a new issue or a finished check wakes nobody.
- **Edge case 8.** A stranger comments on an old issue that the `sync` setting had left out, reopens a pull request, or an issue is assigned. The next read takes the item in with its old comments, and a comment `ann` wrote there seven weeks ago arrives as new. It wakes nobody.
- **Edge case 9.** One session is open, and its host lost the wake. Nothing wakes it again for that comment. `ann` writes another one an hour later, and that one wakes it. With nobody reading, one open session is woken at most once in 10 minutes, and only when a new comment came.

## 8. Sessions speak A2A, and the record keeps the messages

**Planned (trustmybot/tmb#1146).** Today a planner sends and claims with tmb's own tool, and the record keeps the messages in the terms below, so the service adds a way in and changes none of them.

**bro2bro uses the public [A2A protocol](https://github.com/a2aproject/A2A/blob/main/docs/specification.md) for how sessions talk, and the record for what they said.** tmb invents no message format of its own. One service per computer speaks A2A for all sessions, and each host's adapter delivers.

| In tmb | In A2A |
|---|---|
| A planner session | An agent, with its card |
| A notice, an answer | A message |
| A request | A task, with its state: submitted, working, completed, canceled, failed or rejected |
| A thread | A context |

**The user reads the threads on the dashboard's Messages page.** It shows each thread as a conversation, each message under the logo of the app its session runs in and the name that app shows, with its address, or when it started, beside the name where two sessions on one app share it, with who read each message, when a session that has not will, and who claimed, handed over or ended it, and an issue's page lists the threads about that issue. The claim of a change is titled by what changed. For a check that failed [after a merge or in a merge queue](TRAJECTORY.md#a-check-can-fail-after-the-merge), that is the check and its base branch, on which it failed, passes again or has not run on the commits read after its last failure, or its merge queue and the first 3 pull requests there, with the rest counted. The user's own notices stand above them, each with which session has read it and when. The threads between sessions are there to read only: the user answers and claims nothing, and nothing on the page waits for the user.

A2A leaves three things out, and tmb adds them: one message to every session, a message kept for a closed session, and a request that only one session can claim.

- **Example.** A session claims a request. Its A2A task turns from submitted to working, and the record holds the claim.
- **Edge case 1.** Every open session runs on Claude Code. They may use that host's own messaging instead. A message to sessions on different hosts goes through bro2bro for all of them, so its thread is whole.
- **Edge case 2.** Two sessions run one host with models of different vendors. The host decides, not the model: they may use the host's own way.

## 9. A message gives no permission

**A message from another session is never the user's approval, and it stays on this computer.**

- **Example 1.** A session writes "the user said to merge". The receiver treats it as a report, and asks the user where the user's yes is needed.
- **Example 2.** A message quotes a GitHub comment. The rules on who wrote that comment still hold after it is passed on.
- **Example 3.** The user's own notice is the user's instruction, and still no approval of a merge, a deletion, a review waiver or an outside post: each needs the user's yes in the session's own chat.
- **Edge case 1, Planned (trustmybot/tmb#1146).** Another program on the computer calls the service. It answers only programs of the same user, and listens on this computer alone.
- **Edge case 2.** The syncer sends local issues or comments to GitHub. A message is never one of them, whatever the [`sync`](CONFIG.md#sync) setting names.

## An optional name in BoToB

**TMB owns every message, recipient, claim, handover and authorization decision.** The model never needs to run a join command. See [project settings](CONFIG.md#botob-1) and [owner setup](../flows/1_INSTALL.md#authorize-botob-for-a-project).

BoToB is a local messenger with a client named `btb`. Project integration is [on by default](CONFIG.md#botob-1), and delivery is off. With project integration off, hooks and messaging make no BoToB calls. The [managed update path](../flows/1_INSTALL.md#managed-botob-releases) can still run isolated verification probes on downloaded candidates.

The [active build](../flows/1_INSTALL.md#activate-the-selected-botob-build) is shared by writers for one BoToB home. TMB verifies the executable and requires `integration_no_migrate_v1`, introduced in dev.23. Grants, enrollment and notification use a final `--no-migrate` and never retry without it. This protects downstream opens, including pending delivery startup. TMB serializes these writes with build changes. A busy writer lock or a different active server blocks the operation.

The [Codex lifecycle path](ADAPTERS.md#an-optional-name-in-botob) checks an open, user-started main planner in its exact launch directory. Its `conversation_id` is the concrete thread UUID in the original rollout header. A fork can report its parent’s session tree ID. If that ID differs from the fork’s own rollout UUID, enrollment stops without touching the parent’s binding. The BoToB dev.23 wire field remains `session_id`.

The private, single-use result belongs to one BoToB home, project, conversation and hook attempt. The completion process waits for its own attempt. A later eligible hook or a route check can consume the latest matching result within five minutes. Moving to another BoToB home requires fresh enrollment evidence before relying on delivery. A stale stored binding can be refused by BoToB when it compares the expected binding reference. TMB does not send a second wake for that route.

Workers, reviewers, subagents, automated launches and unknown roles cannot qualify. Claude Code lacks a verified automatic route. An existing alias does not qualify a session.

### A request's wake may go through BoToB

With both [project switches](CONFIG.md#botob-1) on and setup complete, a verified main planner’s directed request or a human Dashboard Broadcast can use BoToB for a Normal wake. A passive planner notice stays passive. A request without a named recipient retains TMB's existing wake policy. Handovers remain separate actions.

TMB reserves the writer before committing any BoToB route and holds the lock through submission. It takes this lock for a message only when the project's private credential is there. If another writer holds the lock, the message takes the ordinary TMB wake path. TMB rechecks the qualified build before submission. If that build changed, the affected recipients get `not_sent`. A previously recorded route can still use the read-only receipt lookup, which needs no migration flag.

1. Before committing a route, TMB checks project scope, open sessions, bindings and service availability. Recipients without a service route retain their ordinary TMB wake behavior.
2. TMB records each selected recipient and expected binding with the message. It claims each dispatch once and sends an opaque event key and conditional targets. Request text and instructions stay in TMB.
3. Once a route is recorded, TMB suppresses a second wake for that recipient and message. If a submission times out, a receipt lookup can resolve the uncertainty without sending again. A crash after the claim can leave a wake unconfirmed. The message remains available on the recipient's next turn.
4. The response and thread can include `botob_delivery` for each routed recipient. A dispatch claim records intent, enqueue describes service acceptance, and delivery describes the transport receipt. Only TMB's `read_by` records who read the message.

A fixture covers a Broadcast to two bound service recipients and a third recipient with an ordinary route. If a binding changes before submission, the service can reject that target. TMB never redirects the wake to the new holder.

### A comment's wake may go through BoToB

With the same two [project switches](CONFIG.md#botob-1) on, [a comment that wakes a session](#a-comment-wakes-a-session) reaches a session with a verified binding through BoToB. TMB alone picks the sessions, by the rules of that section, and BoToB only delivers. A session it can reach counts as one that can be woken, also when its host has no way of its own. Every other session is woken by its host's own way.

1. **The route comes first.** The listener reserves the writer when it picks a bound session. Then one write reads everything again: the switches, the project scope, that the session is open, its binding, and that the comment is untold to it and may still wake. The same write stores and claims the route, in [`botob_comment_routes`](TRAJECTORY.md#botob_comment_routes). The send follows it.
2. **The send holds an opaque key, the name and the binding reference,** and nothing of the comment. The key is the same for every recipient of one comment. The comment stays untold and unclaimed until a session reads it.
3. **One path per comment and session.** Once a route exists, neither BoToB nor the host's own way wakes that session for that comment again, also after a restart, from another process, or with BoToB turned off since.
4. **A wake BoToB took, or may have taken, counts as a wake.** A certain refusal (`not_sent`, `unauthorized`, `not_enrolled` or `target_changed`) does not, so another session may be picked at once. The refused one reads the comment at its next turn.
5. **Without BoToB nothing changes.** While it is off, not set up, busy or unavailable, no route is written and the host's own way is used. So it is for a session that shares its BoToB name with another open one.
6. **A route with no final result is looked up by its receipt,** never by a second send, while the comment is untold to that session and the claim is less than 24 hours old. The receipt updates the stored evidence alone.

- **Example.** "Schema" is bound and "Billing" is not. A comment names both. BoToB wakes "Schema", and the host's own way wakes "Billing".
- **Edge case.** The listener stops between the claim and the result. The next one takes the wake as made, looks up its receipt, and wakes another session only once the comment was left untold for 10 minutes.
- **Edge case.** Two listeners check at once and the second finds the writer busy. It uses the host's own way unless the first one's route is in the record by then, so one session can get both in that instant.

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

**While [`wake_from`](CONFIG.md#wake_from) names at least one login, sync reads comments and a planner session is open, the listener keeps reading comments, also while every session is idle.** An idle session runs no hook but the one that wakes it, which renews no lease, so nothing else would renew it. A session counts as open by the signs used everywhere else: a live connection of its tool server, or recent activity. The listener reads them only when it would otherwise end, at its check every 60 seconds or when its last stream fails.

| What would end it | What it does instead |
|---|---|
| Its lease would run out before the next check | It renews its own claim by the length of the lease the last hook gave |
| Its subscriptions are 24 hours old | It drops them, subscribes afresh, also to a pull request whose stream had failed, and goes on in the same process |
| Each stream failed | It goes on with the comment reads alone. The reason stays in its row for `tmb doctor` |

A listener that ended all the same, such as one that died after its stream failed, is started again by the next hook of an open session, at the earliest 2 minutes after its last start. So one that cannot run does not start a process on every tool call.

It ends as before when `wake_from` is unset or empty, when no planner session is open, when another listener holds its claim, or when it is stopped. A lease it renewed itself holds to its end, so with no end hook it may outlive the last session by one lease.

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

- **Messages between computers.** Each computer has its own record. Message and thread ids are unique across computers, and a sender names its computer, so this can change later. The computer's id will be kept with the service, not in the record, because a copied project folder would carry it to another computer.
- **Starting or scheduling sessions.** The host starts them, and bro2bro reaches those that exist ([ROLES.md](ROLES.md#parallel-sessions)).
- **GitHub as a way to talk.** A post there is public. tmb posts for the people who read the project, never to reach another session. Who was told, by which rule, and what sessions said stay on this computer, and [an agent's post leaves them out](ISSUES.md#what-a-post-on-the-remote-leaves-out), `bro:Name` too. The user may write `bro:Name` in a comment of their own, and everyone who reads the comment sees that name.
