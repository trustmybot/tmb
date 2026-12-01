# First contact

Flow 2.1 in [FLOWS.md](FLOWS.md): how tmb learns a project's shape, its policy and [its checks](#the-repos-checks). Init comes first and asks nothing. The planner's onboarding follows at the first session.

```mermaid
flowchart TD
    A[Human runs init in the project] --> B{In a git work tree?}
    B -- yes --> P1[A project of one repo]
    B -- "no, repos below" --> P2[A workspace: its repos share one record]
    B -- "no, none below" --> P3[init runs git init: one repo]
    P1 --> C[Record created, host wired, push hook added, code graph indexed]
    P2 --> C
    P3 --> C
    C --> D[Settings left empty; init says how they get filled]
    D --> E[First session: the engine tells the planner what is empty and what it found]
    E --> F[Planner works out the base branch, the checks and the shared folders, applies them and shows them]
    F --> G{Review mode set?}
    G -- yes --> J
    G -- "no, someone can answer" --> H[Planner asks the Human: each mode with its cost, agile recommended]
    H --> I[Planner stores the Human's answer, and asks issue sync and each role's model the same way]
    I --> J[Planner names the project's areas]
    G -- "no, unattended run" --> X[Stays unset: no task starts until the Human sets it]
    J --> K[Session starts say nothing more about settings]
```

`tmb onboard` sets the same settings from a terminal and can run again at any time.

## Steps

Each step, who takes it and what it leaves in the record.

