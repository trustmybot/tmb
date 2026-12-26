# Architecture

tmb's design of record: how tmb is shaped and why. Read it before you change a part of tmb, or to check that a change still fits the design.

A rule that is decided but not built carries **Planned**. A rule the Human has not settled carries **Open, for the Human**.

```mermaid
flowchart TD
    H["Human"] --> Host["Host: an agent program such as Claude Code"]
    H --> D["Dashboard"]
    H --> C["Command line"]
    Host --> A["Host adapter"]
    A --> E
    D --> E
    C --> E
    subgraph E["Engine"]
        W["Harness"]
        T["Record"]
        G["Code graph"]
    end
    E --> Git["git, checks, pull requests"]
```

## The shape

tmb harnesses the agents a host runs. It is one compiled program per platform, not a plugin of any agent program.

| Part | What it does |
|---|---|
| **Host** | Runs the agents under the Human's own login. Its main agent is the planner. Every other agent is a subagent the host starts: tmb's worker, reviewer and curator, and any agent the project adds. |
| **Host adapter** | The only part that knows a host ([ADAPTERS.md](ADAPTERS.md)). |
| **Engine** | Holds the three parts below. |
| Harness | The workflow and the gate that enforces it. It briefs the agents and gates the outcome. |
| Record | Records what the agents do. |
| Code graph | Maps the code. It comes from the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package, whose [design](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) says how. tmb cannot run without it and downloads it ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)). |

## Three layers of knowledge

tmb keeps each fact in exactly one of three layers: the lowest layer that can hold it.

| Layer | Kept in | Holds |
|---|---|---|
| High-level design | These docs | Components, boundaries, flows, invariants and the reasons behind them. They name no functions, files, tables or tool parameters, so a refactor does not make them stale. |
| Mid-level relationships | The code graph | What lives where and what depends on what, derived from the code so it cannot drift from it. |
| Low-level logic | The code | How a step is done, in self-explaining names and tests. |

