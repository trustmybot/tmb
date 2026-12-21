# The list of tmb's flows

Every flow of tmb, in the order it runs. A flow is a sequence with its own start, its own actors and its own end. Each flow has one line in the table, a state, a link to the page that holds its steps, and one chart of its ideal case.

```mermaid
flowchart LR
    G1["1. Install"] --> G2["2. Cold start"]
    G2 --> G3["3. Agent task handling"]
    G3 --> C["Gates: task close, review, merge"]
    C --> M["Human merges"]
    G4["4. Extending the team"] -.-> G3
    G5["5. Reporting tmb bugs"]
    G6["6. Reviewing a paper"]
```

The three gates are in [ENGINE.md](../architecture/ENGINE.md), and who owns each check is in [3_TASKS.md](3_TASKS.md).

## 1. A flow exists when it has a line here

**This page decides which flows tmb has. A pull request that changes a flow also changes that flow's line here and its steps page.**

- **Example 1.** A pull request changes what a task close requires. It also edits the line of flow 3.1 in the table below, and the steps in [3_TASKS.md](3_TASKS.md).
- **Example 2.** A pull request adds a flow. It adds the flow's line and its chart here, and its steps to a steps page.
- **Example 3.** A gate, a mode, a command or a workspace shape is not a flow, so it has no line here. The push gate and multi-repo workspaces are sections of [3_GIT.md](3_GIT.md), a task's failures of [3_TASKS.md](3_TASKS.md#retry-and-escalation), a project with no remote of [3_WORKFLOW.md](3_WORKFLOW.md#a-project-with-no-remote), cleanup of [1_INSTALL.md](1_INSTALL.md#debugging), parallel sessions of [ROLES.md](../architecture/ROLES.md#parallel-sessions) and the unattended run of [ENGINE.md](../architecture/ENGINE.md#unattended-mode).
- **Edge case.** A flow's line here and its steps page disagree. The question goes to the Human, and both are changed to agree ([docs/README.md](../README.md#when-two-things-disagree)).

## 2. The ideal case is here, every other case is in the steps page

**This page shows each flow once, as a chart of the case where nothing goes wrong. The failures, the other cases and how to debug them are in the page the flow's line links.**

