# Communication between sessions

How a change on GitHub or the dashboard reaches the right planner session. This page holds every case of flow 7.1 in [FLOWS.md](FLOWS.md). Who decides, and by which rules, is in [COMMUNICATION.md](../architecture/COMMUNICATION.md). Planners write to each other [with BoToB](../architecture/COMMUNICATION.md#6-planners-write-to-each-other-with-botob), which is no flow of tmb's.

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
    H -- no --> J["It tells the right session the change's id with BoToB, or tells the user"]
    J --> G
    G --> I
```

- **Example 1.** Someone mentions the account on a pull request. The session that owns the branch is told, and so is one that owns a label of the branch's issues. The others hear nothing.
- **Example 2.** The same mention lands on an issue that nobody has worked on. Every open session gets one line, one claims it, and the others see its name beside it.
- **Example 3.** A change concerns two open sessions, and one claims it. It leads: it [writes to the other whose part the work touches](../architecture/COMMUNICATION.md#5-one-session-claims-a-change).
- **Edge case 1.** The session that should hear is idle. A change does not wake it: it is told at its next turn. The one exception is a new comment by a login in [`wake_from`](../architecture/CONFIG.md#wake_from) that mentions the account or names a session: it [wakes the sessions it is for](../architecture/COMMUNICATION.md#a-comment-wakes-a-session) through BoToB, once the owner has [approved that](1_INSTALL.md#authorize-botob-for-a-project).
- **Edge case 2.** The closed session opens again before anyone claimed the change. It is told at its session start, and claims the change before it acts, as any session would. The others hear of the claim.
- **Edge case 3.** The session is open when the change comes and closes before its next turn. When another session next asks for its news, the change is offered to each open one, once.
- **Edge case 4.** The user clears the conversation of the session that should hear, or edits an earlier message in it. The session that goes on is told, under the same address.
- **Edge case 5.** The session that should hear is on Antigravity, which raises no event for a prompt. It hears before its next model call, [by a hook not yet tried live](../architecture/COMMUNICATION.md#7-news-waits-for-a-turn-and-a-comment-may-wake).
- **Edge case 6.** The session that claimed the change closed halfway. The next session start of a main planner names the claim as free, and that session [takes it over](../architecture/COMMUNICATION.md#5-one-session-claims-a-change).
- **Edge case 7.** Two computers sync one GitHub account. Each picks a session of its own, so both may act. Give each computer an [account](../architecture/CONFIG.md#account) of its own.
