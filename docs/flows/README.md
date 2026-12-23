# tmb flows

tmb's design in time: what happens, step by step, from an install to a merged change. [The architecture folder](../architecture/README.md) is the design in space: the parts, what each owns and how they connect.

```mermaid
flowchart LR
    I["Idea, from the Human"] --> F["flows/<br/>time: the steps tmb takes"]
    I --> A["architecture/<br/>space: the parts and what each owns"]
    F -- "a step names the part that owns it" --> A
    A -- "a part names the flows it serves" --> F
    F --> S["Task spec names the page it implements"]
    A --> S
    S --> C["Code"]
    C -- "derived, never hand-written" --> G["Code graph: what enforces a step"]
```

## Pages

**Start at [FLOWS.md](FLOWS.md): it lists every flow in one line, with its state and a link.** Each other page holds the steps of one flow group, and its name starts with the group's number.

| Group | Page | Details |
|---|---|---|
| 1. Install | [1_INSTALL.md](1_INSTALL.md) | Install, channels, updates, session start, removal, the health check, bug reports |
| 2. Cold start | [2_ONBOARD.md](2_ONBOARD.md) | First contact: what it asks, what it records, and a repo's checks |
| 3. Agent task handling | [3_TASKS.md](3_TASKS.md) | A task from ask to merge, who owns each check, the gates, retries, a stuck task |
| 3. Agent task handling | [3_WORKFLOW.md](3_WORKFLOW.md) | Branching strategies: a feature branch per topic, or a branch per task |
| 3. Agent task handling | [3_GIT.md](3_GIT.md) | Where the work sits in git at each step, and in which repo |
| 4. Extending the team | [4_EXTENDING.md](4_EXTENDING.md) | Agents, skills and published extensions a project adds |

- **Edge case.** A page with no number is not a flow page. Two things that are not flows ([FLOWS.md](FLOWS.md) decides which are) have their steps in an architecture page, because a part owns them more than a sequence does: parallel sessions in [ROLES.md](../architecture/ROLES.md#parallel-sessions) and the unattended run in [ENGINE.md](../architecture/ENGINE.md#unattended-mode).

## How the two folders cite each other

**A fact lives in one folder, and the other folder links to it. A flow page says when; an architecture page says who and what.**

- **Example 1.** A gate's rules are in its architecture page. The flow page shows where the gate sits in the sequence, and links to those rules.
- **Example 2.** An architecture page links to the flows a part serves, by flow number.
- **Example 3.** A flow page names no function, file or table of the code: the code graph says what enforces a step. A flow page may name what the Human types, a `tmb ...` terminal command.
- **Edge case.** Two pages disagree. The question goes to the Human, and both pages are changed to agree ([docs/README.md](../README.md#when-two-things-disagree)).

## Decisions

The decisions about the steps. The first column names the page that holds the detail. Decisions about tmb's parts are in [the architecture folder](../architecture/README.md#decisions).

| From | Topic | Decision |
|---|---|---|
| [1_INSTALL](1_INSTALL.md) | Platforms | macOS, Windows and Linux. |
| [1_INSTALL](1_INSTALL.md) | Install and updates | One-step install. Three channels: dev, rc and stable. Updates are pushed to each channel. |
| [3_WORKFLOW](3_WORKFLOW.md) | Branching strategies | Presets on six axes, one per repo. The planner applies the one it recommends from the repo; the Human may change it. |
| [3_TASKS](3_TASKS.md) | Sync with the remote | The remote's issues, comments, milestones and pull requests are read into the record, and the Human's change to a mirrored issue goes to the remote first. Pull request comments are named at session start and sorted into tasks. |
| [4_EXTENDING](4_EXTENDING.md) | Created agents | An agent a project creates is recorded and harnessed like the worker and the reviewer. |

## Glossary

The words for the steps. The first column names the page a word comes from. The words for tmb's parts are in [the architecture glossary](../architecture/README.md#glossary).

| From | Word | Meaning |
|---|---|---|
| [2_ONBOARD](2_ONBOARD.md) | Init (`tmb init`) | Preparing a project folder for tmb. It asks nothing. |
| [2_ONBOARD](2_ONBOARD.md) | Onboard | Setting tmb's settings for a project. The planner onboards it at the first session with the settings not set, following its onboarding skill and tmb's settings tools; the Human can also edit `.tmb/config.toml`. |
| [code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) | Index (`tmb index`) | Building the code graph. |
| [3_TASKS](3_TASKS.md) | Task | One change that one agent can finish in one run, with its spec. |
| [3_TASKS](3_TASKS.md) | Docs task | A task that changes only docs or prompts. The planner writes it. |
| [3_TASKS](3_TASKS.md) | Start a task | The engine cuts the task's branch and worktree, so a worker can be started on it. |
| [3_WORKFLOW](3_WORKFLOW.md) | Feature branch strategy | The preset `feature-branch`: one review per feature branch. |
| [3_WORKFLOW](3_WORKFLOW.md) | One branch per task | GitHub Flow and trunk-based: a review of every task before its pull request. |
| [3_WORKFLOW](3_WORKFLOW.md) | In review | A task on its own branch whose checks passed and whose review has not passed yet. |
| [3_GIT](3_GIT.md) | Workspace | The folder where the Human ran `tmb init`: the root of a project, holding its record. It may be a git repo itself, or hold several repos that share the record (a multi-repo workspace). |
| [3_GIT](3_GIT.md) | Base branch | The branch a pull request merges into. |
| [3_GIT](3_GIT.md) | Feature branch | A long-lived branch that collects one topic's tasks. |
| [3_GIT](3_GIT.md) | Fast-forward merge | Putting a closed task's commit on its feature branch: the branch moves to the commit, rebased onto the tip first if another task landed. |
| [3_TASKS](3_TASKS.md) | Abandon | Ending a task or a feature branch without its work, with a reason. Its worktree and branch stay if they hold work. |
| [3_WORKFLOW](3_WORKFLOW.md#feature-branch-review) | Review group | One task's commits on a feature branch, listed in the branch's brief in the order they landed. The reviewer reads each group against its task's spec. |
| [4_EXTENDING](4_EXTENDING.md) | Skill | Guidance for a role: tmb's own, the project's or a published one. It loads on its description, unless a role preloads it. |
| [4_EXTENDING](4_EXTENDING.md) | Published extension | A published skill, tool server or host plugin that the planner finds, vets and installs after the Human's yes. A published skill from git ships; the registry, tool servers and host plugins are Planned (trustmybot/tmb#112). |
