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
    F --> G{Branching strategy set?}
    G -- yes --> I
    G -- no --> H[Planner scans the repo, applies the branching strategy it recommends and tells the Human which and why]
    H --> I{Someone can answer?}
    I -- yes --> Q["Planner asks issue sync, the issue lists and each role's model on cards"]
    I -- "no, unattended run" --> J
    Q --> J[Planner names the project's areas]
    J --> K[Session starts say nothing more about settings]
```

**Onboarding is the planner's: its onboarding skill and tmb's settings tools, in one session.** tmb has no onboarding command. Outside a session the Human sets a value by editing `.tmb/config.toml`, which tmb checks each time it reads it ([Settings live in the config file](#settings-live-in-the-config-file)).

## Steps

Each step, who takes it and what it leaves in the record.

| Step | What happens | Who | Leaves |
|---|---|---|---|
| The project | No question. The record is the nearest one in the folder or above it. `tmb doctor` shows other records above or below. Init refuses a second project in a repo whose push hook already names another. | init | nothing |
| The remote | No question. tmb reads each repo's remote when it needs it. With none, nothing is pushed and no pull request opens ([3_GIT.md](3_GIT.md)). | engine | nothing |
| The base branch | Per repo: origin's default branch, else the current branch, else `main`. The branching strategy decides the branches ([3_WORKFLOW.md](3_WORKFLOW.md)). | init in a multi-repo workspace, else the planner | each repo's base branch |
| Bug reports | The feedback program ([1_INSTALL.md](1_INSTALL.md#bug-reports)): on with a notice on dev and rc; on stable the planner asks at each session start until the person answers, once per machine. | init's last lines, or the planner | the person's setting, per machine and channel |
| The branching strategy | No question. The planner applies [the preset it recommends](#the-planner-recommends-the-branching-strategy) from a scan of the repo and tells the Human which and why. In a multi-repo workspace, each repo whose scan points elsewhere than the workspace's gets its own. | the planner | the branching strategy, and how it was chosen |
| The push gate | No switch. Init installs the hook. Where a repo's pre-push hook is another tool's, init leaves it alone unless it runs with `--add-push-gate`, which adds tmb's one line first in it. A repo marked exempt gets none ([3_GIT.md](3_GIT.md)). | init | git's pre-push hook per repo |
| The checks | Found in the project and stored as a setting, not as a file in the repo ([The repo's checks](#the-repos-checks)). | the planner | the checks, per repo in a multi-repo workspace |
| The shared folders | No detection. The planner names the folders the repo's install step fills, such as `node_modules`, then installs the dependencies in the main folder ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)). | the planner | the shared folders, per repo in a multi-repo workspace |
| The areas | Once the code graph is built, the planner names the parts of the project, one line each, and writes them. It asks nothing ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#when-the-areas-change)). | the planner | the areas |
| The design docs | Planned (trustmybot/tmb#302). Where the high-level design is, or in a project with none, where to keep it: a folder in the repo, a link outside it, or the record ([the three layers](../architecture/README.md#three-layers-of-knowledge)). | the planner's question | where the design is kept |
| Issue sync | [The Human's choice](#issue-sync-is-the-humans-choice): only the open issues, all of them, or none. Open while unset. | the planner's card | the issue sync setting |
| The issue lists | [One question at most](#the-issue-lists-are-one-question): the labels, issue types and issue fields on the remote, or tmb's own. | the planner's card | each repo's `labels`, `types` and `fields` |
| The models | A model and an effort for the worker and for the reviewer. The host's adapter names the choices and recommends one for each role ([ADAPTERS.md](../architecture/ADAPTERS.md#each-role-runs-on-its-own-model)). "Same as this session" runs a role on the session's model and effort. Unset, a role runs on its header's default pair, or on the host's counterpart of it, and an unattended run leaves it unset. | the planner's card | each role's model and effort |

Any of these values the Human can also set by editing `.tmb/config.toml`, or by asking the planner.

## Init asks nothing

**Init never waits for input, on a terminal or not. It sets up the installed hosts and preserves existing roles by default.** Use `--host <id>` to configure a single host. Two other flags affect setup. `--add-push-gate` adds tmb's line to a pre-push hook another tool owns, and `--role <planner|reviewer>` names the role this host's main agent takes ([the reference](../reference/README.md#init)).

- **Example 1.** The Human runs init in a repo. Init creates the record, wires the host, adds the push hook and indexes the code graph. The build installs the pinned tool of each detected language the machine has no copy of, such as the TypeScript compiler, and asks nothing: a language's own toolchain is never installed. A tool the build installed gets no line; a tool still missing, because the install failed or installs are off in the machine's `tools.json`, gets one naming the fix. Its last lines say how the empty settings get filled: ask the planner, or edit `.tmb/config.toml`.
- **Example 2.** The folder is not a git work tree and holds repos. It becomes a multi-repo workspace: init records every top-level folder, repo or not, and finds repos up to two folders down. Here init also sets each repo's base branch and the checks found in it. Later steps never scan or guess ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **Example 3.** The folder is not a git work tree and holds no repo. Init runs `git init`, and the folder is a project of one repo.
- **Example 4.** With Claude Code and Codex installed, init configures both. Choose one for your session and follow its [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session). Running init later adds newly installed hosts.
- **Edge case.** No supported host is installed. Init stops and changes nothing.
- **Edge case.** Installs are turned off in `tools.json`, or an install fails (offline, a bad checksum). The build still succeeds by name-based resolution, and init names the missing tool and the command that installs it, or says installs are off.

## A repo with no commit

**Work needs a first commit to cut branches from. tmb makes it only in a repo it made itself that holds no file.**

| The folder at init | What tmb does |
|---|---|
| Not a git work tree, holds repos | A workspace. No `git init`. Each repo follows the last two rows |
| Empty, in no repo | `git init` and an empty first commit. Work can start |
| Holds files, in no repo | `git init` and no commit: the files are the Human's |
| A repo the Human made, with no commit yet | No commit |
| A repo with commits | Nothing more, with or without a remote |

A repo with no commit, one whose `HEAD` names none, takes no work until the Human commits:

- feature_start and task_start refuse in it, under every branching strategy, before anything is recorded. The refusal names the repo, says it has no first commit to cut branches from, and that the Human makes one, for example `git commit --allow-empty -m "first commit"` or a commit of the files there: tmb commits nothing itself.
- The session start's line for it says it has no commit yet and that work starts after its first commit, in place of the code graph's.
- Init names it, says it has no commit yet, and that work starts after its first commit, which the Human makes. When the empty first commit init makes fails, as with no git identity set, init goes on and says why.
- A build from the dashboard skips it with the reason "no commit yet" and indexes the other repos. The first lookup after its first commit builds its graph.

An exempt repo, and a folder that is no repo, keep their own refusals and lines.

- **Example.** A repo has files and no commit. Each session start and a refused task start say it needs its first commit. Its code graph is built once it has one.
- **Edge case.** One repo of a workspace has no commit. The other repos work, and that one says why it cannot.

## The planner onboards by itself

**When a planner's session starts and the base branch, the branching strategy or the checks is empty, the engine says so, with what it found. The planner applies what it recommends before other work and shows it.** The engine's section states facts only; the steps are the planner's onboarding skill.

- **Example 1.** The base branch and the checks are empty. The planner works both out, names the shared folders from the repo's toolchain, applies them and shows them. It asks nothing.
- **Example 2.** The branching strategy is empty too. The planner scans the repo, applies the preset it recommends and tells the Human which and why. Then it names the project's areas and writes them.
- **Example 3.** The planner tells the Human it changes any value when asked, and that `.tmb/config.toml` holds them all.
- **Example 4.** The base branch, the branching strategy, the checks and issue sync are stored. Later session starts say nothing more about settings.
- **Edge case.** The run is unattended. The planner stores the base branch, the checks, the shared folders and the branching strategy it recommends, and names each value in its answer. It asks no card, so issue sync, the issue lists and the models stay unset: issue sync reads as open, and each role runs on its header's default pair, or on the host's counterpart of it, until the Human answers. Each later session start names issue sync in one line, with how to answer it, until the Human does.

## Changing the branching strategy is the Human's

**The planner sets the branching strategy once, when none is set, to the preset it recommends (the Human, 2026-12-01: "don't ask user questions, the Planner recommend"). After that it changes only when the Human asks the planner in their own words or edits the config file ([PERMISSIONS.md](../architecture/PERMISSIONS.md)). No task starts while it is unset.**

- **Example 1.** At the first session the planner applies Feature branch and says why. The change records `planner`.
- **Example 2.** The Human says "switch to a pull request per task". The planner sets `github-flow` and quotes them.
- **Example 3.** The Human writes `branching_strategy = "feature-branch"` in `.tmb/config.toml`. tmb reads it as the Human's: only the Human edits the file outside tmb. A hand edit has no history.
- **Edge case.** An unattended run finds a branching strategy already set. The planner leaves it as it is: no one asked for a change.

What each preset does and where it is kept are in [3_WORKFLOW.md](3_WORKFLOW.md).

## The planner recommends the branching strategy

**Onboarding asks the Human nothing about branches (the Human, 2026-12-01: "don't ask user questions, the Planner recommend"). tmb scans the repo, local and remote, and recommends one preset from [the branching strategies](3_WORKFLOW.md#branching-strategies), with the facts it found. The planner judges the recommendation, keeps it or picks another, applies it and tells the Human which and why, citing the facts.**

```mermaid
flowchart TD
    A["Planner's onboarding"] --> Q["branching_strategy_scan"]
    Q --> H{"The repo has history?"}
    H -- "no: init just ran git init, no commit, branch or remote" --> N["Recommend from the project alone: GitHub Flow, or trunk-based for one person"]
    H -- yes --> S["Read git: branches, remotes, tags"]
    S --> G{"A GitHub remote, and the Human's gh signed in?"}
    G -- yes --> P["Read GitHub: merged pull requests"]
    G -- no --> R
    P --> R["The scan table picks a preset"]
    N --> J
    R --> J["Planner judges it: keeps it, or overrides with its reasons"]
    J --> D["settings_set stores branching_strategy: the preset, or its nearest built one"]
    D --> T["The planner tells the Human the preset, why, and that they can ask to change it"]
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
| Long-lived branches, each holding many issues' work | Feature branch |

The first matching row wins. With no match, the scan points to GitHub Flow, as for a repo with no history.

- **Facts from a tool, the call from the planner.** The scan is deterministic: the same repo gives the same facts and the same preset. Which preset fits best is the planner's judgement; its message cites the facts, so the Human can check them.
- **Review protection.** The scan also reports `reviewProtection.status`: `required`, `not required`, or `unknown` with a reason. It reuses the GitHub protection and applied-ruleset reader. An unavailable answer never fails the local scan. Once per scanned repo in the onboarding report, the planner says when unreviewed work could still merge (`not required`), or when enforcement could not be verified (`unknown`, with its reason). Only the Human changes protection.
- **The message.** "I set the branching strategy to Feature branch: `develop` and `main` both exist and the last 20 merged pull requests went into `develop`, which is GitFlow, whose release and hotfix branches are not built yet. Ask me to change it."
- **Three presets are built today:** Feature branch, GitHub Flow and trunk-based development. A preset not built yet is named with the axis that is missing, and the planner stores the nearest built one: Feature branch in place of GitFlow, GitLab Flow, release branches and forking; GitHub Flow in place of stacked pull requests ([3_WORKFLOW.md](3_WORKFLOW.md#branching-strategies)).
- **Nothing is asked.** The preset sets every axis. An axis is changed later, through settings, when the Human asks.
- **The planner's own pick.** The planner may apply another preset than the scan's when what it knows contradicts the scan, such as the Human's own words on how they work. It names both and says why.
- **A workspace of several repos.** The planner scans each repo. The workspace's branching strategy is the one most repos point to; a repo whose scan points to another gets its own, with `repos` in `settings_set`. A repo given none follows the workspace's.

- **Example 1.** A repo has `develop`, `main` and `release/2.3`. The scan points to GitFlow and names those three branches. GitFlow's release branches are not built yet, so the planner applies Feature branch and says why.
- **Example 2.** A folder held no repo, so init ran `git init`. There is no history, so the planner says so and applies the preset that fits the project alone.
- **Edge case 1.** The repo has no GitHub remote, or `gh` is not signed in. The scan reads local git only, and the planner says which facts it could not read.
- **Edge case 2.** An unattended run. The planner applies the scan's preset the same way and names it in its answer.

## Issue sync is the Human's choice

**How much of the remote's issues comes into the record is the Human's choice, asked on a card with what each answer costs. Unset, it reads as only the open ones.** A big repo with thousands of closed issues takes longer to bring in and makes a bigger record.

| Answer | What comes in | Cost |
|---|---|---|
| Open, the default | The issues open on the remote, and their later closes | Fast, and a small record |
| All | Open and closed issues | Longer, and a bigger record, on a repo with many closed issues |
| Off | Nothing from the remote | None; the record holds only local issues |

- **Example 1.** The Human answers the planner's card with all. The closed issues come in at the next poll.
- **Example 2.** The Human writes `issue_sync = "off"` in `.tmb/config.toml`.
- **Edge case 1.** An unattended run leaves it unset, and the syncer brings in the open issues. Each session start names it in one line until the Human answers.
- **Edge case 2.** The Human changes all back to open. Nothing already in the record is removed.

How the syncer reads each answer is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#how-much-of-the-remote-comes-in).

## The issue lists are one question

**A project that already sorts its issues keeps its lists. `settings_questions` reads each repo's labels, issue types, issue fields and whether it has an open milestone from the remote its issues come from, for every repo whose `labels` are set neither for itself nor by default, and asks at most one question for the whole project, its recommended answer first. Nothing on the remote is changed.**

| The repos read | The question | What a pick writes |
|---|---|---|
| Some repo has its own lists: a label or an issue type beyond the stock ones | The lists on GitHub, recommended, or tmb's own | The remote's: each such repo follows its remote's lists, and a stock repo beside it gets tmb's default labels. tmb's: every repo gets tmb's default labels |
| Every repo has stock lists only, or none | tmb's own, recommended, or the lists on GitHub | tmb's default labels, or each repo follows its stock lists |
| A repo holds tmb's own labels | None for it: `recommended` has it follow its remote, which the planner applies with `settings_set` | `"remote"` |
| A repo has no GitHub remote, or it cannot be read | None for it: the answer names the repo and why | Nothing; a later `settings_questions` asks once it can be read |

- **The card.** It names the repos that hold the same lists together, with what each holds, such as "99 labels, 3 types", past a few groups or names counting the rest, names the labels that count as tmb's `status/triage`, and says that nothing on GitHub changes. So it is longer than the other cards.
- **Where the pick goes.** The labels, and the types and fields not already set, go under `repos.<name>` in a workspace, else to the project's keys. tmb's pick writes its default labels, so the question does not come back.
- **What following is.** A followed list is written as `"remote"`, not as the list: the list in force is the one [last read from the repo's remote](../architecture/TRAJECTORY.md#the-read-of-a-remotes-lists). A list written in the file is the Human's, and tmb never changes it.
- **A slow remote.** The reads share one short time limit, so the tool never hangs on them.
- **Unset.** Once lists were read and none is picked, each session start says so in one line. It reads the record only.
- **Edge case.** An unattended run reads nothing for a card and stores no lists.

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

- **Example 1.** Issue sync, the issue lists and each role's model get a card, with the recommended option first. The branching strategy, the base branch, the checks and the areas get none.
- **Edge case 1.** A card that asks for consent recommends nothing.

**tmb writes the card, not the planner.** Onboarding's questions are one set: `settings_questions` gives them, with tmb's recommendation for each, and `settings_answer` stores the answers, all or none ([the reference](../reference/README.md#onboarding-by-itself)). The questions also list the values tmb recommends for the settings that get no card; the planner applies and shows them ([The planner onboards by itself](#the-planner-onboards-by-itself)).

Every card follows these rules (trustmybot/tmb#441, shortened by the Human's decision of 2026-12-18), each held by a unit test:

- **One-line question.** The card asks in one line, such as "Model and effort for the worker?", with no lead-in and no list of repos.
- **One short clause per option.** Each option's description is one short clause; the recommended option is marked in its label, with no "Recommended because…".
- **One card per decision.** The worker's model and the reviewer's model are two cards.
- **Plain words.** Setting names and file formats stay off the card.

`settings_answer` takes each answer under its question's text or its stable id, such as `issue_sync` or `role_model:worker`, so an answer still matches when a card's text changes.

## Settings live in the config file

**Onboarding writes its settings to tmb's config file, `.tmb/config.toml`, in tmb's own folder. In the working tree it touches only the ignore lines, the shared-folder list in `.claude/settings.local.json` and the dependencies the planner installs.** The file is in [CONFIG.md](../architecture/CONFIG.md).

- **Example 1.** The checks are a setting, not a file in the repo, so there is no file for the Human to commit.
- **Example 2.** The Human edits the file by hand. tmb checks it each time it reads it, as it checks a write. A value it refuses is named with the file and the line, and nothing reads past it ([CONFIG.md](../architecture/CONFIG.md#project-settings-live-in-a-config-file)).

## Re-runs keep what stands

**Init and the planner's onboarding can both run again. A re-run fills only empty settings and never overwrites a stored one.**

- **Example 1.** The planner's re-run asks only for what is empty and overwrites no stored value.
- **Example 2.** Init run again keeps every stored setting and, in a multi-repo workspace, each repo's policy. It adds repos that appeared and drops those that are gone, one line each; a repo folder renamed or moved is known by its first commit and keeps its record ([One repo or a workspace of several](../reference/README.md#one-repo-or-a-workspace-of-several)).
- **Example 3.** The same answers change no file and record nothing.
- **Edge case.** Init run again keeps a host's stored role unless `--role` names another.
