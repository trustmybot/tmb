# Communication between sessions

How a change on GitHub reaches the right planner session, and how planner sessions send each other notices and requests. This page holds every case of flows 7.1, 7.2 and 7.3 in [FLOWS.md](FLOWS.md). Who decides, and by which rules, is in [COMMUNICATION.md](../architecture/COMMUNICATION.md).

All three flows are built. Of the messages between sessions, only a request, and its final outcome for the session that sent it, wake an idle session. The user's own message to every session, sent from the dashboard, wakes each idle one. Of the changes on GitHub, only [a comment by a login the user listed](../architecture/COMMUNICATION.md#a-comment-wakes-a-session) in `wake_from` wakes a session. Waking is built on Claude Code and Codex. On Claude Code it is tried in throwaway sessions that another program drives and in the desktop app, not yet in the interactive terminal, nor in the desktop app [after the session's folder changed](../architecture/COMMUNICATION.md#7-a-message-is-saved-first-then-delivered). On Codex it is tried with the session open in the desktop app, not yet in the terminal program or with every Codex program closed, where the line that wakes it waits. **Planned (trustmybot/tmb#1146):** waking one on Antigravity.

```mermaid
flowchart LR
    A["Something to tell"] --> K{"What is it?"}
    K -- "a change on GitHub or the dashboard" --> N["7.1: to each session it concerns"]
    K -- "for every session to know" --> O["7.2: a notice"]
    K -- "work for one session" --> Q["7.3: a request"]
```

## A change reaches the right session

**Flow 7.1. The change is recorded first, then the rules pick who hears of it.** The rules are combined, and each open session they pick is told. They are in [a table of six](../architecture/COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it).

```mermaid
flowchart TD
    A["A change or a mention is in the record"] --> B{"Is any planner session open?"}
    B -- no --> W["It waits, picked for nobody, until a session opens"]
    W --> B
    B -- yes --> C{"Whom do the rules pick? Asked once"}
    C -- "one open session" --> D["It is told at its next turn"]
    C -- "only sessions that are closed or hear nothing at a turn" --> E["It waits, and each open session gets one line saying so"]
    C -- "several open sessions" --> F["Each of them gets one line"]
    C -- "nobody" --> K["Every open session gets one line"]
    K --> G
    D -. "it closes, or 24 hours pass, before it is told" .-> E
    E --> G["The first to claim it acts"]
    F --> G
    D --> H{"Is it that session's work?"}
    H -- yes --> I["It acts, by the rules on who wrote the post"]
    H -- no --> J["It hands it over by name"]
    J --> D
    G --> I
```

- **Example 1.** Someone mentions the account on a pull request. The session that owns the branch is told, and so is one that owns a label of the branch's issues. The others hear nothing.
- **Example 2.** The same mention lands on an issue that nobody has worked on. Every open session gets one line, one claims it, and the others see its name beside it.
- **Example 3.** A change concerns two open sessions, and one claims it. It leads: it [asks the sessions the rules missed](../architecture/COMMUNICATION.md#6-a-request-is-claimed-by-one-session).
- **Edge case 1.** The session that should hear is idle. A change does not wake it: it is told at its next turn. The one exception is a new comment by a login in [`wake_from`](../architecture/CONFIG.md#wake_from) that mentions the account or names a session: it [wakes the sessions it is for](../architecture/COMMUNICATION.md#a-comment-wakes-a-session).
- **Edge case 2.** The closed session opens again before anyone claimed the change. It is told at its session start, and claims the change before it acts, as any session would. The others hear of the claim.
- **Edge case 3.** The session is open when the change comes and closes before its next turn. When another session next asks for its news, the change is offered to each open one, once.
- **Edge case 4.** The user clears the conversation of the session that should hear. The session that the clear starts is told, under the same address.
- **Edge case 5.** The session that should hear is on Antigravity, which raises no turn. The other open sessions get their line at once. With no other session open, `session_message` with `list` shows the change.
- **Edge case 6.** The session hands the change to a name that no session has. The handover is refused and names the open sessions.
- **Edge case 7.** Two computers sync one GitHub account. Each picks a session of its own, so both may act. Give each computer an [account](../architecture/CONFIG.md#account) of its own.

## A notice to every session

**Flow 7.2. One session, or the user, tells all of them, and the notice holds until its sender lifts it.** The user's goes the same way from [the dashboard](../architecture/COMMUNICATION.md#5-a-notice-tells-every-session).

```mermaid
sequenceDiagram
    participant A as Sending session
    participant R as Record
    participant B as Open session
    participant C as Session opened later
    A->>R: Notice: hold merges
    R-->>B: At its next turn, once
    C->>R: Session start
    R-->>C: The active notice
    A->>R: Lifted
    R-->>B: At its next turn: lifted
    R-->>C: At its next turn: lifted
```

- **Example.** A session asks all others to hold merges for an hour. Nobody answers, and the sender can see who has read it.
- **Edge case 1.** A session never had a turn between the notice and its lifting. It is told of neither. One that was closed when the notice came, and is resumed before the lifting, is told of both.
- **Edge case 2.** The sender's session ended. The notice stays active, and another planner session lifts it on the user's word.
- **Edge case 3.** The user sent the notice. No session lifts it, open or not: the user ends it on the dashboard, or replaces it there: a session that read the old one is told of the new one first, as that one wakes it, then of the old one's end.
- **Edge case 4.** A session reads the notice in the middle of a step it forbids. It stops where that is safe, and tells the user what is half done.
- **Edge case 5.** A session is idle. Another session's notice does not wake it: it reads the notice at its next turn. The user's own, sent from the dashboard, [wakes each idle one](../architecture/COMMUNICATION.md#7-a-message-is-saved-first-then-delivered) where its host has a way; any other hears at its next turn, or on Antigravity at its start or when it lists its messages.

## A request that one session claims

**Flow 7.3. A request is open until one session claims it, and that session answers in the same thread.**

```mermaid
stateDiagram-v2
    [*] --> Open: saved in the record
    Open --> Open: the named session hands it over
    Open --> Claimed: the first claim wins
    Claimed --> Claimed: handed over by name
    Claimed --> Claimed: taken over, once its holder is gone
    Claimed --> Done: answered in the thread
    Claimed --> Failed: the work could not be done, with the reason
    Open --> Declined: the named session declines, with the reason
    Open --> Withdrawn: the sender withdraws it
    Claimed --> Withdrawn: the sender withdraws it
    Done --> [*]
    Failed --> [*]
    Declined --> [*]
    Withdrawn --> [*]
```

- **Example 1.** A planner on Claude Code asks the session "Schema" on Codex for a review. That session reads it at its next turn, claims it and answers.
- **Example 2.** A request to everyone. Two sessions claim it at once, one wins, and the other is told who has it.
- **Example 3.** The session that claimed a request was closed halfway. Another session sees that its holder is gone, takes the claim over and reads the thread before it goes on.
- **Example 4.** The named session is idle on Claude Code or Codex. The request [wakes it](../architecture/COMMUNICATION.md#7-a-message-is-saved-first-then-delivered): it starts a turn with the request in it.
- **Example 5.** A request to everyone wakes one session: of the others that can be woken, the one active last. One in the middle of a turn finishes it first.
- **Example 6.** The request is completed, declined or given up while its sender is idle. That wakes the sender once, with the answer or the reason. A claim, a later answer and a withdrawal wake nobody.
- **Edge case 1.** The named session is idle on a host tmb cannot wake. The request waits for its next turn, and the sender sees that it is unread and may ask someone else.
- **Edge case 2.** The named session is closed. The sender is told at once, and the request waits as a change does in flow 7.1.
- **Edge case 3.** The request asks for something only the user may approve. The receiver asks the user: the sender's word is [no approval](../architecture/COMMUNICATION.md#9-a-message-gives-no-permission).
- **Edge case 4.** The sender ended before the answer came. The answer waits in the thread for the user or a later session to read.