- **Example 1.** The chart of flow 1.2 shows an update that is found, verified and installed. What happens otherwise is in [1_INSTALL.md](1_INSTALL.md#upgrade).
- **Example 2.** No other page repeats a chart from this page. A steps page starts where the ideal case ends.
- **Edge case.** Group 5 has no page of its own. The steps of flow 5.1 are in [1_INSTALL.md](1_INSTALL.md#bug-reports), and its line links there.

## 3. A flow keeps its number

**Flows are grouped by when they run and numbered inside their group. Other pages cite a flow by its number, so the number does not change.**

- **Example 1.** "Flow 1.1" is Install and session start: group 1, first flow.
- **Example 2.** [3_WORKFLOW.md](3_WORKFLOW.md) writes "flows 3.9 and 3.10" to point at the two built paths, a feature branch and one branch per task.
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
| 1.1 | [Install and session start](#11-install-and-session-start) | The Human installs tmb in one step and runs `tmb init` once per project. Every session start then briefs the planner from the record. | Built | [1_INSTALL.md](1_INSTALL.md) |
| 1.2 | [Updates and channels](#12-updates-and-channels) | An install follows one channel and updates itself. A running session keeps its build while one of its own tasks is in progress, or while other sessions' tasks are in progress and the new build would reshape the record. | Built | [1_INSTALL.md](1_INSTALL.md#upgrade) |
| 2.1 | [First contact](#21-first-contact) | At the first session with the settings not set, the planner applies the base branch and the checks tmb suggests from the repo's files, and the branching strategy it recommends from a scan of the repo, and tells the Human which and why ([The planner recommends the branching strategy](2_ONBOARD.md#the-planner-recommends-the-branching-strategy)). | Built | [2_ONBOARD.md](2_ONBOARD.md) |
| 2.2 | [Index and code-graph refresh](#22-index-and-code-graph-refresh) | `tmb init` or `tmb index` builds a code graph per repo from its base branch. A lookup that finds the graph behind brings it forward first. | Built | [@trustmybot/code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) |
| 3.1 | [Task](#31-task) | The planner writes the spec, a worker implements, the engine runs the checks at close, the reviewer reviews, and the Human merges. A docs task is the same, written by the planner. | Built | [3_TASKS.md](3_TASKS.md) |
| 3.5 | [Pull request comment triage](#35-pull-request-comment-triage) | A sync with the remote brings review comments into the record, and the planner sorts them into tasks on the pull request's branch. | Built | [3_TASKS.md](3_TASKS.md) |
| 3.9 | [Feature branch](#39-feature-branch) | Tasks close on their checks and are fast-forward merged into one feature branch per topic. The branch is reviewed once and merges as one pull request when the topic is done. | Built | [3_WORKFLOW.md](3_WORKFLOW.md) |
| 3.10 | [One branch per task](#310-one-branch-per-task) | Each task is cut from the base branch, is reviewed after its checks pass, and gets its own pull request. | Built | [3_WORKFLOW.md](3_WORKFLOW.md) |
| 4.1 | [Published extension lifecycle](#41-published-extension-lifecycle) | The planner finds and vets a published skill, tool server or host plugin for a capability gap, and the Human approves each install. | Built for a published skill from git; the rest Planned (trustmybot/tmb#112) | [4_EXTENDING.md](4_EXTENDING.md) |
| 4.2 | [Creating an agent or a skill](#42-creating-an-agent-or-a-skill) | The planner creates an agent on its own call, or drafts a project skill for the Human to approve. A consultant is such an agent: it advises, and the Human decides. | Built | [4_EXTENDING.md](4_EXTENDING.md) |
| 5.1 | [Bug report](#51-bug-report) | When tmb itself breaks, or on `tmb feedback`, the Human reads a cleaned draft. Nothing is sent without the Human's yes. | Built | [1_INSTALL.md](1_INSTALL.md#bug-reports) |
| 6.1 | [Paper review](#61-paper-review) | The Human asks for a research paper to be checked. Code checks its structure, the rules it must follow and each claim against its data, and reports a verdict per claim; the Human settles what stays judgment. | Built | [PAPER_REVIEW.md](../architecture/PAPER_REVIEW.md) |

## Ideal cases

One chart per flow, under the flow's number and name.

### 1.1 Install and session start

```mermaid
flowchart LR
    A["Human installs tmb in one step"] --> B["tmb init in the project"]
    B --> C["Record created; adapter writes the host's tools, roles and events"]
    C --> D["git's pre-push hook added; code graph indexed"]
    D --> E["Human opens the host in the project"]
    E --> F["Session start: the engine briefs the planner from the record"]
    F --> G["First session: 2.1 First contact"]
```

### 1.2 Updates and channels

```mermaid
flowchart LR
    A["Session start, at most once an hour, or tmb update"] --> B["Look for a newer build on this channel"]
    B --> C["Download in the background, verify, keep"]
    C --> D["Install at the session's end, or on tmb update"]
    D --> E["A running session moves at its next tool call, once none of its own tasks has a live run; with other sessions' live runs, only to a build that keeps the record's schema"]
    E --> F["Next session start with no live run in the project: the project's wiring is refreshed and the refresh recorded"]
```

### 2.1 First contact

```mermaid
flowchart LR
    A["Session start: settings are not set"] --> B["Engine tells the planner what is not set and what it found in the project"]
    B --> C["Planner follows the onboarding skill: applies the base branch and the checks tmb suggests, and shows them"]
    C --> D["Planner applies the branching strategy tmb's scan recommends and tells the Human which and why"]
    D --> E["Branching strategy stored, with the way it was set"]
    E --> F["Tasks can start"]
```

### 2.2 Index and code-graph refresh

```mermaid
flowchart LR
    A["tmb init, tmb index, or a lookup that finds the graph behind"] --> B["Read each repo at its base branch commit"]
    B --> C["Parse only the files that changed"]
    C --> D["File summaries, symbols and their edges"]
    D --> E["The lookup is answered from the fresh graph"]
```

### 3.1 Task

```mermaid
flowchart LR
    A["Human asks"] --> B["Planner records the issue, then grounds it"]
    B --> R1{"Risk check: planning"}
    R1 --> C["Planner writes the spec; engine cuts the task's branch and worktree"]
    C --> D["A worker implements and closes; a docs task the planner writes itself"]
    D --> E["Checks pass on the task's commit"]
    E --> R2{"Risk check: the close"}
    R2 --> F["Review, per the branching strategy: 3.9 or 3.10"]
    F --> P["Planner's product check: current evidence per outcome, or an unmet outcome to the Human"]
    P --> R3{"Risk check: acceptance"}
    R3 --> G["Merge gate: the pull request opens on the covered commit"]
    G --> Q["Delivery report: outcomes, system-review status, recommendation"]
    Q --> H["Human merges"]
    R1 & R2 & R3 -. "risk calls for it" .-> S["System review, below"]
    S -. "findings noted; scope changes to the Human; back to the interrupted step" .-> R1 & R2 & R3
```

**System review by risk.** Each risk check above ends in one of these. It lives in the planner's instructions (tmb-planning), so it adds no gate the engine enforces and no flow of its own.

```mermaid
flowchart LR
    A["Planner's risk check, on evidence: no scores"] --> B{"Material risk?"}
    B -- "no, or an earlier review still applies" --> K["Skip or reuse; one line in the delivery report"]
    B -- "bounded question" --> F["Focused review in the planner's own context: a self-assessment"]
    B -- "high impact or confirmation-bias risk" --> I{"Independent review authorized by the Human or a setting?"}
    I -- "yes" --> J["Independent review in a fresh context"]
    I -- "no" --> N["Recommend it: why, the uncertainty, scope and cost, and whether delivery depends on it"]
    B -- "the Human asks for an audit" --> L["Full review: surfaces and cost agreed first"]
    F & J & L --> M["Findings noted on the issue; a scope change goes to the Human"]
    M --> R["Back to the interrupted step"]
    K & N --> R
```

A later change reopens only the conclusions it touches: a governing requirement, a material dependency, a benchmark input, a failed assumption, a contradicting result, or a material change to what was reviewed. A new commit alone does not.

### 3.5 Pull request comment triage

```mermaid
flowchart LR
    A["Comments reach a pull request tmb opened"] --> B["Sync brings each into the record once"]
    B --> C["Planner groups the task-worthy ones"]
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
    F --> S["Topic done: base branch merged in"]
    S --> G["Reviewer reviews the whole branch"]
    G -- "pass, or Human waiver" --> H["One pull request into the base branch"]
    H --> I["Human merges"]
    G -. fail .-> K["Fix tasks on the feature branch"]
    K -.-> G
```

### 3.10 One branch per task

```mermaid
flowchart LR
    A["Engine cuts the task branch from the base branch"] --> B["Worker implements, or the planner writes docs"]
    B --> C["Checks pass; the task waits in review"]
    C --> D["Reviewer reviews the task's commit"]
    D -- "pass, or Human waiver" --> E["Engine rebases if the base moved, pushes and opens the pull request"]
    E --> F["Human merges; the task is done"]
    D -. fail .-> G["Task reopens; the worker reworks it"]
    G -.-> C
```

### 4.1 Published extension lifecycle

```mermaid
flowchart LR
    A["Capability gap"] --> B["Search registries"]
    B --> C["Vet the pick"]
    C --> D["Human approves"]
    D --> E["Installed and recorded"]
```

### 4.2 Creating an agent or a skill

```mermaid
flowchart LR
    A["A role with no agent, a recurring pattern, or a second opinion asked for"] --> K{"An agent or a skill?"}
    K -- agent --> G["The planner creates it; recorded and written"]
    K -- skill --> C["The planner drafts the skill"]
    C --> D["The Human approves on a terminal"]
    D --> E["Written into the project and recorded"]
```

### 5.1 Bug report

```mermaid
flowchart LR
    A["tmb itself breaks"] --> O{"Feedback on, or the Human ran tmb feedback?"}
    O -- no --> N["No offer"]
    O -- yes --> B["Cleaned draft"]
    B --> C["Human reads the full draft"]
    C -- no --> R["Dropped"]
    C -- yes --> D{"GitHub CLI signed in?"}
    D -- yes --> E["Filed to tmb's repo and recorded"]
    D -- no --> S["Bug form opens filled in; the Human submits; recorded as opened"]
```

### 6.1 Paper review

```mermaid
flowchart LR
    A["The Human asks for a paper to be checked"] --> B["Its Markdown source parsed, and its claims extracted into the argument graph"]
    B --> C["Claim, evidence, assumption and consistency analyses run side by side"]
    C --> P["Verdicts propagated through the graph"]
    P --> D["Report: a verdict per claim, a failure per rule, judgment items counted"]
    D --> E["The Human settles the judgment items"]
    E --> F["Decisions written back into the claim registry"]
```
