# Communication

How news reaches the right planner session, and how planner sessions on one computer talk to each other. Read it before you change the syncer's edge, who is told of a change, or a message between sessions.

**bro2bro is Planned (trustmybot/tmb#1146).** Until it is built, [ENGINE.md](ENGINE.md#tmbs-own-events) says who is told of a change. The steps in time are in [7_COMMUNICATION.md](../flows/7_COMMUNICATION.md).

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

How the syncer runs is in [TRAJECTORY.md](TRAJECTORY.md#when-the-syncer-runs).

## 2. Only planner sessions have an address

**A planner session sends and receives. A worker or a reviewer does neither, whatever host it runs on: it talks only to the planner that started it.** So a task has one source of instructions, its spec.

- **Example.** A Claude Code planner starts a worker on Codex with [`tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host). The worker reads its task from the record and closes it. No message is sent, because starting an agent is not a conversation.
- **Edge case 1.** Another planner has something to say about that worker's task. It tells the planner that owns the task.
- **Edge case 2.** Sessions of two projects are open on one computer. Each hears only of its own project.

**A session is open while its host is connected to tmb, or while it was active a short time ago.** A recorded end alone does not say it: a host that was killed never records one, and one host records an end after every turn.

- **Example.** A computer restarts with three sessions open. None of them recorded an end, and none counts as open.
- **Edge case 1.** A session sits idle for an hour, still connected. It is open.
- **Edge case 2.** A host gives tmb no id for a session, as some do before its first tool call. Such a session can neither send nor claim, since nobody could say who did.

## 3. Every session has a name

**tmb uses the name the host shows for the session, where a program can read it. Where it cannot, tmb gives the session a short name. The user can change it.** A name is how people and sessions address one session, so no project has to follow a naming scheme.

- **Example 1.** The user called a session "Billing" in the host. A message to "Billing" reaches it.
- **Example 2.** The host gives no name. tmb names the session, and the session start says the name.
- **Edge case 1.** Two open sessions have one name. tmb adds a number to the later one.
- **Edge case 2.** The user renames a session. Its earlier messages stay its own: they are tied to the session, not to the name.
- **Edge case 3.** The user clears a conversation, and the host goes on under a new session id. Where the host says which session it continues, the new one takes over the name, the labels, the unread messages and the claims. Where it does not, the old session counts as closed, and what waited for it can be claimed.
- **Unconfirmed.** Which hosts let a program read the name, and which say what a cleared conversation continues.

## 4. The first rule that matches picks who hears

**bro2bro picks the session by fixed rules over the record. No model guesses, and each delivery says which rule chose it.** The rules hold for a change on the remote, a mention of the project's account and a change on the dashboard. They need no label and no setting.

| Order | Rule | Rests on |
|---|---|---|
| 1 | One planner session is open: it hears everything | Nothing |
| 2 | The text names a session as `bro:Name`, and its writer is the user, the project's account or a member of the project | The session's name |
| 3 | A session is doing that work now: a task or a feature branch it started, or that branch's pull request | The record |
| 4 | A session worked on it before: it started a task on that issue, its parent or a sub-issue, or wrote a note or a decision there. The latest one wins | The record |
| 5 | The issue carries a label that the user gave to a session | The project's own labels, whatever they are called. Optional |
| 6 | None of these, or several sessions fit equally: each of them gets one line, and the first to claim it acts | Nothing |

- **Example 1.** A check fails on a pull request. The session whose feature branch it is hears of it, and the others do not.
- **Example 2.** A comment mentions the account on an issue nobody has touched, in a project with no labels. Every open session gets one line, and the first to claim it answers.
- **Example 3.** The user gave a session the project's `backend` label. A new issue with that label goes to that session.
- **Edge case 1.** An open session and a closed one both fit a rule. The open one gets it.
- **Edge case 2.** Only a closed session fits. The change waits for it, and each open session gets one line saying so, so one of them can claim it.
- **Edge case 3.** No session is open. The change waits for the next one that opens, and the rules are read then.
- **Edge case 4.** The rules picked the wrong session. It hands the change over ([section 6](#6-a-request-is-claimed-by-one-session)).
- **Edge case 5.** A comment says "the Billing page is broken", and a session is called "Billing". The name is not marked, so rule 2 does not match. A stranger's comment never matches it, marked or not, so nobody outside the project steers who is told.
- **Edge case 6.** A session changed the label of forty issues. That is not work on them, so rule 4 does not count it.

**The choice is made once, and kept as one delivery for each session it picked.** A session is told from its own unread deliveries, so one session hearing of a change takes nothing from another. If each session applied the rules at its own turn, their answers could differ, and a change could reach two sessions or none.

- **Example.** A change went to one session, which hands it to another a day later. The second has a new unread delivery, however much it was told in between.
- **Edge case 1.** A session opens for the first time. It starts from the record as it is, and is told only what waited for a session: changes nobody could be picked for, and active notices.
- **Edge case 2.** A whole read of the remote brings in hundreds of old items. They are told as [one line that counts them](ENGINE.md#tmbs-own-events), to the open session that was active last.
- **Edge case 3.** GitHub did not take a change the user made. The rules pick who is told of it, as for any change to that issue.
- **Edge case 4.** A session's own changes are not news and are told to nobody, as today. A claim, a handover and a takeover are told to the sessions they concern.

What a change's line holds, and what the planner may do with a post, depend on who wrote it. bro2bro changes neither: [ENGINE.md](ENGINE.md#tmbs-own-events) and [ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it) hold those rules.

## 5. A notice tells every session

**A notice reaches every open planner session once, and stays active until its sender lifts it.** It asks for no answer.

- **Example 1.** "Hold merges into dev." Each session reads it at its next turn. When the sender lifts it, each session is told that too.
- **Example 2.** A session opens while the hold is active. It gets the notice at its session start.
- **Edge case 1.** The sender's session ended and the notice is still active. Any planner session may lift it when the user says so.
- **Edge case 2.** A session is idle. The notice does not wake it. It reads the notice before it does anything else.

## 6. A request is claimed by one session

**A request asks for work. It goes to one named session or to all of them, and exactly one session claims it.** The others see who has it, so no work is done twice.

- **Example 1.** "Please review the schema draft", to the session "Trajectory". It claims the request, does it and answers in the same thread.
- **Example 2.** "Who can fix this check?", to everyone. The first claim wins, and a later one is refused with the winner's name.
- **Example 3.** A session that claimed something it should not have hands it to another by name. The record keeps who passed what to whom.
- **Edge case 1.** Two sessions claim at the same moment. The record accepts one.
- **Edge case 2.** The session that claimed it is no longer open. The claim stays under its name, and the others see that its holder is gone. One of them may take it over, and the record keeps the takeover. Being quiet is not being gone: a claim never ends by itself.
- **Edge case 3.** The named session declines. The sender is told, with the reason.

Messages about one subject form a thread.

## 7. A message is saved first, then delivered

**tmb writes a message to the record before it delivers it, and marks it read when it hands it to the session.** So a crash loses none, and no agent spends a turn on answering "received".

A session gets its messages at two moments:

| Moment | How |
|---|---|
| At work, or at its next turn | The host's hook adds the message to the turn |
| Idle | A request may wake the session, where the host has a supported way. A notice, and news, never do |

| Host | At work or at its next turn | Waking an idle session |
|---|---|---|
| Claude Code | The prompt hook tmb already uses | **Unconfirmed:** its own local messaging between sessions |
| Codex | The prompt hook tmb already uses | **Unconfirmed:** its command that queues a message to a thread |
| Antigravity | **Unconfirmed:** the hook it runs before each model call. It raises no prompt event, and the first turn after the app opens may have no tmb tools | No supported way is known: the message waits |

- **Example.** A request to a named session wakes it. A request to everyone wakes none while any open session is at work; when all are idle, it wakes the one that was active last.
- **Edge case 1.** The host cannot wake a session. The message waits for its next turn, and the sender can see that it is still unread.
- **Edge case 2.** A message does not fit in the host's text budget. It stays untold and comes at the next turn, by [the rule for news](ENGINE.md#tmbs-own-events).
- **Edge case 3.** The service is not running. Nothing is lost: hooks read the messages from the record, and only waking has to wait.
- **Never by typing.** tmb does not type into a host's terminal, because it would mix with what the user types there.

A trial on the three hosts settles every line marked unconfirmed, before any of this is built.

## 8. Sessions speak A2A, and the record keeps the messages

**bro2bro uses the public [A2A protocol](https://github.com/a2aproject/A2A/blob/main/docs/specification.md) for how sessions talk, and the record for what they said.** tmb invents no message format of its own. One service per computer speaks A2A for all sessions, and each host's adapter delivers.

| In tmb | In A2A |
|---|---|
| A planner session | An agent, with its card |
| A notice, an answer | A message |
| A request | A task, with its state: submitted, working, completed, canceled, failed or rejected |
| A thread | A context |

A2A leaves three things out, and tmb adds them: one message to every session, a message kept for a closed session, and a request that only one session can claim.

- **Example.** A session claims a request. Its A2A task turns from submitted to working, and the record holds the claim.
- **Edge case 1.** Every open session runs on Claude Code. They may use that host's own messaging instead. A message to sessions on different hosts goes through bro2bro for all of them, so its thread is whole.
- **Edge case 2.** Two sessions run one host with models of different vendors. The host decides, not the model: they may use the host's own way.

## 9. A message gives no permission

**A message from another session is never the user's approval, and it stays on this computer.**

- **Example 1.** A session writes "the user said to merge". The receiver treats it as a report, and asks the user where the user's yes is needed.
- **Example 2.** A message quotes a GitHub comment. The rules on who wrote that comment still hold after it is passed on.
- **Edge case 1.** Another program on the computer calls the service. It answers only programs of the same user, and listens on this computer alone.
- **Edge case 2.** The syncer sends local issues or comments to GitHub. A message is never one of them, whatever the [`sync`](CONFIG.md#sync) setting names.

## What tmb leaves out

- **Messages between computers.** Each computer has its own record. Message and thread ids are unique across computers, and a sender names its computer, so this can change later.
- **Starting or scheduling sessions.** The host starts them, and bro2bro reaches those that exist ([ROLES.md](ROLES.md#parallel-sessions)).
- **GitHub as a way to talk.** A post there is public. tmb posts for the people who read the project, never to reach another session.
