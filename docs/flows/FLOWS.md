# The list of tmb's flows

Every flow of tmb, in the order it runs. A flow is a sequence with its own start, its own actors and its own end. Each flow has one line in the table, a state, a link to the page that holds its steps, and one chart of its ideal case.

```mermaid
flowchart LR
    G1["1. Install"] --> G2["2. Cold start"]
    G2 --> G3["3. Agent task handling"]
    G3 --> C["Gates: task close, review, merge"]
    C --> M["User merges"]
    G4["4. Extending the team"] -.-> G3
    G5["5. Reporting tmb bugs"]
    G6["6. Reviewing a paper"]
    G7["7. Communication between sessions"] -.-> G3
```

The three gates are in [ENGINE.md](../architecture/ENGINE.md), and who owns each check is in [3_TASKS.md](3_TASKS.md).

## 1. A flow exists when it has a line here

**This page decides which flows tmb has. A pull request that changes a flow also changes that flow's line here and its steps page.**

- **Example 1.** A pull request changes what a task close requires. It also edits the line of flow 3.1 in the table below, and the steps in [3_TASKS.md](3_TASKS.md).
- **Example 2.** A pull request adds a flow. It adds the flow's line and its chart here, and its steps to a steps page.
- **Example 3.** A gate, a mode, a command or a workspace shape is not a flow, so it has no line here. The push gate and multi-repo workspaces are sections of [3_GIT.md](3_GIT.md), a task's failures of [3_TASKS.md](3_TASKS.md#retry-and-escalation), a project with no remote of [3_WORKFLOW.md](3_WORKFLOW.md#a-project-with-no-remote), cleanup of [1_INSTALL.md](1_INSTALL.md#debugging), parallel sessions of [ROLES.md](../architecture/ROLES.md#parallel-sessions) and the unattended run of [ENGINE.md](../architecture/ENGINE.md#unattended-mode).
- **Edge case.** A flow's line here and its steps page disagree. The question goes to the user, and both are changed to agree ([docs/README.md](../README.md#when-two-things-disagree)).

## 2. The ideal case is here, every other case is in the steps page

**This page shows each flow once, as a chart of the case where nothing goes wrong. The failures, the other cases and how to debug them are in the page the flow's line links.**

