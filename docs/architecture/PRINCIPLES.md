# Design principles

The ten principles behind tmb's design. Each has one rule and a few examples, from the easy case to an edge case. The Human here is the user on tmb's other pages and in its prompts.

```mermaid
flowchart LR
    I["Idea"] -->|"planner and Human"| G["Goal: an issue"]
    G -->|"planner"| T["Tasks: one spec each"]
    T -->|"workers"| C["Code"]
    C -->|"checks, review, merge gate"| M["Human merges"]
```

## 1. Idea to goal, goal to tasks

**Idea to goal.** The planner helps the Human turn an idea into a goal that can be acted on. It reads the past decisions and the code graph first, then asks about what the idea leaves open. The goal is recorded as an issue.

- **Example 1.** Human: "Give our website a light and a dark theme." Planner: "Should it also follow the user's system setting?"
- **Example 2.** Human: "The website should default to the dark theme." Planner: "Our docs and code say the default is Auto. Should the new default apply to users who already chose one?"
- **Example 3.** Human: "Add a date picker." Planner: "The UI library we already use has one. Use it, or build our own?"
- **Edge case 1.** Human: "Make it faster." This is not actionable yet. Planner: "Which page, and how fast is fast enough?"

The planner looks at every idea from these angles and raises only the ones that matter for it:

| Angle | The question |
|---|---|
| Scope | What is in, and what is left out? |
| Cost | How much work, and how much to run and maintain? |
| Trade-off | What gets worse so that this gets better? |
| Conflict | Does it contradict a past decision, the docs or the code? |
| Reuse | Does a maintained package or an existing part already do it? |
| Who is affected | Which users, data or other parts change with it? |
| Risk | What can break, and can the change be undone? |
| Generality | Does it solve the general case, or special-case one input? (trustmybot/tmb#306) Proportionate: each edge case it handles has a reason, such as a reproduced defect, a stated requirement, data loss or a security exposure; an unsupported input is refused clearly. |
| Done | How will we know it works? |
| Priority | Why now, and before what? |

**Goal to tasks.** The planner splits the goal into tasks. Each task has a spec: the intent, numbered success criteria (its checklist), the files it may touch and the checks that prove it.

- **Example 1.** The theme goal becomes three tasks: the colour tokens, the toggle, and saving the choice.
- **Edge case 2.** A spec too large for one worker run is split into linked tasks, so each run fits in one context.

### The chain of checklists

**The planner writes the issue's list and each task's, and tmb the review's. The worker owns the task's, the reviewer the review's, the planner the issue's, and a fully ticked list is not questioned.** One issue often has several tasks, so its checklist is the wider one, and each task's is a breakdown of part of it. The issue's depends on the tasks': an item is ticked only once the task items that serve it are.

```mermaid
flowchart LR
    I["Issue's checklist<br/>the planner, when the issue is created"] --> T["Task's checklist<br/>the planner, when the task starts"]
    T --> W["The worker verifies each item is actionable,<br/>does the work and marks each at the close"]
    W -- "all done" --> R["The reviewer judges the branch<br/>and marks the review's checklist with the verdict"]
    R -- "fail: a fix task" --> T
    R -- pass --> V["The planner verifies the issue's checklist<br/>and ticks it with evidence"]
    W -- "an item is not actionable, or cannot be finished" --> A["The planner judges the reason<br/>and changes or removes the item"]
    A --> T
    V --> C["The issue closes"]
```

| List | Where it is | Who writes it | Who owns and ticks it | What holds on it |
|---|---|---|---|---|
| The issue's | Its [Required outcomes](ISSUES.md#closing-an-issue) | Planner, with the Human's agreement on the text | Planner, once the task items that serve an item are ticked and its own check shows it | tmb keeps the issue open while an item is unmet |
| A task's | Its spec's `criteria`, each naming the issue's item or the decision it serves | Planner | Worker, with one line of proof each; the planner on a docs task or when it closes a worker's | The close refuses while an item is unmarked or not done ([3_TASKS.md](../flows/3_TASKS.md)) |
| The review's | `feature_brief`'s `checklist`, numbered; a later round adds the last fail's blocking findings and each item that fail left undone, and a panel's answers and the planner's ruling on it get [their own lists](../flows/3_WORKFLOW.md#panel-review). The first verdict after a panel's reports, the ruling or an ordinary one, gets each blocking finding they and the answers hold | tmb, from the record, so the brief and the verdict at one tip hold the same list | Reviewer, or the planner in a ruling, in `feature_review`'s `checklist`: one entry per item, an item that does not apply counting as done | A verdict is refused while an item is unmarked or a panel's finding is done with a note that does not open with what became of it, and a pass while one is not done, except in a panel reviewer's report or answer, which keeps it as a note. A pass is also refused while a panel's finding it settles is marked as holding; a fail keeps that one as blocking. A ruling, pass or fail, is also refused while the item of an answer that never started is not done with the reason. Any other undone item a fail keeps, with why and the range it judged, as a finding that does not block (a panel's finding keeps who found it, not a range), and the next round's list carries it until it is done. The planner does not question a full one |

- **Example.** The issue asks that finance can open the report's rows in a spreadsheet. One task's list says the file holds the filtered rows, another's that a comma stays inside its cell. Both close fully ticked. The planner checks neither again; it opens a downloaded file in a spreadsheet, then ticks the issue's item.
- **Edge case 1.** The worker cannot finish an item: the library cannot write that format. The planner agrees and changes the item. The issue's item still needs the format, so a new task takes it, or the Human removes it.
- **Edge case 2.** Every task is ticked and the issue's item is still not met: the parts do not work together. That is what the planner's own check is for, and the fix is a new task.
- **Edge case 3.** The reviewer cannot finish an item and finds nothing that blocks. It records no verdict and reports what is left to the planner, who removes what stopped it and starts the review again, or asks the Human for a waiver.
- **Known limit.** tmb checks that each item is marked, never that the mark is true. The task's checks catch a wrong one they test, the review one whose code breaks something, and the planner's check of the issue's checklist a behaviour that is missing. A missing behaviour that no check and no issue item names is caught by none of them.

### Decisions on an issue

**Decisions are recorded, and a conflict goes to the Human.** Every choice on an issue is recorded as a decision. Later checks are judged against the record, not against what someone remembers.

A decision stays in force until a later one says it replaces it, within the scope it names; decisions on different scopes both stand. A later decision that conflicts with an earlier one without saying so is a question for the Human: date order settles nothing. The record keeps the Human's own words apart from the planner's interpretations and assumptions.

- **Example.** A new decision says "default to dark" and an earlier one says "default to Auto". The planner asks the Human; the answer is recorded as the decision in force, naming the one it replaces.

**A confirmed architecture change reaches both ends.** It is written into the project's high-level design (its docs or wiki, where it has one), and the code graph picks up the code that follows ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md)).

## 2. Development and shipped runtime stay apart

tmb has two sides. Nothing from the first appears in the second.

| Side | What it is | For |
|---|---|---|
| Development | These docs, the test harness and the release scripts | People and agents developing tmb |
| Shipped runtime | The role prompts, tools, commands, adapters and dashboard | A user and the agents in the user's project |

- **Example 1.** A role prompt needs a rule these docs also state. The prompt states the rule itself. It does not cite the docs ([who reads these docs](../README.md#who-reads-these-docs)).
- **Example 2.** A feature built for tmb's own needs, such as issue labels, reads the labels from the project's data. It never assumes tmb's labels.
- **Edge case.** tmb is used to develop tmb. The planner reads these docs as that project's design docs, the same as in any user's project.

## 3. Lose nothing at a handoff

Context is lost at each handoff: Human → planner → worker → reviewer → the next session. The record exists to cut that loss. Stability comes first, then efficiency.

- **Example 1.** A session ends in the middle of a task. The next session reads the record and carries on.
- **Example 2.** An issue keeps its comments, so a decision can be found from the work it shaped.
- **Test for a new feature.** Does it cut loss at a handoff, or make a past decision findable? If neither, it does not belong.

## 4. One owner per check

Each role owns one level of quality. No role repeats another's check: a repeated check costs tokens and blurs who answers for a miss.

| Role | Owns | Example |
|---|---|---|
| Human | Intent | "Default to dark." |
| Planner | The environment, the spec, the architecture and product acceptance | Judges whether the change fits the whole system and whether it delivers each outcome the issue requires, with an observable example and its evidence per outcome. It reuses the evidence workers and check runs recorded while it still applies, and runs only the product check that evidence lacks, such as a representative run or a benchmark, on every delivery path and after a waived review. An intermediate pull request claims no goal met. It does not re-run the workers' tests or re-read the diff. It also picks a standard or a deep review at planning, and changes it as the work turns out. |
| Worker | Functionality | At the close, marks every criterion done with one line of proof, or not finished with why; before it, confirms that the code and the tests it touched stay within the task's scopes, and that the tests pass. |
| Reviewer | The diff | Reads it cold and probes what depends on it. It is strict: a missed bug costs more than a rework. |

- **Edge case.** The spec contradicts itself or a fact is missing. The worker stops and reports. It does not guess.
- **System review is a fifth question, not a fifth gate.** Whether the design and its assumptions can reach the goal belongs to no role above; the planner runs the system review in tmb-review in every deep review but that of a branch that changes only docs, reuses a review that still applies, and labels a review it ran in its own context a self-assessment.
- **Why planner and reviewer both.** The planner knows the whole picture but reads a line for what it was meant to do. The reviewer did not write the change, so it catches the local bug the planner would explain away.

## 5. Code enforces, prompts judge

What code can check, code checks. A prompt keeps only the calls that need judgment, because a model may skip a rule that lives only in a prompt.

- **Example 1.** "A task closes only when its checks pass" is a refusal inside the close tool, not a sentence in the worker's prompt.
- **Example 2.** "Does this change fit the architecture?" needs judgment, so it stays with the planner.
- **Edge case.** A gate cannot read the record. It denies. Gates fail closed.

## 6. Remove cleanly

When a design is replaced, the old one is deleted. Code, prompts and docs describe only what is true now.

- **Example.** A setting is renamed. Every page and prompt uses the new name. No "formerly", no commented-out code.
- **Where the reason goes.** The commit message and the pull request.

## 7. Memory is hot and cold

The record is the only source of truth. An agent's context is a disposable copy of part of it. Details are in [MEMORY.md](MEMORY.md).

- **Example 1.** Everything is written to the record as it happens, so a crashed session loses nothing.
- **Example 2.** An agent loads the smallest page it needs and ends at a task boundary.

## 8. The host, through one adapter

tmb is one compiled program, not a plugin of the agent program. The engine never names the host. Everything the host needs is in its adapter. Details are in [ADAPTERS.md](ADAPTERS.md).

```mermaid
flowchart LR
    H1["Claude Code"] --> A1["The adapter"] --> E["The engine"]
```

- **Example 1.** Claude Code changes a file format. The adapter changes. The engine does not.
- **Example 2.** Roles are written once. The adapter turns them into Claude Code's format.
- **Example 3.** Every function is a terminal command or an agent tool.
- **Edge case 1.** An adapter grows a rule of its own. That is a defect: rules live in the engine.
- **What tmb leaves to the host.** Starting agents, running models and managing parallel sessions, on the Human's own login.
- **Host feature or tmb's own.** tmb uses the host's feature when it serves the outcome. Where the host's default works against the outcome, tmb corrects it: with a refusal or a tool when code can check it, with prompt text when only judgment can.
  - **Example 1.** The host can watch a pull request's checks. tmb adds no watcher of its own.
  - **Example 2.** A model tends to answer from memory. Code cannot check that, so the planner's prompt tells it to verify first.
  - **Example 3.** The host lets an agent close its own work. tmb's close tool refuses until the task's checks pass.
  - **Edge case 2.** The host adds a feature tmb already built. tmb's own is removed unless the record or a gate needs it.

## 9. Gate the outcome, never babysit

tmb checks what is delivered, as CI does. Agents work unwatched. There is no guard on each edit and no reading of shell commands.

```mermaid
flowchart LR
    W["Agents work, unwatched"] --> C1["Task close: checks pass on the commit"]
    C1 --> C2["Review: a pass, or the Human's waiver"]
    C2 --> C3["Merge gate: a pass or a waiver covers the commit"]
    C3 --> M["Human merges"]
```

| tmb can | Through | Strength |
|---|---|---|
| Guide an agent | Session-start text and role prompts | Weak: a prompt can be ignored |
| Offer tools | Its tool server and command line | Strong where a step must go through the tool |
| Refuse an outcome | Task close, review, a push to the base branch | Strong: the engine or git enforces it |
| Remember | The record | Lets a new session carry on |

- **Example 1.** A worker's change breaks a test. Nothing stops the edit. The close runs the task's checks on the commit and refuses it.
- **Example 2.** A host fails to raise an event. The merge gate still checks the commit: a later gate catches what an earlier one missed.
- **Edge case.** The Human switches tmb off. That is the Human's choice. tmb does not enforce against its own user.
- **What tmb cannot do.** Make an agent act, see an agent's reasoning, or steer a model mid-turn. So a rule is a refusal or a tool, never a hope.
- **No background program.** tmb runs only when a session, a hook, git, the command line or the dashboard calls it. Periodic work is triggered by what already happens, such as a session start.
  - **The one exception: a listener bound to an open session.** While a session is open, one listener per project may wait for the remote's pull request events ([COMMUNICATION.md](COMMUNICATION.md#when-the-syncer-runs)). Only an open session's hook starts it. It holds a lease that the host adapter sets and that each of the session's hooks renews ([ADAPTERS.md](ADAPTERS.md#what-an-adapter-provides)). It exits when the lease runs out, when the project's last session ends, and after 24 hours at the latest, which is when the remote's subscription expires. While `wake_from` names a login, it stays for as long as a planner session is open ([COMMUNICATION.md](COMMUNICATION.md#the-listener-stays-while-a-comment-may-wake-a-session)). Nothing restarts it outside a session.
  - **Example.** The planner's session waits for a pull request's checks. The listener hears that they finished, and the record has the result before the planner's next turn. The planner closes the session, and the listener stops with it.
  - **Edge case.** The host crashes, so its session-end hook never runs. The listener's lease runs out and it exits by itself. Nothing runs until the next session starts.

## 10. Git before a new wheel

Where git can do the job, tmb uses git. tmb builds nothing of its own unless it must.

- **Example 1.** The push gate on the base branch is git's pre-push hook, so it holds for an agent's push and for a push typed by hand.
- **Example 2.** Two tasks change the same file. There is no lock: each has its branch and worktree, and the merge decides.
- **Edge case.** tmb needs a sandbox or a manager of parallel sessions. The host does that well, so tmb builds neither.