- **Example.** A rule that a check can enforce goes in code. A relationship that the code graph can derive goes in the code graph. Only the design and its reasons stay in these docs.
- **Edge case 1.** A page here starts naming symbols. The detail has drifted into the wrong layer: move it down, do not copy it.
- **Exception 1.** A table that names code, kept by hand and checked against the code in both directions by a freshness test: the schema tables in [TRAJECTORY.md](TRAJECTORY.md#details-schema), the columns in [GITHUB_FIELDS.md](GITHUB_FIELDS.md), and the key headings in [CONFIG.md](CONFIG.md#keys). The test fails naming each row or heading that drifted.
- **Exception 2.** The install and debugging sections of a detail page may name what a user types or sees: commands, settings, environment variables, messages and file locations. They never name internal functions or tables.
- **Where the rule comes from.** Our experience of design and code drifting apart, not research evidence that it prevents that drift.

The high-level design matters most, and it drifts most: the code graph and the code are derived from or checked against something, and nothing derives the design. It can drift three ways, each caught by a different check:

| Drift | Caught by |
|---|---|
| From what the Human means | The Human alone. The planner records each decision on its issue, and a conflict between these docs and a request goes to the Human before either changes. |
| From the code | The layering above: these docs name no code. A code graph concept may name the design page it carries out, and the graph flags one whose named page or heading is gone; a concept that names none is not checked. Freshness tests check the tables of Exception 1. |
| From itself, one rule contradicting another | **Open, for the Human.** A model checker such as Quint, Alloy or TLA+, over a model of the lifecycles and permissions, is being explored. |

**In a user's project** tmb offers the same three layers. The code graph and the code are always there. Where the top layer is kept, onboarding asks: Planned (trustmybot/tmb#302), in [2_ONBOARD.md](../flows/2_ONBOARD.md#steps).

- **Edge case 2.** A project wants no docs in its code. It keeps the design in the record, and the planner reads and writes it there.

## Two kinds of page

| Kind | Pages | For |
|---|---|---|
| **High-level design** | This page, [PRINCIPLES.md](PRINCIPLES.md), [ROLES.md](ROLES.md), [PERMISSIONS.md](PERMISSIONS.md) | What tmb is and who does what. Short and chart-first. The Human reviews these. |
| **Low-level design** | Every other page | The detail under a high-level page: every other case, failures, and how to debug them. For building and debugging tmb. |

- **Two folders.** `docs/architecture/` holds the design in space: the parts, what each owns and how they connect. [`docs/flows/`](../flows/README.md) holds the design in time: the steps tmb takes.
- **The docs are the ground truth.** A disagreement goes to the Human ([docs/README.md](../README.md#when-two-things-disagree)).
- **No schedule here.** Versions, milestones and the state of the work live on the GitHub board and in the record.

## Reading guide

New to tmb? Read in this order:

1. [PRINCIPLES.md](PRINCIPLES.md) — why tmb is built the way it is.
2. [ROLES.md](ROLES.md) — what each role is for, and how several sessions work in parallel.
3. [PERMISSIONS.md](PERMISSIONS.md) — who may take each action, and why.
4. [ADAPTERS.md](ADAPTERS.md) — how tmb works with a host without being built for it.
5. [ENGINE.md](ENGINE.md) — how the engine is reached, where it judges, and what tmb writes and where.
6. [MEMORY.md](MEMORY.md) — what an agent loads, keeps and writes back, and what each costs.
7. [TRAJECTORY.md](TRAJECTORY.md) — what is recorded, and how work is resumed from it. The rules come first, the schema after.
8. [GITHUB_FIELDS.md](GITHUB_FIELDS.md) — each field GitHub gives, and where the record keeps it or why not.
9. [ISSUES.md](ISSUES.md) — an issue's fields and labels.
10. [CONFIG.md](CONFIG.md) — every setting, where it lives and who may set it.
11. [COMMAND_PLAN.md](COMMAND_PLAN.md) — how a command says what it would do and asks, before it runs.
12. [PAPER_REVIEW.md](PAPER_REVIEW.md) — how a research paper's claims are checked by code, as an argument graph. Planned.
13. [COMMUNICATION.md](COMMUNICATION.md) — who hears of a change, and how planner sessions talk to each other. In part Planned (trustmybot/tmb#1146).

| Question | Read |
|---|---|
| What happens when the Human asks for Y? | [The flows folder](../flows/README.md), with its own reading guide |
| What do I type? | [The reference](../reference/README.md) |
| Where does function X live? | Not here: ask the code graph |

## Decisions

Each page holds the decisions about its own part. This table holds the ones no other page does. Decisions about the steps are in [the flows folder](../flows/README.md#decisions).

| Topic | Decision |
|---|---|
| Language | TypeScript, shipped as one compiled file per platform. Nothing else, Node included, has to be installed first. |
| Network | The engine works with no internet access. A role can run on a model served on the user's own machine, on Claude Code or Codex ([ADAPTERS.md](ADAPTERS.md#a-role-on-a-local-model)); the planner's session stays on its own model. |
| Remote | GitHub only. |
| License | Functional Source License 1.1 with Apache 2.0 as the future license. Free for any use, including inside a company, except a competing commercial product or service. |

## Glossary

The words for tmb's parts. tmb prefers the name a developer already knows. The product name is lowercase: tmb. The first column names the page a word comes from. The words for the steps are in [the flows glossary](../flows/README.md#glossary).

| From | Word | Meaning |
|---|---|---|
| This page | Harness | The workflow and the gate that enforces it, inside the engine. It briefs the agents and gates the outcome. It is not the program that runs the model; that is the host. |
| This page | Engine | tmb without its adapters: the harness, the record and the code graph. |
| [ENGINE](ENGINE.md) | Gate | A point where the engine judges an outcome, such as an agent's start, a task's close, the review or a push, and stops a step the workflow does not allow. |
| [Contributing](../contributing/README.md) | Entry point | A folder's one `index.ts`. Code outside the folder imports only it. |
| [ROLES](ROLES.md) | The Human | The developer tmb works for, the user on most pages: [the vocabulary](../models/vocabulary.md) names the pages that say the Human. |
| [ROLES](ROLES.md) | Planner | The role that plans, writes the spec and talks to the Human: the host's main agent. It is addressed as bro in conversation. |
| [ROLES](ROLES.md) | Worker | The role that carries out one task, of any kind. |
| [ROLES](ROLES.md) | Reviewer | The role that judges a diff and records a verdict. It edits nothing. |
| [ROLES](ROLES.md#parallel-sessions) | Parallel session | One of several sessions working in a project at once, with the work it took. tmb records each one as a [`sessions`](TRAJECTORY.md#sessions) row, and schedules none. |
| [ROLES](ROLES.md) | Consultant | A created agent that advises: it writes analyses as notes on the issue and cannot write workflow state. |
| [PERMISSIONS](PERMISSIONS.md) | Permission | A named step a role may take, such as closing a task. Each role holds a set of them. |
| [ADAPTERS](ADAPTERS.md) | Host | An agent program, such as Claude Code, that runs the agents. |
| [ADAPTERS](ADAPTERS.md) | Host adapter | The one part of tmb that knows a host: its file formats, its events and its limits. |
| [TRAJECTORY](TRAJECTORY.md) | Record | The record of the work: what was asked, decided, done and judged, kept as events in one file per workspace. |
| [TRAJECTORY](TRAJECTORY.md) | Run | One start of a worker, the reviewer, the curator or a created agent, from the gate's allow to its end, finished or stopped. |
| [COMMUNICATION](COMMUNICATION.md#when-the-syncer-runs) | Syncer | The part that reads the remote's issues, comments, milestones and pull requests into the record. |
| [COMMUNICATION](COMMUNICATION.md) | bro2bro | The part that decides which planner sessions hear of something and delivers it, messages between them included. In part Planned (trustmybot/tmb#1146). |
| [ADAPTERS](ADAPTERS.md) | Brief | What the engine gives an agent to start from: a task's spec and worktree, or a feature branch's tasks and their commits. |
| [code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) | Code graph | The index of a project's files, its symbols and the edges between them. |
| [code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) | Overlay | A snapshot of the code graph laid on top of the base branch's, for an open task's commit or a feature branch's tip. |
| [4_EXTENDING](../flows/4_EXTENDING.md) | Extension | What a project adds to its team: a project skill, a created agent or a published extension (a published skill, tool server or host plugin). |
| [code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) | Area | One component of a project, such as login or billing, mapped to its files: the design in space. A named group of files, written by the planner or a role granted `code_graph.write`. "tests" is built in. |
| [code-graph](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) | Concept | One flow or rule of the design, mapped to the code that carries it out: the design in time. An ordered list of anchors to functions or files, written by the planner or a role granted `code_graph.write`. It may cross areas. |
| [ISSUES](ISSUES.md) | Issue | One goal of the Human's, with the comments and decisions that shaped it. |
| [ISSUES](ISSUES.md) | Milestone | A group of issues the Human wants to ship together. It can hold several topics. |