- **Example 1.** The chart of flow 1.2 shows an update that is found, verified and installed. What happens otherwise is in [1_INSTALL.md](1_INSTALL.md#upgrade).
- **Example 2.** No other page repeats a chart from this page. A steps page starts where the ideal case ends.
- **Edge case.** Group 5 has no page of its own. The steps of flow 5.1 are in [1_INSTALL.md](1_INSTALL.md#bug-reports), and its line links there.

## 3. A flow keeps its number

**Flows are grouped by when they run and numbered inside their group. Other pages cite a flow by its number, so the number does not change.**

- **Example 1.** "Flow 1.1" is Install and session start: group 1, first flow.
- **Example 2.** [3_WORKFLOW.md](3_WORKFLOW.md) writes "flow 3.9" to point at the feature branch.
- **Edge case.** A flow is removed. The flows after it keep their numbers, so every citation still points at the same flow. Its number stays unused: there is no flow 3.2.

## 4. An unbuilt flow is marked Planned

**A flow that is designed but not built has "Planned" and its GitHub issue in the State column. A built flow says "Built" and names no issue.**

- **Example 1.** Flow 3.1, the task, is Built.
- **Example 2.** Flow 4.2, Creating an agent or a skill, is Built.
- **Edge case.** A flow can be built in part. Flow 4.1 ships a published skill from git; the registry search, tool servers and host plugins are Planned (trustmybot/tmb#112).

## 5. One test per flow

**Every flow has one scenario test of its ideal case, so the flow and the code cannot drift apart unseen.**

- **Example.** A change breaks the ideal case of a flow. That flow's test fails.

## Every flow

The complete list. "Steps" links the page that holds every case of the flow.

| # | Flow | What happens | State | Steps |
|---|---|---|---|---|
| 1.1 | [Install and session start](#11-install-and-session-start) | The user installs tmb in one step and runs `tmb init` once per project. Every session start then briefs the planner from the record. | Built | [1_INSTALL.md](1_INSTALL.md) |
| 1.2 | [Updates and channels](#12-updates-and-channels) | An install follows one channel and updates itself, and an update is hot: a running session's engine moves to the new build at its next fresh tool list or tool call, whatever tasks are open. | Built | [1_INSTALL.md](1_INSTALL.md#upgrade) |
| 2.1 | [First contact](#21-first-contact) | At the first session with the settings not set, the planner applies the base branch and the checks tmb suggests from the repo's files, and tells the user. | Built | [2_ONBOARD.md](2_ONBOARD.md) |
| 2.2 | [Index and code-graph refresh](#22-index-and-code-graph-refresh) | `tmb init`, `tmb index` or the dashboard's Index button builds a code graph per repo from its base branch. Init leaves a current one alone and has one background process build those missing or behind. A lookup that finds the graph behind brings it forward first; one that finds none is refused, saying whether it is being built. | Built | [@trustmybot/code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) |
| 3.1 | [Task](#31-task) | The planner writes the spec, a worker implements, the engine runs the checks at close, the reviewer reviews, and the user merges. A docs task is the same, written by the planner. | Built | [3_TASKS.md](3_TASKS.md) |
| 3.5 | [Pull request comment triage](#35-pull-request-comment-triage) | A sync with the remote brings review comments into the record, and the planner sorts them into tasks on the pull request's branch, after the user's yes unless the project's account wrote them. | Built | [3_TASKS.md](3_TASKS.md) |
| 3.9 | [Feature branch](#39-feature-branch) | Tasks close on their checklists and checks and are fast-forward merged into a feature branch. The branch is reviewed once and merges as one pull request. | Built | [3_WORKFLOW.md](3_WORKFLOW.md) |
| 4.1 | [Published extension lifecycle](#41-published-extension-lifecycle) | The planner finds and vets a published skill, tool server or host plugin for a capability gap, and the user approves each install. | Built for a published skill from git; the rest Planned (trustmybot/tmb#112) | [4_EXTENDING.md](4_EXTENDING.md) |
| 4.2 | [Creating an agent or a skill](#42-creating-an-agent-or-a-skill) | The planner creates an agent on its own call, or drafts a project skill for the user to approve. A consultant is such an agent: it advises, and the user decides. | Built | [4_EXTENDING.md](4_EXTENDING.md) |
| 5.1 | [Bug report](#51-bug-report) | When tmb itself breaks, or on `tmb feedback`, the user reads a cleaned draft. Nothing is sent without the user's yes. | Built | [1_INSTALL.md](1_INSTALL.md#bug-reports) |
| 6.1 | [Paper review](#61-paper-review) | The user asks for a research paper to be checked. Code checks its structure, the rules it must follow and each claim against its data, and reports a verdict per claim; the user settles what stays judgment. | Built | [PAPER_REVIEW.md](../architecture/PAPER_REVIEW.md) |
| 7.1 | [A change reaches the right session](#71-a-change-reaches-the-right-session) | A change or a mention on GitHub is told to each planner session it concerns, picked by fixed rules over the record. | Built | [7_COMMUNICATION.md](7_COMMUNICATION.md#a-change-reaches-the-right-session) |
| 7.2 | [Notice](#72-notice) | One planner session, or the user, tells all the others something that holds until it is lifted. | Built | [7_COMMUNICATION.md](7_COMMUNICATION.md#a-notice-to-every-session) |
| 7.3 | [Request](#73-request) | A planner session asks for work, one session claims it, and the answer comes in the same thread. | Built | [7_COMMUNICATION.md](7_COMMUNICATION.md#a-request-that-one-session-claims) |

## Ideal cases

One chart per flow, under the flow's number and name.

### 1.1 Install and session start

```mermaid
flowchart LR
    A["User installs tmb in one step"] --> B["tmb init in the project"]
    B --> C["Record created; adapter writes the host's tools, roles and events"]
    C --> D["git's pre-push hook added; code graph indexed"]
    D --> E["User opens the host in the project"]
    E --> F["Session start: the engine briefs the planner from the record"]
    F --> G["First session: 2.1 First contact"]
```

### 1.2 Updates and channels

```mermaid
flowchart LR
    A["An open session in use, every 2 minutes on dev and every hour on rc and stable, or tmb update"] --> B["Look for a newer build on this channel"]
    B --> C["Download in the background, verify, keep"]
    C --> D["Install at once; in mode notify, on tmb update after the user's yes"]
    D --> E["Every tmb call runs the installed build at once; a running session's engine moves at its next fresh tool list or tool call, whatever tasks are open"]
    E --> F["Next session start: the project's wiring is refreshed and the refresh recorded"]
```

Older fronts may need a tool call to move the engine. Outstanding list pages continue on the engine that issued their cursors. The front waits until a tool result carries the move notice and the session is quiet before replacing itself. See [Hot update](1_INSTALL.md#hot-update) for how to reload tools in a host that keeps earlier definitions.

### 2.1 First contact

```mermaid
flowchart LR
    A["Session start: settings are not set"] --> B["Engine tells the planner what is not set and what it found in the project"]
    B --> C["Planner follows the onboarding skill: applies the base branch and the checks tmb suggests, and shows them"]
    C --> F["Tasks can start"]
```

### 2.2 Index and code-graph refresh

```mermaid
flowchart LR
    I["tmb init"] --> G{"Each repo's graph?"}
    G -- "current" --> K["Left alone, its commit named"]
    G -- "behind, or not there" --> P["One background process for all of them; init goes on"]
    P --> B["Read each repo at its base branch commit"]
    A["The dashboard's Index button, or a lookup that finds the graph behind"] --> B
    B --> C["Parse only the files that changed"]
    C --> D["File summaries, symbols and their edges"]
    D --> E["The lookup is answered from the fresh graph"]
    U["tmb index, run by the user, also with the dashboard's Update button, or by the planner"] --> B
    D --> W["tmb index: lists the areas and concepts that named commits made outdated, and the new code files with no concept, for the planner to settle"]
```

### 3.1 Task

```mermaid
flowchart LR
    A["User asks"] --> B["Planner records the issue with its checklist, then grounds it"]
    B --> R1{"Standard or deep review?"}
    R1 --> C["Planner writes the spec with the task's checklist; engine cuts the task's branch and worktree"]
    C --> D["A worker implements, ticks each item and closes; a docs task the planner writes itself"]
    D -- "an item not finished: the planner changes it" --> C
    D -- "every item ticked" --> E["Checks pass on the task's commit"]
    E --> R2{"The pick, after the close"}
    R2 --> F["Review of the feature branch: 3.9"]
    F --> P["Planner's product check: each item of the issue's checklist ticked with evidence once its task items are, or an unmet one to the user"]
    P --> R3{"The pick, at acceptance"}
    R3 --> G["Merge gate: the pull request opens on the covered commit"]
    G --> Q["Delivery report: outcomes, the review, recommendation"]
    Q --> H["User merges"]
    R1 & R2 & R3 -. "deep" .-> S["System review, below"]
    S -. "findings noted; scope changes to the user; back to the interrupted step" .-> R1 & R2 & R3
```

**Standard or deep review.** The planner picks one while planning and may change it at the later checks. It lives in the planner's instructions (tmb-software-planning), so it adds no gate the engine enforces and no flow of its own. A branch that changes only docs gets [the doc review alone](3_WORKFLOW.md#feature-branch-review), whatever was picked.

```mermaid
flowchart LR
    A["Planner's pick, on evidence: no scores"] --> B{"A long-lived branch, a workflow or core design change, or a material risk?"}
    B -- "no" --> K["Standard review: the diff and its direct callers"]
    B -- "yes" --> D["Deep review: the whole branch, and a system review"]
    D -- "bounded question" --> F["Focused system review in the planner's own context: a self-assessment"]
    D -- "workflow or core design, high impact, or the planner's own design" --> J["Independent system review in a fresh context"]
    D -- "an earlier one still applies" --> U["Reuse it"]
    F & J --> M["Findings noted on the issue; a scope change goes to the user"]
```

A later change reopens only the conclusions it touches: a governing requirement, a material dependency, a benchmark input, a failed assumption, a contradicting result, or a material change to what was reviewed. A new commit alone does not.

### 3.5 Pull request comment triage

```mermaid
flowchart LR
    A["Comments reach an open pull request of tmb's work"] --> B["Sync brings each into the record once"]
    B --> Y["Not written by the project's account: the planner tells the user and waits for their yes"]
    Y --> C["Planner groups the task-worthy ones"]
    C --> D["A fix task per group, on the pull request's branch"]
    D --> E["New tip reviewed, then pushed to the same pull request"]
```

### 3.9 Feature branch

```mermaid
flowchart LR
    A["Planner names a topic's feature branch"] --> B["Engine cuts it from the base branch"]
    B --> C["Planner starts a task off it"]
    C --> D["Worker implements, or the planner writes docs"]
    D --> E["Checks pass: task closes with no review and is fast-forward merged"]
    E --> F["Feature branch pushed as a backup, no pull request"]
    F --> C
    F --> S["Topic done: base branch merged in where the review asks for it"]
    S --> G["Reviewer reviews the whole branch"]
    G -- "pass, or the user's waiver" --> H["One pull request into the base branch"]
    H --> I["User merges"]
    G -. fail .-> K["Fix tasks on the feature branch"]
    K -.-> G
```

### 4.1 Published extension lifecycle

```mermaid
flowchart LR
    A["Capability gap"] --> B["Search registries"]
    B --> C["Vet the pick"]
    C --> D["User approves"]
    D --> E["Installed and recorded"]
```

### 4.2 Creating an agent or a skill

```mermaid
flowchart LR
    A["A role with no agent, a recurring pattern, or a second opinion asked for"] --> K{"An agent or a skill?"}
    K -- agent --> G["The planner creates it; recorded and written"]
    K -- skill --> C["The planner drafts the skill"]
    C --> D["The user approves on a terminal"]
    D --> E["Written into the project and recorded"]
```

### 5.1 Bug report

```mermaid
flowchart LR
    A["tmb itself breaks"] --> O{"Feedback on, or the user ran tmb feedback?"}
    O -- no --> N["No offer"]
    O -- yes --> B["Cleaned draft"]
    B --> C["User reads the full draft"]
    C --> Q{"What to do with this report?"}
    Q -- "send nothing" --> R["Nothing is sent"]
    Q -- "a new report, or add to a match" --> D{"GitHub CLI signed in?"}
    D -- yes --> E["Filed to tmb's repo, or added to the match as a comment, and recorded"]
    D -- no --> S["Bug form or the match opens; the user submits; recorded as opened"]
```

### 6.1 Paper review

```mermaid
flowchart LR
    A["The user asks for a paper to be checked"] --> B["Its Markdown source parsed, and its claims extracted into the argument graph"]
    B --> C["Claim, evidence, assumption and consistency analyses run side by side"]
    C --> P["Verdicts propagated through the graph"]
    P --> D["Report: a verdict per claim, a failure per rule, judgment items counted"]
    D --> E["The user settles the judgment items"]
    E --> F["Decisions written back into the claim registry"]
```

### 7.1 A change reaches the right session

```mermaid
flowchart LR
    A["A comment on GitHub mentions the account"] --> B["The syncer records it"]
    B --> C["bro2bro picks each session it concerns"]
    C --> D["Told at its next turn"]
    D --> E["One session acts"]
```

### 7.2 Notice

```mermaid
flowchart LR
    A["A planner session sends a notice"] --> B["Saved in the record"]
    B --> C["Every open session reads it once, at its next turn"]
    C --> D["The sender lifts it"]
    D --> E["Every session is told"]
```

### 7.3 Request

```mermaid
flowchart LR
    A["A planner session asks for work"] --> B["Saved in the record"]
    B --> C["Delivered to the named session, or to all"]
    C --> D["One session claims it"]
    D --> E["It answers in the same thread"]
```
