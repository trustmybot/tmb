# The host adapter

How tmb fits Claude Code: what the adapter does, how subagents start, how a session learns its role, and what the host can deny. tmb is a program of its own, and the host is wired to it. The engine, with its checkpoints and what it writes, is in [ENGINE.md](ENGINE.md).

```mermaid
flowchart LR
    H["Human"] --> P
    subgraph Host["Host, under the Human's own login"]
        P["Planner: the main agent"]
        W["Workers: subagents"]
        R["Reviewer: a subagent"]
        P -- starts --> W
        P -- starts --> R
    end
    subgraph tmb
        A["Host adapter"]
        E["Engine: every rule, every decision recorded"]
        A <--> E
    end
    P -- tools --> A
    W -- tools --> A
    R -- tools --> A
    Host -- "a few hooks: may this run?" --> A
    A -- "allow, or deny with the reason" --> Host
    GH["git's pre-push hook"] --> E
```

The words host, engine, host adapter and checkpoint are in [the glossary](README.md#glossary).

## The engine never names a host

**The engine knows nothing about the host. Everything the host needs is in its adapter.**

- **Example 1: every rule is in the engine.** Each rule is written once, against tmb's own events. A host hook and git's hook only raise an event.
- **Example 2: hooks are for checkpoints.** tmb gates the outcome and does not watch each step an agent takes. A host hook is wired only where a checkpoint needs one, and git's own hook is used wherever git has one.
- **Example 3: tmb leaves the rest to the host.** tmb starts no agent, runs no model and manages no parallel sessions. The host does that better. tmb ships what the host lacks: one record, one code graph, and one workflow with the gate that enforces it.
- **Edge case.** An adapter grows a rule of its own. That is a defect.

## What an adapter provides

**The adapter works with the host's building blocks: a tool server, role and skill files, and events.** Its parts, in full:

| Part | What it does |
|---|---|
| Detect | Finds the host's program on the machine. |
| Set up | Registers tmb's tool server with the host, writes the roles and the skills in the host's format, and wires the host's events to the engine. Per project, when the Human runs init. |
| Share folders | Hands the host the project's shared folders, so every worktree the host makes links them from the main folder ([CONFIG.md](CONFIG.md#shared-folders-are-linked-not-installed)). Claude Code takes them as its own worktree-link setting, beside the Human's own entries. The engine gives only the list and names no host key. |
| Name what is left | Lists the steps only the Human can take, such as trusting the project, and any wiring that is missing. |
| Translate events | Turns a host event into the engine's neutral question, and the engine's allow or deny into the host's answer. |
| Ask the Human | Shows a command's questionnaire with the host's own question UI and hands back the answers ([Questions reach the Human the host's way](#questions-reach-the-human-the-hosts-way)). |
| Recommend models | Names the host's models and efforts, the pair it recommends for each role, and how a start names another ([Each role runs on its own model](#each-role-runs-on-its-own-model)). |
| Report limits | Says what the host cannot do, such as deny a tool call or set a model per role. The adapter states its limits. The engine reads one: how much text a session start may carry, and it cuts the project's state to fit. |
| Reconnect | Says how a session picks up tmb's tools again after the tool server moved to a new build. |
| Remove | Undoes exactly what setup added. |

The roles, skills and rules themselves are written once, in no host's format ([`PROMPT_FILES.md`](../prompt-engineering/PROMPT_FILES.md#7-written-once-in-no-hosts-format)). The adapter also writes a skill's reference files and names them in the skill's marked main file, the only proof it has that they are tmb's: any other file in the skill's folder is the Human's and stays. Every role gets the shared rules at its start.

| Host | Support | Tools | Roles |
|---|---|---|---|
| Claude Code, command line and desktop app | Supported | Tool server from the project's settings | Agent files in the project |

## The planner starts every subagent

**The planner, the host's main agent, starts and manages every subagent: tmb's worker and reviewer, and any agent the project adds.** tmb does not start the host's models and never reads, stores or passes on a login.

| Step | Who |
|---|---|
| Decide that a task needs a worker | Planner |
| Prepare the task's branch, a worktree and the brief | Engine |
| Start the worker as a subagent, in a folder of its own | Planner (the host) |
| Check that the start is allowed: the task is open, its worktree is ready | Engine, asked by the adapter |
| Make the worker's folder the task's worktree, when the worker first reads its brief | Engine |
| Do the work, reading the brief and the code graph through tmb's tools | Worker |
| Run the checks, record the result, close or refuse, and report what changed outside the task | Engine |

- **Example 1.** One task needs a worker. The planner asks the engine to start the task, then starts the worker as a subagent. The worker reads its brief through tmb's tools.
- **Example 2.** Several workers at once. That is the host's parallel subagents plus git: each worker has its own task, branch and worktree ([ROLES.md](ROLES.md#parallel-lanes)).
- **Edge case.** The planner starts a worker whose task is not open or whose worktree is not ready. The engine denies the start.

Why this way:

- **It runs on the Human's subscription.** The work is ordinary use of the host by its own user. Anthropic's terms do not allow a third-party program to route requests through a user's subscription login, so a design where tmb starts Claude itself would need an API key.
- **It uses what the host already does well:** parallel subagents, a model and effort per role, isolation in worktrees that link the project's shared folders, and permission prompts shown to the Human.
- **It works wherever the host runs.** Claude Code fires the same events in its command line and in its desktop app. Planned: tmb's own desktop program (trustmybot/tmb#79).

## Cold start

**A plain host agent does not work out that it is the planner, so tmb tells it at the start of every session.** `tmb init` wires this once ([1_INSTALL.md](../flows/1_INSTALL.md#session-start)).

- **Example 1.** A session opens. The host raises its session start event, and the engine answers with the role, the rules and the open work. The engine's own sections carry facts only; what to do with them is in the role and the skills.
- **Example 2.** The role prompts tell the planner to plan, write a spec and ask the engine to start a task.
- **Edge case.** The agent ignores a prompt. The gate still holds: the host itself asks the engine at a checkpoint, and the engine answers from the record.

| Part | What it does | Can an agent skip it? |
|---|---|---|
| The role prompts guide | They tell the planner what to do. | Yes. An agent can ignore a prompt. |
| The gate holds | The host asks the engine at a checkpoint. | No. |

## Questions reach the Human the host's way

**A command that needs the Human's answers builds one questionnaire. The adapter shows it with the host's own question UI. The terminal asks only where the host has none.**

```mermaid
flowchart TD
    A["A command needs the Human's answers"] --> B["The engine builds one questionnaire: plain English, the recommended option first"]
    B --> C{"Does the host have a question UI?"}
    C -- yes --> D["The whole questionnaire goes to the adapter as one JSON document"]
    D --> E["The adapter lays it out as the host's cards"]
    E --> F["The planner sums up what tmb found, then shows the cards"]
    F --> G["All the answers come back in one call"]
    C -- no --> T["The terminal asks one question at a time, as numbered choices"]
    G --> H["One apply step stores the answers, and who gave them"]
    T --> H
```

| Step | Who |
|---|---|
| Word each question, order its options and pick the recommended one | Engine |
| Fit the questionnaire to the host's question UI | Adapter |
| Sum up long output and show the cards | Planner |
| Choose | Human |
| Check the answers and store them, all or none | Engine |

A question holds everything a person new to tmb needs to answer it:

| Part | What it holds |
|---|---|
| What tmb does here | One or two sentences before the question |
| The question | One decision, in plain English |
| The options | The recommended one first, with its reason. Each option says its benefit and its cost in one line |
| What tmb found | The actual values the answer is about, such as the commands or the branch names |
| The stored value | On a second run, the first option keeps the value stored now |
| The kind | Pick one, pick several, or consent. A consent question recommends nothing |

- **Example 1: in a Claude Code session.** The planner asks tmb for onboard's questionnaire and gets one JSON document. The adapter has laid it out for AskUserQuestion. The planner says in two lines what tmb found, shows the cards and sends every answer back at once. The cards hold the Human's choices, the review mode and issue sync; the document lists the values tmb recommends for the rest.
- **Example 2: on a bare terminal.** `tmb onboard` walks the same questionnaire one question at a time. Each option has a number, the recommended one is 1, and Enter takes it.
- **Example 3: long output.** A command prints forty lines. In a session the planner tells the Human what matters in a few lines and offers the rest.
- **Edge case 1: the host's limits.** AskUserQuestion takes four questions a card and four options a question. The adapter splits a longer questionnaire into cards. The engine knows no such limit.
- **Edge case 2: a command typed inside a session.** No terminal is there to answer. The command prints one line saying the planner asks, and the planner shows the cards.
- **Edge case 3: nobody can answer.** In an unattended run each question takes its recommended option. A step only the Human may take stays unset ([PERMISSIONS.md](PERMISSIONS.md)).

The wording is written once, in the engine. No role prompt or skill words a question of its own, so the card and the terminal always ask the same thing.

## Each role runs on its own model

**The host runs the models. Each subagent role's header names its default model and effort, the project may set its own pair for a role, which wins, the adapter writes the result into the host's role definitions, and the planner may name another for one start.**

| Step | Who |
|---|---|
| Name a default model and effort in each subagent role's header ([PROMPT_FILES.md](../prompt-engineering/PROMPT_FILES.md#3-promptsroles-what-one-role-needs-on-every-run)) | tmb |
| Name the host's models and efforts, and the pair it recommends for each role | Adapter |
| Choose a pair for the worker and for the reviewer, at onboarding or later ([2_ONBOARD.md](../flows/2_ONBOARD.md)) | Human |
| Write each role's pair into its definition: the project's when set, else the header's, with the header's other fields the host reads | Adapter |
| Start one subagent on another pair when the task calls for it, the way the adapter says the host takes it | Planner |

- **Example 1.** Onboarding in Claude Code recommends Opus at medium effort for the worker and for the reviewer. The Human keeps both. Every worker and reviewer then runs on them, whatever model the planner's session uses.
- **Example 2.** A feature branch holds only docs tasks. The planner starts the reviewer on a cheaper model for that review. The reviewer's stored pair does not change.
- **Example 3.** A task is hard. The planner starts its worker at a higher effort.
- **Edge case 1.** The Human picks "same as this session". The project stores that choice, and the adapter writes the role to run on the session's model and effort, whatever its header names. In Claude Code the role's model is `inherit`, with no effort.
- **Edge case 2.** A role has no pair. A shipped role runs on its header's pair; a role the project created has no header, so it runs on the session's model and effort.
- **Edge case 3.** A pair names a model but no effort. The role takes no effort, so the host uses its default for that model: the header's effort may not suit another model.
- **Edge case 4.** The Human types a model the adapter did not list, such as a local one. The engine stores the name as given and never checks it, and the model's provider is the host's own setup.

Every record names the role that made it. How the role is checked is in [ROLES.md](ROLES.md#how-roles-are-enforced).

## What the host can deny

**What the host cannot raise or deny, a later checkpoint catches.** The adapter reports the limit and nothing switches over.

| Question | Claude Code |
|---|---|
| Can it deny an action? | Yes, from the project's settings, inside subagents too |
| When does it ask tmb? | Only for the tools named in [tmb's own events](ENGINE.md#tmbs-own-events) |
| Does it name the agent that makes a call? | Yes |

- **Example.** The engine refuses a worker's start. The adapter turns the refusal into the host's own deny, with the reason.
- **Edge case.** The host raises no event for an action. The close and the push check every change, whatever the host raised.