| Step | What happens | Who | Leaves |
|---|---|---|---|
| The project | No question. The record is the nearest one in the folder or above it. `tmb doctor` shows other records above or below. Init refuses a second project in a repo whose push hook already names another. | init | nothing |
| The remote | No question. tmb reads each repo's remote when it needs it. With none, nothing is pushed and no pull request opens ([3_GIT.md](3_GIT.md)). | engine | nothing |
| The base branch | Per repo: origin's default branch, else the current branch, else `main`. The review mode decides the branches ([3_WORKFLOW.md](3_WORKFLOW.md)). | init in a multi-repo workspace, else the planner; or `tmb onboard` | each repo's base branch |
| Bug reports | The feedback program ([1_INSTALL.md](1_INSTALL.md#bug-reports)): on with a notice on dev and rc; on stable the planner asks at each session start until the person answers, once per machine. | init's last lines, or the planner | the person's setting, per machine and channel |
| The review mode | Agile or truest, [the Human's choice](#the-review-mode-is-the-humans-choice). In a multi-repo workspace: the workspace's mode once, then once whether any repo takes its own. Planned (a local issue, not on GitHub yet): [one workflow card](#the-workflow-card) in its place. | the planner's question, or `tmb onboard` on a terminal | the review mode, and how it was chosen |
| The push gate | No switch. Init installs the hook. Where a repo's pre-push hook is another tool's, the Human is asked whether tmb adds its one line first in it. A repo marked exempt gets none ([3_GIT.md](3_GIT.md)). | init; `tmb onboard` on a terminal | git's pre-push hook per repo |
| The checks | Found in the project and stored as a setting, not as a file in the repo ([The repo's checks](#the-repos-checks)). | the planner, or `tmb onboard` | the checks, per repo in a multi-repo workspace |
| The shared folders | No detection. The planner names the folders the repo's install step fills, such as `node_modules`, then installs the dependencies in the main folder ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)). | the planner, or `tmb onboard` | the shared folders, per repo in a multi-repo workspace |
| The areas | Once the code graph is built, the planner names the parts of the project, one line each, and writes them. It asks nothing ([CODE_GRAPH.md](../architecture/CODE_GRAPH.md#when-the-areas-change)). | the planner | the areas |
| The design docs | Planned (trustmybot/tmb#302). Where the high-level design is, or in a project with none, where to keep it: a folder in the repo, a link outside it, or the record ([the three layers](../architecture/README.md#three-layers-of-knowledge)). | the planner's question, or `tmb onboard` | where the design is kept |
| Issue sync | [The Human's choice](#issue-sync-is-the-humans-choice): only the open issues, all of them, or none. Open while unset. | the planner's question, or `tmb onboard` on a terminal | the issue sync setting |
| The models | A model and an effort for the worker and for the reviewer. The host's adapter names the choices and recommends one for each role ([ADAPTERS.md](../architecture/ADAPTERS.md#each-role-runs-on-its-own-model)). "Same as this session" runs a role on the session's model and effort. Unset, a role runs on its header's default pair, and an unattended run leaves it unset. | the planner's question, or `tmb onboard` on a terminal | each role's model and effort |

## Init asks nothing

**Init never waits for input, on a terminal or not. It sets the host and leaves every other setting empty.**

- **Example 1.** The Human runs init in a repo. Init creates the record, wires the host, adds the push hook and indexes the code graph. Its last lines say how the empty settings get filled.
- **Example 2.** The folder is not a git work tree and holds repos. It becomes a multi-repo workspace: init records every top-level folder, repo or not, and finds repos up to two folders down. Here init also sets each repo's base branch and the checks found in it. Later steps never scan or guess ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **Example 3.** The folder is not a git work tree and holds no repo. Init runs `git init`, and the folder is a project of one repo.
- **Edge case.** No host is installed. Init stops and changes nothing.

## A repo with no commit

**Work needs a first commit to cut branches from. tmb makes it only in a repo it made itself that holds no file.** Planned (trustmybot/tmb#464): init's empty first commit, and init's own message about a repo with no commit.

| The folder at init | What tmb does |
|---|---|
| Not a git work tree, holds repos | A workspace. No `git init`. Each repo follows the last two rows |
| Empty, in no repo | `git init` and an empty first commit. Work can start |
| Holds files, in no repo | `git init` and no commit: the files are the Human's |
| A repo the Human made, with no commit yet | No commit |
| A repo with commits | Nothing more, with or without a remote |

A repo with no commit, one whose `HEAD` names none, takes no work until the Human commits:

- feature_start and task_start refuse in it, in agile and truest mode, before anything is recorded. The refusal names the repo, says it has no first commit to cut branches from, and that the Human makes one, for example `git commit --allow-empty -m "first commit"` or a commit of the files there: tmb commits nothing itself.
- The session start's line for it says it has no commit yet and that work starts after its first commit, in place of the code graph's.
- `tmb index` skips it with the reason "no commit yet" and indexes the other repos. The next index after its first commit builds its graph.

An exempt repo, and a folder that is no repo, keep their own refusals and lines.

- **Example.** A repo has files and no commit. Each session start and a refused task start say it needs its first commit. Its code graph is built once it has one.
- **Edge case.** One repo of a workspace has no commit. The other repos work, and that one says why it cannot.

## The planner onboards by itself

**When a planner's session starts and the base branch, the review mode or the checks is empty, the engine says so, with what it found. The planner applies what it recommends before other work and shows it.** The engine's section states facts only; the steps are the planner's onboarding skill.

- **Example 1.** The base branch and the checks are empty. The planner works both out, names the shared folders from the repo's toolchain, applies them and shows them. It asks nothing.
- **Example 2.** The review mode is empty too. The planner asks the Human and stores the answer. Then it names the project's areas and writes them.
- **Example 3.** The planner reminds the Human that `tmb onboard` can be run again, and that it can change a value when asked.
- **Example 4.** Every setting is stored. Later session starts say nothing more about settings.
- **Edge case.** The run is unattended. The planner applies its recommendations and names each value in its answer. It never sets the review mode.

## The review mode is the Human's choice

**The review mode decides how many tokens a project uses, so the Human chooses it: on a terminal, or by asking the planner ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). tmb recommends agile and never picks. No task starts until it is set.**

- **Example 1.** The Human answers the planner's question.
- **Example 2.** The Human answers `tmb onboard` on a terminal.
- **Example 3.** The Human passes `tmb onboard` its review-mode flag and types yes. These are the three ways, and the record keeps which one set the mode.
- **Edge case.** An unattended run leaves the mode unset. The first task is refused, and the refusal names `tmb onboard`.

What each mode does, where the mode is kept and the one case where a run with no terminal may set it are in [3_WORKFLOW.md](3_WORKFLOW.md).

## The workflow card

**Planned (a local issue, not on GitHub yet; the Human, 2026-11-30): onboarding asks one question about branches, as one card. The planner reads the repo, local and remote, and recommends one workflow from [the presets](3_WORKFLOW.md#workflows), with the facts it found. The Human takes it or picks another, and is asked nothing more about branches.**

```mermaid
flowchart TD
    A["Planner's onboarding"] --> H{"The repo has history?"}
    H -- "no: init just ran git init, no commit, branch or remote" --> N["Recommend from the project alone: GitHub Flow, or trunk-based for one person"]
    H -- yes --> S["Read git: branches, remotes, tags"]
    S --> G{"A GitHub remote, and the Human's gh signed in?"}
    G -- yes --> P["Read GitHub: merged pull requests, branch protection, contributors"]
    G -- no --> R
    P --> R["Planner picks the preset the facts fit best"]
    N --> C
    R --> C["One card: the recommendation and its facts first, the other presets as options"]
    C --> D["The Human's answer is stored as the workflow"]
```

| What the scan finds | Points to |
|---|---|
| A repo with no commit, branch or remote | No history to read. GitHub Flow, or trunk-based development for one person |
| `develop` or `dev` beside `main` | Two base branches: GitFlow, or another preset with two bases |
| `release/*` and `hotfix/*` branches | GitFlow |
| `release/x.y` branches and no `develop` | Release branches |
| Environment branches, such as `pre-production` or `production`, that `main` is merged into | GitLab Flow |
| An `upstream` remote, or a GitHub repo that is a fork | Forking |
| Merged pull requests whose base was another pull request's branch | Stacked pull requests |
| Small pull requests, merged into `main` within a day or two | Trunk-based development |
| One pull request per issue, each closing its issue | GitHub Flow |
| Long-lived branches, each holding many issues' work | One per topic |

- **Facts from tools, the call from the planner.** git and the Human's own `gh` give the facts. Which preset they fit best is the planner's judgement, and the card cites the facts, so the Human can check them.
- **The card.** "Recommended: GitFlow, because `develop` and `main` both exist and the last 20 merged pull requests went into `develop`." The other presets follow as options, each with its one-line meaning from [the presets](3_WORKFLOW.md#workflows).
- **Nothing more is asked.** The preset sets every axis. An axis is changed later, through settings, never on the card.

- **Example 1.** A repo has `develop`, `main` and `release/2.3`. The card recommends GitFlow and names those three branches.
- **Example 2.** A folder held no repo, so init ran `git init`. There is no history, so the card says so and recommends GitHub Flow.
- **Edge case 1.** The repo has no GitHub remote, or `gh` is not signed in. The planner reads local git only, and the card says which facts it could not read.
- **Edge case 2.** An unattended run. The workflow stays unset, as the review mode does today, and no task starts until the Human chooses.

## Issue sync is the Human's choice

**How much of the remote's issues comes into the record is the Human's choice, asked beside the review mode with what each answer costs. Unset, it reads as only the open ones.** A big repo with thousands of closed issues takes longer to bring in and makes a bigger record.

| Answer | What comes in | Cost |
|---|---|---|
| Open, the default | The issues open on the remote, and their later closes | Fast, and a small record |
| All | Open and closed issues | Longer, and a bigger record, on a repo with many closed issues |
| Off | Nothing from the remote | None; the record holds only local issues |

- **Example 1.** The Human answers the planner's question with all. The closed issues come in at the next poll.
- **Example 2.** The Human answers `tmb onboard` on a terminal, or passes it the issue-sync flag.
- **Edge case 1.** An unattended run leaves it unset, and the syncer brings in the open issues.
- **Edge case 2.** The Human changes all back to open. Nothing already in the record is removed.

How the syncer reads each answer is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#how-much-of-the-remote-comes-in).

## The repo's checks

**The checks are the commands that must pass before a task closes. tmb hardcodes no toolset: it finds a repo's checks at onboarding and stores them as a setting.**

```mermaid
flowchart TD
    A[Onboarding needs a repo's checks] --> B["Detect: read the manifests and lockfiles; run nothing"]
    B --> C{Who sets them?}
    C -- "the planner, at the first session" --> D[Planner reads what it needs, applies the checks it recommends, shows them]
    C -- "the Human, on a terminal" --> E["Onboard offers the stored or found commands; the Human keeps, replaces or clears them"]
    C -- "init, in a multi-repo workspace" --> F[Each repo gets the checks found in it]
    D --> S[Stored as a setting, per repo in a multi-repo workspace]
    E --> S
    F --> S
    S --> T["A task closes: the stored checks run, then the task's own"]
    S -. the Human or the planner changes them at any time .-> S
```

| Rule | Example |
|---|---|
| **Detect runs nothing.** It reads the files a stack leaves behind, in the repo's top folder only, and suggests commands. | A package manifest has lint, typecheck and test scripts. Detect suggests them, run with the tool the lockfile names. A Python, Rust or Go project gets its usual test command. The list is in the [reference](../reference/README.md#onboard). |
| **A suggestion, never the rule.** | The planner works out what it recommends from the suggestion and the project. The Human confirms or replaces it. |
| **The repo is the source of truth.** tmb suggests only commands the repo already defines. | Teammates, CI and editors enforce the same rules without tmb. |
| **A new detection never overwrites a stored list.** The checks change only when the Human or the planner changes them. | A repo's stack changed. It keeps its stored checks until someone changes them. |
| **One list per repo.** | A project of one repo has one list. In a multi-repo workspace each repo has its own, and the project-wide list is not read ([3_GIT.md](3_GIT.md#multi-repo-workspaces)). |
| **Rules against special-cased code are recommended, not run by tmb.** The planner reads the repo's lint config. Where it lacks rules for magic numbers and repeated literals, the planner recommends turning them on in that linter, and the Human decides. tmb adds no lint tool of its own ([3_TASKS.md](3_TASKS.md#guarding-against-special-cased-code)). | An ESLint repo without `no-magic-numbers` gets a recommendation to turn that rule on. The Human says yes, and a task adds it to the repo's ESLint config, so the existing lint check now runs it. A repo with no linter gets no recommendation. |
| **A task adds its own.** A task's spec can name more checks. | At close the stored checks run first, then the task's, each with a time limit, in the task's worktree. What a close refuses is in [3_TASKS.md](3_TASKS.md). |

## How a card is written

**The planner asks through the host's question tool, and only when the Human must choose. A person who has never used tmb must be able to answer from the card alone.**

- **Example 1.** The review mode gets a card: one option per mode with what it costs, agile marked as recommended. Planned (a local issue, not on GitHub yet): [the workflow card](#the-workflow-card) replaces it.
- **Example 2.** Issue sync and each role's model get a card, with the recommended option first. The base branch, the checks and the areas get none.
- **Example 3.** A repo's own mode is asked only in a multi-repo workspace, by `tmb onboard` on a terminal. It gets no card. A project of one repo takes the project's mode.
- **Edge case 1.** A card that asks for consent recommends nothing.

**tmb writes the card, not the planner.** Onboarding's questions are one set, asked the same everywhere; Planned (trustmybot/tmb#594): they become onboard's plan ([COMMAND_PLAN.md](../architecture/COMMAND_PLAN.md), [ADAPTERS.md](../architecture/ADAPTERS.md#questions-reach-the-human-the-hosts-way)):

| Where the Human is | What they see |
|---|---|
| In a session | The planner's cards, with the recommended option first |
| On a bare terminal, running `tmb onboard` | The same questions one at a time, as numbered choices, among the settings a session gets no card for: the base branch, the checks and the shared folders |
| Typing `tmb onboard` inside a session | One line saying the planner asks, then the cards |

- **Example.** The Human runs `tmb onboard` inside a session. It asks nothing on the command line. The planner shows the review mode card.
- **Edge case 2.** The questions also list the values tmb recommends for the settings that get no card. The planner applies and shows them ([The planner onboards by itself](#the-planner-onboards-by-itself)).

Planned (trustmybot/tmb#441):

- **The feature comes first.** The question opens by saying what tmb does here, in one or two sentences, and then asks.
- **tmb's own names.** A card uses the name tmb uses everywhere, such as docs task or review mode, and says what it means.
- **Each option says its benefit and its risk or cost**, in one short line.
- **The card shows the actual values.** Commands and branch names appear on the card, shortened with a count when the list is long.
- **Plain, short sentences.** Setting names and file formats stay off the card.
- **The planner recommends a mode per repo** from what each repo shows, with the reason beside it.

## Settings live in the config file

**Onboarding writes its settings to tmb's config file, `.tmb/config.toml`, in tmb's own folder. Nothing lands in the repo's working tree beyond the ignore lines.** The file is in [CONFIG.md](../architecture/CONFIG.md).

- **Example.** The checks are a setting, not a file in the repo, so there is no file for the Human to commit.

## Re-runs keep what stands

**`tmb onboard` and init can both run again. Neither changes a setting the Human did not change.**

- **Example 1.** `tmb onboard` offers each stored value first and changes a setting only when the Human gives a new one.
- **Example 2.** Init run again keeps every stored setting and, in a multi-repo workspace, each repo's policy. It adds repos that appeared and drops those that are gone, one line each.
- **Example 3.** The same answers change no file and record nothing.
- **Edge case 1.** Without a terminal `tmb onboard` never waits. Each question takes its default, and the review mode stays as it is.
- **Edge case 2.** `tmb onboard` before init says so and changes nothing.
