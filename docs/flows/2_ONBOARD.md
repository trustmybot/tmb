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
    G -- "no, someone can answer" --> H[Planner scans the repo and shows the workflow card, its recommendation first]
    H --> I[Planner stores the Human's answer, and asks issue sync and each role's model the same way]
    I --> J[Planner names the project's areas]
    G -- "no, unattended run" --> X[Stays unset: no task starts until the Human sets it]
    J --> K[Session starts say nothing more about settings]
```

**Onboarding is the planner's: its onboarding skill and tmb's settings tools, in one session.** tmb has no onboarding command. Outside a session the Human sets a value by editing `.tmb/config.toml`, which tmb checks each time it reads it ([Settings live in the config file](#settings-live-in-the-config-file)).

## Steps

Each step, who takes it and what it leaves in the record.

| Step | What happens | Who | Leaves |
|---|---|---|---|
| The project | No question. The record is the nearest one in the folder or above it. `tmb doctor` shows other records above or below. Init refuses a second project in a repo whose push hook already names another. | init | nothing |
| The remote | No question. tmb reads each repo's remote when it needs it. With none, nothing is pushed and no pull request opens ([3_GIT.md](3_GIT.md)). | engine | nothing |
| The base branch | Per repo: origin's default branch, else the current branch, else `main`. The review mode decides the branches ([3_WORKFLOW.md](3_WORKFLOW.md)). | init in a multi-repo workspace, else the planner | each repo's base branch |
| Bug reports | The feedback program ([1_INSTALL.md](1_INSTALL.md#bug-reports)): on with a notice on dev and rc; on stable the planner asks at each session start until the person answers, once per machine. | init's last lines, or the planner | the person's setting, per machine and channel |
| The review mode | [The workflow card](#the-workflow-card), the Human's choice. In a multi-repo workspace: the workspace's card once, then the repos card, which names the repos that take their own. | the planner's card | the review mode, and how it was chosen |
| The push gate | No switch. Init installs the hook. Where a repo's pre-push hook is another tool's, init leaves it alone unless it runs with `--add-push-gate`, which adds tmb's one line first in it. A repo marked exempt gets none ([3_GIT.md](3_GIT.md)). | init | git's pre-push hook per repo |
| The checks | Found in the project and stored as a setting, not as a file in the repo ([The repo's checks](#the-repos-checks)). | the planner | the checks, per repo in a multi-repo workspace |
| The shared folders | No detection. The planner names the folders the repo's install step fills, such as `node_modules`, then installs the dependencies in the main folder ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)). | the planner | the shared folders, per repo in a multi-repo workspace |
| The areas | Once the code graph is built, the planner names the parts of the project, one line each, and writes them. It asks nothing ([CODE_GRAPH.md](../architecture/CODE_GRAPH.md#when-the-areas-change)). | the planner | the areas |
| The design docs | Planned (trustmybot/tmb#302). Where the high-level design is, or in a project with none, where to keep it: a folder in the repo, a link outside it, or the record ([the three layers](../architecture/README.md#three-layers-of-knowledge)). | the planner's question | where the design is kept |
| Issue sync | [The Human's choice](#issue-sync-is-the-humans-choice): only the open issues, all of them, or none. Open while unset. | the planner's card | the issue sync setting |
| The models | A model and an effort for the worker and for the reviewer. The host's adapter names the choices and recommends one for each role ([ADAPTERS.md](../architecture/ADAPTERS.md#each-role-runs-on-its-own-model)). "Same as this session" runs a role on the session's model and effort. Unset, a role runs on its header's default pair, and an unattended run leaves it unset. | the planner's card | each role's model and effort |

Any of these values the Human can also set by editing `.tmb/config.toml`, or by asking the planner.

## Init asks nothing

**Init never waits for input, on a terminal or not. It sets the host and leaves every other setting empty.** Two flags change what it wires: `--add-push-gate` adds tmb's line to a pre-push hook another tool owns, and `--role <planner|reviewer>` names the role this host's main agent takes ([the reference](../reference/README.md#init)).

- **Example 1.** The Human runs init in a repo. Init creates the record, wires the host, adds the push hook and indexes the code graph. Its last lines say how the empty settings get filled: ask the planner, or edit `.tmb/config.toml`.
- **Example 2.** The folder is not a git work tree and holds repos. It becomes a multi-repo workspace: init records every top-level folder, repo or not, and finds repos up to two folders down. Here init also sets each repo's base branch and the checks found in it. Later steps never scan or guess ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **Example 3.** The folder is not a git work tree and holds no repo. Init runs `git init`, and the folder is a project of one repo.
- **Edge case.** No host is installed. Init stops and changes nothing.

## A repo with no commit

**Planned (trustmybot/tmb#464). Work needs a first commit to cut branches from. tmb makes it only in a repo it made itself that holds no file.**

| The folder at init | What tmb does |
|---|---|
| Not a git work tree, holds repos | A workspace. No `git init`. Each repo follows the last two rows |
| Empty, in no repo | `git init` and an empty first commit. Work can start |
| Holds files, in no repo | `git init` and no commit: the files are the Human's |
| A repo the Human made, with no commit yet | No commit |
| A repo with commits | Nothing more, with or without a remote |

- **Example.** A repo has files and no commit. Init, each session start and a refused task start say it needs its first commit. Its code graph is built once it has one.
- **Edge case.** One repo of a workspace has no commit. The other repos work, and that one says why it cannot.

## The planner onboards by itself

**When a planner's session starts and the base branch, the review mode or the checks is empty, the engine says so, with what it found. The planner applies what it recommends before other work and shows it.** The engine's section states facts only; the steps are the planner's onboarding skill.

- **Example 1.** The base branch and the checks are empty. The planner works both out, names the shared folders from the repo's toolchain, applies them and shows them. It asks nothing.
- **Example 2.** The review mode is empty too. The planner shows the workflow card and stores the Human's answer. Then it names the project's areas and writes them.
- **Example 3.** The planner tells the Human it changes any value when asked, and that `.tmb/config.toml` holds them all.
- **Example 4.** Every setting is stored. Later session starts say nothing more about settings.
- **Edge case.** The run is unattended. The planner applies its recommendations and names each value in its answer. It never sets the review mode.

## The review mode is the Human's choice

**The review mode decides how many tokens a project uses, so the Human chooses it: on the planner's card, or in the config file ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). tmb recommends and never picks. No task starts until it is set.**

- **Example 1.** The Human answers the planner's workflow card. The change records `planner`.
- **Example 2.** The Human asks the planner to switch the mode, in their own words. The planner sets it and quotes them.
- **Example 3.** The Human writes `review_mode = "agile"` in `.tmb/config.toml`. tmb reads it as the Human's: only the Human edits the file outside tmb. A hand edit has no history.
- **Edge case.** An unattended run leaves the mode unset. The first task is refused, and the refusal says to ask the planner or edit `.tmb/config.toml`. A CI run sets it the same way, by writing the file before the run.

What each mode does and where the mode is kept are in [3_WORKFLOW.md](3_WORKFLOW.md).

## The workflow card

**Onboarding asks one question about branches, as one card (the Human, 2026-11-30). tmb scans the repo, local and remote, and recommends one workflow from [the presets](3_WORKFLOW.md#workflows), with the facts it found. The planner judges the recommendation and may override it, saying why. The Human takes it or picks another, and is asked nothing more about branches.**

```mermaid
flowchart TD
    A["Planner's onboarding"] --> Q["settings_questions: the workflow card, from the scan"]
    Q --> H{"The repo has history?"}
    H -- "no: init just ran git init, no commit, branch or remote" --> N["Recommend from the project alone: GitHub Flow, or trunk-based for one person"]
    H -- yes --> S["Read git: branches, remotes, tags"]
    S --> G{"A GitHub remote, and the Human's gh signed in?"}
    G -- yes --> P["Read GitHub: merged pull requests"]
    G -- no --> R
    P --> R["The scan table picks a preset"]
    N --> J
    R --> J["Planner judges it: keeps it, or overrides with its reasons"]
    J --> C["One card: the recommendation and its facts first, the other presets as options"]
    C --> D["settings_answer stores the Human's answer as the review mode"]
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

- **Facts from a tool, the call from the planner.** The scan is deterministic: the same repo gives the same facts and the same preset. Which preset fits best is the planner's judgement; the card cites the facts, so the Human can check them.
- **The card.** "Recommended: GitFlow, because `develop` and `main` both exist and the last 20 merged pull requests went into `develop`." The other presets follow as options, each with its one-line meaning from [the presets](3_WORKFLOW.md#workflows).
- **Two presets are built today.** One per topic stores the review mode `agile`, one per task stores `truest`. A preset not built yet is shown as planned, and the card recommends the nearest built one: one per topic in place of GitHub Flow, GitFlow, GitLab Flow, release branches and forking; one per task in place of trunk-based and stacked pull requests. A workflow setting of its own comes with the presets ([3_WORKFLOW.md](3_WORKFLOW.md#workflows)).
- **Nothing more is asked.** The preset sets every axis. An axis is changed later, through settings, never on the card.
- **The planner's own pick.** After it reads the scan with `settings_workflow_scan`, the planner may recommend another preset: it passes `recommend`, the card's id with the preset and its reasons, to `settings_questions`. The card then marks that preset recommended, with the planner's reasons and the preset the scan pointed to. The planner passes the same `recommend` to `settings_answer`, which reads the answers against the same card.
- **A workspace of several repos.** The workspace's card weighs every repo's scan. After it, the repos card asks which repos take a workflow of their own; the planner then calls `settings_questions` again with those repos in `repos`, and each one gets its own card from its own scan, with "Same as the workspace" as an option. A repo the repos card does not name follows the workspace's.

- **Example 1.** A repo has `develop`, `main` and `release/2.3`. The scan points to GitFlow and names those three branches. GitFlow is not built yet, so the card recommends one per topic and says why.
- **Example 2.** A folder held no repo, so init ran `git init`. There is no history, so the card says so and recommends from the project alone.
- **Edge case 1.** The repo has no GitHub remote, or `gh` is not signed in. The scan reads local git only, and the card says which facts it could not read.
- **Edge case 2.** An unattended run. The review mode stays unset, and no task starts until the Human chooses.

## Issue sync is the Human's choice

**How much of the remote's issues comes into the record is the Human's choice, asked beside the workflow card with what each answer costs. Unset, it reads as only the open ones.** A big repo with thousands of closed issues takes longer to bring in and makes a bigger record.

| Answer | What comes in | Cost |
|---|---|---|
| Open, the default | The issues open on the remote, and their later closes | Fast, and a small record |
| All | Open and closed issues | Longer, and a bigger record, on a repo with many closed issues |
| Off | Nothing from the remote | None; the record holds only local issues |

- **Example 1.** The Human answers the planner's card with all. The closed issues come in at the next poll.
- **Example 2.** The Human writes `issue_sync = "off"` in `.tmb/config.toml`.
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
    C -- "the Human, in the config file" --> E["The Human keeps, replaces or clears them in .tmb/config.toml"]
    C -- "init, in a multi-repo workspace" --> F[Each repo gets the checks found in it]
    D --> S[Stored as a setting, per repo in a multi-repo workspace]
    E --> S
    F --> S
    S --> T["A task closes: the stored checks run, then the task's own"]
    S -. the Human or the planner changes them at any time .-> S
```

| Rule | Example |
|---|---|
| **Detect runs nothing.** It reads the files a stack leaves behind, in the repo's top folder only, and suggests commands. | A package manifest has lint, typecheck and test scripts. Detect suggests them, run with the tool the lockfile names. A Python, Rust or Go project gets its usual test command. The list is in the [reference](../reference/README.md#onboarding-by-itself). |
| **A suggestion, never the rule.** | The planner works out what it recommends from the suggestion and the project. The Human confirms or replaces it. |
| **The repo is the source of truth.** tmb suggests only commands the repo already defines. | Teammates, CI and editors enforce the same rules without tmb. |
| **A new detection never overwrites a stored list.** The checks change only when the Human or the planner changes them. | A repo's stack changed. It keeps its stored checks until someone changes them. |
| **One list per repo.** | A project of one repo has one list. In a multi-repo workspace each repo has its own, and the project-wide list is not read ([3_GIT.md](3_GIT.md#multi-repo-workspaces)). |
| **Rules against special-cased code are recommended, not run by tmb.** The planner reads the repo's lint config. Where it lacks rules for magic numbers and repeated literals, the planner recommends turning them on in that linter, and the Human decides. tmb adds no lint tool of its own ([3_TASKS.md](3_TASKS.md#guarding-against-special-cased-code)). | An ESLint repo without `no-magic-numbers` gets a recommendation to turn that rule on. The Human says yes, and a task adds it to the repo's ESLint config, so the existing lint check now runs it. A repo with no linter gets no recommendation. |
| **A task adds its own.** A task's spec can name more checks. | At close the stored checks run first, then the task's, each with a time limit, in the task's worktree. What a close refuses is in [3_TASKS.md](3_TASKS.md). |

## How a card is written

**The planner asks through the host's question tool, and only when the Human must choose. A person who has never used tmb must be able to answer from the card alone.**

- **Example 1.** The workflow card: one option per preset with its one-line meaning, the scan's recommendation first with its facts.
- **Example 2.** Issue sync and each role's model get a card, with the recommended option first. The base branch, the checks and the areas get none.
- **Example 3.** In a multi-repo workspace, after the workspace's card, the repos card asks which repos take a workflow of their own, and each repo named gets its own workflow card. A project of one repo takes the project's mode.
- **Edge case 1.** A card that asks for consent recommends nothing.

**tmb writes the card, not the planner.** Onboarding's questions are one set: `settings_questions` gives them, with tmb's recommendation for each, and `settings_answer` stores the answers, all or none ([the reference](../reference/README.md#onboarding-by-itself)). The questions also list the values tmb recommends for the settings that get no card; the planner applies and shows them ([The planner onboards by itself](#the-planner-onboards-by-itself)).

Every card follows these rules (trustmybot/tmb#441), each held by a unit test:

- **The feature comes first.** The question opens by saying what tmb does here, in one or two sentences, and then asks.
- **tmb's own names.** A card uses the name tmb uses everywhere, such as workflow or issue sync, and says once what it means.
- **Each option says its benefit and its risk or cost**, one short line each.
- **The card shows the actual values.** Branch names, repos and the GitHub repo appear on the card, shortened with a count when the list is long: five shown, then "and 3 more".
- **Plain, short sentences.** Setting names and file formats stay off the card.

## Settings live in the config file

**Onboarding writes its settings to tmb's config file, `.tmb/config.toml`, in tmb's own folder. Nothing lands in the repo's working tree beyond the ignore lines.** The file is in [CONFIG.md](../architecture/CONFIG.md).

- **Example 1.** The checks are a setting, not a file in the repo, so there is no file for the Human to commit.
- **Example 2.** The Human edits the file by hand. tmb checks it each time it reads it, as it checks a write. A value it refuses is named with the file and the line, and nothing reads past it ([CONFIG.md](../architecture/CONFIG.md#project-settings-live-in-a-config-file)).

## Re-runs keep what stands

**Init and the planner's onboarding can both run again. Neither changes a setting the Human did not change.**

- **Example 1.** The planner asks again only for what is empty, and changes a stored value only when the Human asks.
- **Example 2.** Init run again keeps every stored setting and, in a multi-repo workspace, each repo's policy. It adds repos that appeared and drops those that are gone, one line each.
- **Example 3.** The same answers change no file and record nothing.
- **Edge case.** Init run again keeps a host's stored role unless `--role` names another.
