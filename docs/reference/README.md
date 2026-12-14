# Reference

What a user types and what comes back: install, setup and every command. The design behind them is in [architecture/](../architecture/README.md) and [flows/](../flows/README.md).

## Install

The dev channel holds a build of every merge to the base branch. The install needs no login.

macOS and Linux:

```sh
curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://github.com/trustmybot/tmb-releases/releases/download/dev/install.ps1 | iex
```

The script:

- Downloads the file for your platform, checks it against the published checksums and refuses to install on a mismatch.
- Puts the program in `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`), the folder Claude Code also installs to, under its channel's name ([Channels and updates](#channels-and-updates)).
- Adds that folder to your shell profile (Windows: your user PATH) when it is not on your PATH, and says where; open a new terminal afterwards. With `TMB_NO_MODIFY_PATH=1` it prints the line to add instead.
- Removes a copy it finds in `~/.tmb/bin` (Windows: `%LOCALAPPDATA%\tmb\bin`), and names the program to run `init` with again, such as `tmb-dev`, in any project set up with that copy.

Run the same command again to upgrade.

## Channels and updates

Each channel installs as a program of its own name, so channels and versions live side by side on one machine. Pick the channel with `TMB_CHANNEL`, or one exact release with `TMB_INSTALL_VERSION`, when you install:

| Program | Follows | Install |
|---|---|---|
| `tmb-dev` | dev (default): a build of every merge to the base branch. | The commands above. |
| `tmb-rc` | rc: release candidates, tagged `vX.Y.Z-rc.N`. | `curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh \| TMB_CHANNEL=rc sh` |
| `tmb` | stable: releases, tagged `vX.Y.Z`. | `curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh \| TMB_CHANNEL=stable sh` |
| `tmb-<version>` | One rc or stable release. It never updates itself. | `curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh \| TMB_INSTALL_VERSION=1.0.0 sh` |

On Windows, set `$env:TMB_CHANNEL` or `$env:TMB_INSTALL_VERSION` before running the PowerShell command, with `install.ps1` in place of `install.sh`.

The examples on this page say `tmb`; use the name of the program you installed.

- **A project runs the program that initialised it.** Its hooks, its tool server and git's push hook call that program, so a project initialised with `tmb-dev` always runs dev. To move a project to another program, run that program's `init` in it.
- **A program refuses a project whose record a newer tmb has reshaped,** and names the program that did. Run that one there, or update this program with its `update` command; a program pinned to one release names the installer command instead.
- **A `tmb` whose version names dev or rc keeps following that channel.** The installer points it out when it installs the channel's own name.

| Command | Does |
|---|---|
| `tmb update` | Look for a newer build now and install it at once. It names each session still on an old build by its folder, title and start time, and why |
| `tmb update --check` | Download and verify a newer build and keep it for the next run, without installing it |
| `tmb --version` | Print the program's name, its version, the source commit it was built from and the channel it follows. A dev build's version is `X.Y.Z-dev.<n>.gh<PR>`: `<n>` counts the commits since the last stable release and `<PR>` is the pull request that brought in the build's commit |

Each program keeps itself up to date on its own channel ([1_INSTALL.md](../flows/1_INSTALL.md) has the steps):

- **A look at session start,** at most once an hour. A newer build is downloaded in the background and checked against the published checksums. `tmb update`, or the end of any session, installs it at once. With no network tmb runs the version it has.
- **A running session keeps its build** until its next tool call with none of its own tasks in progress. While other sessions' tasks are in progress, it moves only to a build that keeps the record's schema, so their tasks never meet a reshaped record ([1_INSTALL.md](../flows/1_INSTALL.md#a-running-session-keeps-its-build)). It then moves by itself and says so in one line; the conversation is kept. If the move fails, it says how to restart tmb's tool server (in Claude Code: `/mcp`, then Reconnect on tmb).
- **Old builds are kept.** tmb says how many no session uses and their size; [`tmb doctor`](#check-this-machine-and-project) deletes them on your yes.
- **Each project catches up by itself.** Its record is upgraded the first time tmb opens it. The files `tmb init` wrote are refreshed at the next session start with no task in progress, the session says so in one line, and they apply from the session after. If a refresh fails, the session goes on and the line names `tmb init`. A project set up with another channel's program is left alone.
- **`TMB_NO_UPDATE=1` turns updates off.** A tmb run from source never updates itself.
- **Each program has a state folder of its own name,** such as `~/.local/state/tmb-dev` (`$XDG_STATE_HOME/tmb-dev` when that is set; Windows: `%LOCALAPPDATA%\tmb-dev`), so one never swaps another.

## Set up a project

In the project's root folder:

```sh
tmb init
```

Init ends by naming the next steps. For Claude Code as the planner:

```
tmb is set up for Claude Code. Next:
  1. Run `claude` in this folder.
  2. Send `@bro`.
```

| Command | Does | Asks questions |
|---|---|---|
| `tmb init` | Prepares the project: creates its record, wires the host, adds git's push hook and indexes the code graph. It leaves tmb's other settings empty. | None |
| `tmb remove <project-name>` | Undoes what `tmb init` added ([Remove](#remove)). | Yes, a typed yes |
| `tmb purge <project-name>` | Does what remove does, then deletes the record for good ([Remove](#remove)). | Yes, a typed yes |
| `tmb role list` | Lists each role's permissions in this project. A role the project changed is marked, a granted permission with `+` and a revoked one with `-` ([Roles and their permissions](#roles-and-their-permissions)). | None |
| `tmb role grant <role> <permission>`, `tmb role revoke <role> <permission>` | Gives a role a permission, or takes one away ([Roles and their permissions](#roles-and-their-permissions)). | Yes, a typed yes |
| `tmb freeze --reason <text>` | Freezes all work in the project: every agent start whose role the host names (a worker's, a reviewer's, a created role's), `task_start`, `task_close`, `task_pr` and `feature_pr` are refused, each naming who froze, when and why, until `tmb unfreeze` ([Steps only you may take](#steps-only-you-may-take)). | Yes, a typed yes |
| `tmb unfreeze` | Lifts the freeze, so the work goes on ([Steps only you may take](#steps-only-you-may-take)). | Yes, a typed yes |
| `tmb skill list` | Lists the project and published skills installed, each with its source and the roles it is attached to ([4_EXTENDING.md](../flows/4_EXTENDING.md#skills)). | None |
| `tmb skill vet --from <git url> [--path <folder>] [--ref <ref>]` | Reads a published skill from git without installing it: its tier, its commit, its files and the tools it asks for, and the install command pinned to that commit ([4_EXTENDING.md](../flows/4_EXTENDING.md#a-published-skill-from-git)). | None |
| `tmb skill install <name> --role <role> [--role <role>...]` | Installs the project skill in the host's project skill folder and attaches it to the roles; run again with other roles, it replaces them. Refused with no `SKILL.md`, one of tmb's own skills, no `--role`, or a role the project does not have. With `--from <git url> [--path <folder>] --commit <sha>`, it fetches a published skill at that commit instead, copies it in, and keeps it out of git; refused when the fetch fails or another skill holds the name. | Yes, a typed yes |
| `tmb skill remove <name>` | Deletes the skill's folder and marks it removed; for a project skill you commit the deletion, and a published skill's line leaves `.git/info/exclude`. A failed delete marks it broken and says so. | Yes, a typed yes |

At the first session the planner fills the settings init left empty ([Onboarding by itself](#onboarding-by-itself)) and applies the branching strategy it recommends, telling you which and why ([Changing the branching strategy is yours](#changing-the-branching-strategy-is-yours)). To set a value yourself, ask the planner, or edit `.tmb/config.toml` ([CONFIG.md](../architecture/CONFIG.md)).

### init

`tmb init` asks nothing and never waits for input, on a terminal or not.

- **It looks for Claude Code.** Without it, init stops, says it needs Claude Code and changes nothing.
- **It wires tmb into Claude Code** ([Settings](#settings) lists what it writes) and stores the host. It sets no other setting: a setting stored before is kept, and the rest stay empty.
- **It takes three flags:**

  | Flag | Does |
  |---|---|
  | `--host <id>` | The host to wire. One host per run. |
  | `--add-push-gate` | Adds tmb's one line first in a pre-push hook another tool owns. Without it tmb leaves that hook alone, prints the line to add, and the push gate is off in that repo. |
  | `--role <planner\|reviewer>` | The role this host's main agent takes in the project. Without it, a host keeps its stored role, and a new one is the planner. |
- **It ends by printing the settings and the next steps:** the command that starts Claude Code in this folder and what to send first. The last line says which settings are still empty and how they get filled, or, with every setting stored, how to change them: ask the planner, or edit `.tmb/config.toml`. With no branching strategy stored, it says that none is set, that the planner applies one at the first session, and that no task starts until it is. The commands are coloured as in [Help and mistyped commands](#help-and-mistyped-commands).
- **Run again, it replaces what an earlier tmb wrote** and takes out what this version no longer uses: tmb's role files for roles that no longer exist, and tmb's hooks under an event they no longer use. Your own entries stay.
- **It keeps a tmb file you edited, and then exits 1.** It writes everything else, and `.tmb/init-conflicts.log` names each such file, one line each: its path, whether this version still ships it, and how to settle it. Delete the file and run `tmb init` again to take tmb's version back, or delete tmb's marker line to keep it as yours; tmb then never touches it. The last line names the log, which the planner reads and asks you about. The session start names the files too, while the log holds any. With no such file, init exits 0 and deletes the log ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).

### One repo or a workspace of several

The folder you run `tmb init` in decides the project's shape ([One record, one or several repos](../flows/3_GIT.md#multi-repo-workspaces)):

| The folder | The project |
|---|---|
| Is a git work tree, or inside one | One repo, the folder itself, named `.` |
| Is in no git work tree and holds no git repo | One repo: init runs `git init` in it and says so, before it writes anything, so `.gitignore` gets init's lines on the first run. A folder that held nothing also gets an empty first commit, under your git identity; one with files gets none, and init says you make the first commit ([A repo with no commit](../flows/2_ONBOARD.md#a-repo-with-no-commit)) |
| Is not a git work tree but holds git repos | A workspace: its repos share one record in that folder |

In a workspace init also:

- Finds the repos up to two folders down and stores them in the `repos` setting, each with the base branch its own git points at and the checks found in it. It records each top-level folder that is not a repo as `{"git": false}`, and leaves it alone. It prints a line for each repo or folder it added, with where a base branch came from, and for each one it dropped because it is gone. A repo's policy set before is kept.
- Writes git's pre-push hook into each repo that is not exempt, and `tmb remove` deletes each. The hook is shared by every worktree of that repo, so a session already working there meets the gate at its next push.
- Indexes each repo's code graph from its own base branch.

**A record that names no repos, in a folder that holds several.** Run `tmb init` there again: it finds and stores them as above. Until then `tmb index` is refused and names the repos it found, and no push is gated. `tmb doctor` and the planner's session start say that the gate is off.

A project of one repo whose folder later becomes a workspace keeps its tasks. `tmb init` run again gives each task that names no repo the one its branch or its pull request shows, and says how many it gave and left, and each one given. Proofs that name different repos give none. The task's runs and checks follow it. A task nothing points to keeps no repo, and `tmb doctor` lists it.

Each repo's policy is set by the planner, or in `.tmb/config.toml` under `repos`, such as `repos."apps/web".base_branch = "main"`. The fields are in [CONFIG.md](../architecture/CONFIG.md#the-repos-policy).

- At onboarding the planner scans each repo and asks nothing: the workspace takes the branching strategy most repos point to, and a repo whose scan points to another gets its own ([2_ONBOARD.md](../flows/2_ONBOARD.md#the-planner-recommends-the-branching-strategy)).
- The planner sets a repo's policy with `settings_set` and `repos`. A repo it names keeps no part of its old policy except its branching strategy, which stays unless the planner names one or `workspace`. Repos it does not name keep theirs.
- `base_branch`, `checks` and `shared_folders` are not used in a multi-repo workspace: each repo has its own in `repos`, and `settings_set` refuses them.
- The planner names the repo when it starts a feature branch or a task; with several repos, one that names none is refused with the list.
- Each repo follows its own branching strategy: a feature branch is refused in a repo whose branch holds one task (GitHub Flow, trunk-based), and a task there goes into review at close. `tmb config` and the session start show each repo's.

### Onboarding by itself

When a planner's session starts and the base branch, the branching strategy or the checks is empty, the session start lists them with what tmb found, and the planner fills them before other work, following its onboarding skill ([2_ONBOARD.md](../flows/2_ONBOARD.md)):

- **It applies the base branch and the checks it recommends** and shows them. It tells you it changes a value when you ask, and that `.tmb/config.toml` holds them all. In an unattended run it names each value it applied.
- **It applies the branching strategy it recommends** from `branching_strategy_scan`, and tells you which preset and why, citing what the scan found ([The planner recommends the branching strategy](../flows/2_ONBOARD.md#the-planner-recommends-the-branching-strategy)). It asks nothing about it.
- **It asks you issue sync and each role's model** on cards, with the host's question tool (AskUserQuestion in Claude Code).

| Tool | Does |
|---|---|
| `settings_questions` | The onboarding questions as one document: issue sync and each role's model, with tmb's recommendation for each, and the values it recommends for the settings that get no card |
| `branching_strategy_scan` | Reads the repo and recommends a workflow preset, with the facts: local branches, remotes and tags from git, and merged pull requests from GitHub when `gh` is signed in. It names each source it could not read. It only reads, and the same repo gives the same answer. The planner applies the preset it picks with `settings_set` |
| `settings_answer` | Stores your answers, all or none |
| `settings_get`, `settings_set` | Read the settings and what tmb found; set one, the planner's alone |

The checks tmb finds in a project, to suggest: the `lint`, `typecheck` and `test` scripts of `package.json`, run with bun, npm, pnpm or yarn as the lockfile shows; `pytest` for a Python project; `cargo test` for Rust; `go test ./...` for Go. The base branch it suggests is the one origin names as its default, else the current branch, else `main`. For each role's model it suggests the pair recommended for your host: in Claude Code, Opus at medium effort for both.

### Changing the branching strategy is yours

At the first session the planner sets the branching strategy to the preset it recommends and tells you which and why. After that it changes only when you say so:

- ask the planner to change it, in your own words ("switch to GitHub Flow"), which it quotes;
- set `branching_strategy` in `.tmb/config.toml` yourself. The presets are in [3_WORKFLOW.md](../flows/3_WORKFLOW.md#branching-strategies).

While none is set, tmb refuses to start a task. In an unattended run the planner applies its recommendation the same way, but never changes one already set. The record keeps which way it was chosen when the planner set it; a hand edit has no history.

### Settings

The keys, and where they are kept, are in [CONFIG.md](../architecture/CONFIG.md). Init prints the settings in force, and `tmb config` shows them later.

`tmb init` also:

- Creates the project's record, `.tmb/trajectory.db`, which holds issues, notes and decisions.
- Registers tmb's tool server in the project's `.mcp.json` as `tmb`, keeping any other servers. It enables the server in `.claude/settings.local.json` so Claude Code loads it without asking.
- Adds seven hooks to `.claude/settings.local.json`, the project settings file that is yours alone, and keeps everything else in that file:
  - Two SessionStart hooks start each session. `tmb hook session-start-role` gives the role this host was set up with, the planner unless you chose the reviewer. `tmb hook session-start` gives the open work from the record. They are two because Claude Code caps the text one hook may add.
  - A PreToolUse hook runs `tmb hook pre-tool-use` before Claude Code starts a subagent, or reads a task's brief or closes a task through tmb's tools. tmb judges no file write and reads no shell command.
  - A PostToolUseFailure hook runs `tmb hook post-tool-use-failure` when a subagent start fails after tmb allowed it, for example when Claude Code cannot make the worker's worktree. tmb ends the run that start opened, as stopped.
  - A SubagentStop hook runs `tmb hook subagent-stop` when a subagent ends.
  - A UserPromptSubmit hook runs `tmb hook user-prompt-submit` when you send the main agent a message. It adds the issues you changed outside the chat, such as on the dashboard, since the planner was last told, and prints nothing when there are none.
  - A SessionEnd hook runs `tmb hook session-end` when the session ends.
- Lists the project's shared folders under `worktree.symlinkDirectories` in `.claude/settings.local.json`, beside your own entries, so every worktree Claude Code makes links them; tmb's onboarding and `settings_set` keep the list current, and `tmb remove` takes only tmb's entries away.
- Writes two agent files in `.claude/agents/`, marked as tmb's: `worker.md`, the worker that carries out one task, and `reviewer.md`, the reviewer that judges a finished change. The reviewer gets no tool that edits files, and keeps its shell to run checks. Both get tmb's tools.
- Writes tmb's own skills in `.claude/skills/`, one folder each, marked as tmb's. A role loads one when its trigger fires.
- Never overwrites an agent file in `.claude/agents/` that tmb did not write, nor one of its own that you edited since tmb wrote it.
- In a git work tree, adds `.tmb/` and `.claude/settings.local.json` to `.gitignore`. It also adds `.mcp.json` if init created that file.
- In a git work tree, writes git's pre-push hook, so every push asks tmb first, and tmb refuses only an unreviewed push to the base branch; in a multi-repo workspace, one in each repo tmb works in. A pre-push hook that is not tmb's is left alone, and init prints the line to add to it.
- Indexes the code graph of the base branch, once it has a commit; in a multi-repo workspace, each repo's from its own base branch.

Run again with the same tmb and the folder unchanged, init changes no file and records nothing.

Once the project is set up:

- tmb records each subagent start and subagent end that the hooks report.
- tmb refuses subagent starts, saying why, while it cannot read the record or the record was made by a newer tmb. A record file that is there but empty counts as one it cannot read.
- tmb lets a worker start only when its start prompt names a task in progress as `task_id=<id>` and that task's worktree exists. It records the worker's run from its start to its end.
- When tmb allows an action it says nothing, so Claude Code still asks you for permission as it would without tmb.

## Unattended runs

When no one can answer during a run, such as in CI, a scheduled job or an agent test, start it with `TMB_UNATTENDED=1` set, for example `TMB_UNATTENDED=1 claude -p "<prompt>"`. Only the value `1` turns this on. The rules are in [ENGINE.md](../architecture/ENGINE.md).

- **The planner applies its defaults and names each one it used.** A recommended answer counts as the answer: the planner records it as a decision on the issue and goes on to start the feature branch and its first task. It stops only when no default is safe, and says why.
- **The branching strategy is set only where none is.** With none set, the planner applies the preset it recommends; one already set is never changed ([Changing the branching strategy is yours](#changing-the-branching-strategy-is-yours)).
- **The unattended mode itself is not stored,** so your next session is a normal one. tmb allows and refuses actions exactly as in a normal session.

## Help and mistyped commands

`tmb --help` lists the commands in four groups, one line each. `tmb help <command>` and `tmb <command> --help` give that command's detail, and the same works one level down, as in `tmb task waive --help`. The commands only a host or git calls are left out; `tmb help --all` lists them last.

Planned (trustmybot/tmb#594): a command that asks you questions, such as `tmb doctor --fix`, takes `--plan`. It runs nothing and prints, as JSON, what the command would do and the questions it needs answered, so the planner can ask you with cards. The format is in [COMMAND_PLAN.md](../architecture/COMMAND_PLAN.md#the-plan-document).

A command tmb does not know is answered with the closest one, a usage line and where to read more, never with the full help:

```
error: unrecognized command 'inti'

  tip: a similar command exists: 'init'

Usage: tmb <COMMAND>

For more information, try 'tmb --help'.
```

- A command is named when it is at most two typing mistakes away, or starts with what was typed. Every match is named; with none, there is no tip.
- `tmb upgrade` is not a command; its tip names `update`.
- A usage mistake goes to stderr and exits with code 2: an unknown command, a flag a command does not take, or `tmb` with no command, which prints the short help.
- Help and errors are coloured on a terminal. `NO_COLOR` turns colour off and `FORCE_COLOR` turns it on; with both set, `NO_COLOR` wins. Output sent to a file or a pipe, or a terminal with `TERM=dumb`, has no colour.

## Check this machine and project

`tmb doctor` checks the machine and the project you run it in, and prints one line per check: `✓` fine, `!` a warning, `✗` a failure, each with the command or the step that fixes it. It only reads, and exits 1 when a check failed.

| Command | Does |
|---|---|
| `tmb doctor` | Runs every check and prints what it finds. |
| `tmb doctor --json` | Prints the same findings as data. |
| `tmb doctor --fix` | Asks about each fix it can do, one at a time, `[y/N]`, and does only what you say yes to. Without a terminal it changes nothing and says so. |

| On this machine | Fix |
|---|---|
| The program: its name, version, channel, where it is installed, and whether it is the one on the PATH | The install step |
| Old builds kept on disk, each with its version, its size and the sessions that use it | Deletes each one no running session uses, on your yes. One a session uses is never offered |
| A downloaded update that has not applied, and why: how far behind the installed build is, in builds and in days, and which sessions hold it; a look for an update that failed | `tmb update` |
| Entries of sessions whose process ended | Removes them, on your yes |
| Files an update left when it stopped half-way | Removes them, on your yes |
| Other channels' programs installed side by side, each with its version | Shown only |
| The state folder can be read and written | The step that gives you access |

| In this project | Fix |
|---|---|
| The record: readable, its shape's version, and which program wrote it | Repairs a damaged record on your yes, keeping the damaged file beside it; for a newer shape, the program to use |
| The host files and git's pre-push hook match what this tmb wires | `tmb init` |
| A project folder that is not a git repo and holds repos the record does not name: the push gate is off there, the repos are not set and no code graph can be built | `tmb init`, run again in the project folder |
| The program the project is tied to, and any running session that keeps it on an older build | Shown only |
| Empty settings, and the branching strategy not set | Ask the planner, or edit `.tmb/config.toml` |
| Runs, check runs and sessions with a start and no end, and open code tasks no agent run is on | Shown only: the planner decides |
| Worktrees and branches of done and abandoned tasks still on disk | Removes each on your yes, by the same rules as closing a task: a worktree with work nobody committed stays |
| The code graph behind its base branch, built by an older indexer, or with files not parsed | `tmb index` |
| A code graph whose layer's note names something on this machine or in the repo that you can change, such as a language tool that is missing or cannot run, or packages not installed: the finding names the repo and quotes those parts of the note. A part that only informs, such as a language with no language tool, is no finding | Act on the note, such as `tmb tools install` or installing the project's dependencies, then `tmb index` |
| GitHub's CLI installed and signed in | `gh auth login` |
| For a repo that follows Feature branch with a GitHub origin, the guards only GitHub can enforce on its base, read from branch protection and the rulesets: a pull request with an approval or the `tmb/review` status check, so nothing merges by hand; `tmb/review` required, so a push made with `--no-verify` cannot merge without tmb's pass; and no direct push. With gh missing or signed out, GitHub offline, or an answer of 403 or 404, it says it could not check and why | Shown only: each finding names the setting to turn on in GitHub's Settings > Branches or Rulesets. tmb never changes it, and a missing guard is a warning, never a failure |
| For a repo that follows Feature branch, each feature branch open, its pull request open or approved, that has no code graph area, by name | Shown only: reopening the branch with `feature_start`, or the next `feature_start`, gives it an area. The branch keeps working meanwhile, and the finding is a warning, never a failure |
| Other records in a folder above the project or below it | Shown only |
| Work that went around tmb: since the record was made, the commits on each base branch that are not the record's own, as a count, a share and the newest one's date, and pull requests merged with no task where `gh` is signed in. A commit is the record's own when it, or a branch it merged, is a task's commit or a feature branch's, or it names a pull request the record opened. With no GitHub to ask it counts with git alone and says so; it reads at most 5000 commits per repo and says when it stopped | Shown only: a push typed by hand stays allowed |
| Ended runs that carry no cost, as a count and a share | Shown only |
| Tasks that name no repo in a multi-repo workspace, made before the project became one | `tmb init` again |
| Worktrees of the project's repos, wherever they sit, that the host's files do not wire, so a session there runs without tmb's hooks or tool server: a count and the first few. A repo's main folder and a task's worktree are left out | Shown only |

- **It never deletes without your yes**, and never touches a file tmb did not write.
- **It runs with a broken record.** Every check that does not need the record still runs, and the ones that do say why they were skipped. A record an older tmb wrote is upgraded by the next tmb command, not by doctor.
- **A check that fails by itself looks like tmb's own bug.** Its line says so and names `tmb feedback`, which can put that error in a report.
- **The planner's session start names what doctor finds**, in one line: "N things need a look: `tmb doctor`". When the record names none of the repos in a folder of repos, the line says first that the push gate is off. It runs only the quick checks, asks git and not GitHub, and says nothing when there is nothing to say.

## Report a bug in tmb

When tmb itself goes wrong, a bug report can reach tmb's maintainers as a public issue on `trustmybot/tmb`, from your own GitHub account. Nothing is ever sent by itself: you read each report whole and say yes or no to it.

| Command | Does |
|---|---|
| `tmb feedback [<text>]` | Drafts a report, shows it whole and asks `[y/N]` before sending. `<text>` says what you were doing; without it tmb asks. The report includes the last error tmb gave on this machine in the past 24 hours. |
| `tmb feedback on` and `off` | Joins or leaves the feedback program. |
| `tmb feedback status` | Shows whether the program is on, and why. |

- **On or off only decides whether the planner offers a report.** With the program on, the planner may draft one when tmb breaks, and shows it to you first. `tmb feedback` works either way.
- **The default follows the channel.** On dev and rc the program is on, and the first run says so once. On stable it is off, and the planner asks whether to join at each session start until you answer; until then it stays off ([1_INSTALL.md](../flows/1_INSTALL.md#bug-reports)). The notice comes at the end of `tmb init` on a terminal, else at the planner's first session; the question on stable is always the planner's, as init asks nothing.
- **The setting is yours, not the project's.** It is kept once per machine for each channel's program.
- **How a report is sent.** With GitHub's CLI signed in, tmb files the issue after your yes and prints its link. Otherwise it opens the repo's bug form in your browser, filled in, and you press submit there; with no browser it prints the link. A report too long for a link is saved to a file, and the form asks you to attach it.
- **Without a terminal** the draft is only saved to a file, and nothing is sent.
- **What a report holds.** tmb's version, channel and program name, your OS, your agent program and its version, the command that failed, the error and tmb's own stack, the kinds of the last ten events in the record, and your sentence on what you were doing.
- **What it never holds.** Source code, file contents, prompts, an agent's messages or environment variables. Your home folder is written as `~` and the project's folder as `<project>`, and values that look like tokens or passwords are removed. That cleaning is best effort, which is why you read every report.
- `tmb feedback` takes no flags but `--help`; any other flag exits with code 2.

| Variable | Does |
|---|---|
| `TMB_NO_FEEDBACK=1` | Turns the program off, whatever the setting says. Only `1` or `true` counts. |
| `DO_NOT_TRACK=1` | The same. |
| `TMB_FEEDBACK_REPO=owner/name` | Sends reports to another repo, to try the two routes on a fork. |

The planner has two tools for this, `feedback_draft` and `feedback_send`. Both are the planner's alone and are refused while the program is off. `feedback_send` is refused unless it carries your yes to that draft. In an [unattended run](#unattended-runs) a draft is kept as a file and no report is sent.

## Evaluate a skill

The planner evaluates a skill you or it wrote with two tools, both its alone (`skill.eval`). `skill_eval` checks the skill's folder against the [Agent Skills specification](https://agentskills.io/specification) and starts a run of the cases in its `evals/` folder, each once with the skill and once without it, in a throwaway copy of your base branch with tmb set up; it returns a run id at once. `skill_eval_report` reads the run: still running, done with each case's score in both arms and the difference, or failed with the error. The report stays on your machine under `.tmb/skill-evals/`. Only Claude Code is covered so far; on another host both tools refuse. How it works: [SKILLS_EVAL.md](../prompt-engineering/SKILLS_EVAL.md).

## Scan the docs' rules

The doc-review audit reads the docs, prompts and skills for claims that disagree. Its mechanical part is two tools, both the planner's alone (`checks.dry-run`), neither writing outside its out folder:

| Tool | Does |
|---|---|
| `rules_scan` | Reads the pages at one commit through git, never the working tree: by default every tracked `.md` file but `CHANGELOG*`, at the base branch's tip. Its inputs, all optional, are `repo` (the repo's workspace name, needed only in a workspace of several repos), `commit`, `paths` (globs), `vocabulary`, `examples` (globs) and `out`. On a page `examples` matches, by default `prompts/**`, `**/SKILL.md`, `**/ROLE.md` and `**/references/**`, backticked paths are examples by rule, so only its markdown links are checked. It writes to `out`, by default `.tmb/doc-review/<the commit's first 8 characters>/`: `lines.jsonl`, every non-blank line with its kinds and keys; `mechanical.jsonl`, one finding per defect with every site (a retired name still used, a link or backticked path missing at the commit, unless its line is marked Planned or git ignores the path, as a generated file, a backticked tool name tmb does not serve, a Planned mark on an issue closed by the commit's time, a count its list or table misses, where only a count that introduces one is checked and a bullet starting with a count, such as "Two hooks", counts as that many); `tables/<key>.jsonl`, the claims of each key on two pages or more, each claim in one table; `decisions.jsonl`, the decisions and notes on the issues the pages cite, made by the commit's time; and `summary.json`, which it also returns. It changes nothing else, refuses an `out` that is the repo itself, resolves outside it or lies in its git folder, and the same input writes the same bytes |
| `rules_merge` | Joins the findings in a `rules_scan` out folder, its inputs, both optional, `repo` (the repo's workspace name, needed only in a workspace of several repos) and `out`, by default the base branch tip's. It reads `mechanical.jsonl`, each finding becoming one with the id `mech:<type>:<subject>`, and every `findings/*.jsonl` the audit's judgment agents wrote, one row `{id, check, kind, sites, keys, text}` per finding, `kind` being `fix` or `question` and each site `{page, line}`. It refuses a row missing a field, naming its file and line, an id two rows share, and an `out` that is the repo itself, resolves outside it or lies in its git folder. It writes `items.jsonl`, where findings sharing a site, the same page and line, are one item keeping every finding whole, and `merge-summary.json`, which it also returns: the findings in, the items out, how many merged, and `everyIdOnce`, true when every id is in exactly one item. The same folder writes the same bytes |

The vocabulary is a committed markdown table headed `| key | aliases | retired |`, one key per row, its aliases and retired names separated by commas. Each maps to its key, case-insensitively and as whole words, so the pages that name one thing differently share one table. The vocabulary file is left out of the pages scanned.

## Review a paper's claims

A research paper's claims are checked against its committed data by three tools, held by you and the planner (`paper.review`, which a project may grant another role), none writing outside its out folder and none calling a model. You run them yourself with `tmb paper`, below. How the review decides: [PAPER_REVIEW.md](../architecture/PAPER_REVIEW.md).

| Tool | Does |
|---|---|
| `paper_scan` | Reads the paper at one commit through git, never the working tree. Its input `paper`, the paper's repo path, is required: a `.tex` file is read as LaTeX, with the files it includes with `\input` and `\include`, at any depth, and the `.bib` files it names, all at the same commit; any other is read as Markdown. The rest are optional: `repo` (the repo's workspace name, needed only in a workspace of several repos), `commit` (by default the base branch's tip), `registry` (the claim registry, by default `claims.json` in the paper's folder), `vocabulary` (as `rules_scan`'s) and `out`. It runs the structural layer, the norms over the document and the argument graph, and the rules scan's missing paths, wrong counts and, with a vocabulary, retired names on the lines of the paper and of the `.tex` files it includes. It writes to `out`, by default `.tmb/paper-review/<the full commit id>/<the paper's path without its extension>/scan/`: `argument-graph.json`, `findings.jsonl`, one finding per row with its layer, type, subject, detail and lines, and for a LaTeX paper whose finding sits in an included file, `files`, the file of each line, and `summary.json`, which it also returns. A paper or registry missing at the commit is refused by its path; a registry that does not parse is a finding. When the commit holds the paper's review snapshot, `<the paper's path without its extension>.review.json`, a snapshot whose recorded input hashes differ from the paper's, an included `.tex` or `.bib` file's, the registry's or a data file's blob at the commit, or that is unreadable or of an unknown version, is one structural `stale_snapshot` finding naming what changed; a commit without the file gets none. It refuses an `out` that is the repo itself, resolves outside it or lies in its git folder, and the same input writes the same bytes |
| `paper_evaluate` | Takes `paper_scan`'s inputs and `since`, the out folder of an earlier `paper_evaluate`. It does `paper_scan`'s work, then tests each claim on the data files its registry's evidence queries name (CSV files, or JSON files read by a dotted path), read at the commit relative to the paper, propagates the verdicts up the argument graph and runs the norms over verdicts. Beside `paper_scan`'s files it writes `verdicts.json`, each claim's final verdict, reason chain, matched numbers and fingerprint, a SHA-256 of its registry entry, tagged sentences, operand values and sub-claims' fingerprints, `snapshot.json`, the review snapshot: its format version (1), the paper's and registry's repo paths, the git blob hash of each input read, the argument graph's nodes and edges and each claim's own verdict, final verdict, acceptance and fingerprint, as canonical JSON with one entry per line and no commit, time or out path, so the same inputs give the same bytes; and `report.md`: the counts, each claim's verdict (supported and accepted, supported but not accepted, refuted or untested) with its reason chain and the written numbers that matched its operands, the findings by layer, the skipped norms, the overridden findings, and the judgment items, each untagged sentence with a claim marker, listed and counted. With `since`, the summary and the report list the claims whose fingerprint changed, were added or were removed; every claim is still evaluated. A data file missing at the commit is the structural finding `dead_data_key` on each evidence entry naming it, and those entries are unresolved. It reports `stale_snapshot` as `paper_scan` does, and also when a committed snapshot's input hashes match but its claims or graph differ from this run's |
| `paper_compare` | Takes `paper_evaluate`'s inputs without `since`, plus `base`, the commit to compare from, required (any commit, branch or tag git resolves), and `base_paper`, the paper's repo path at `base` when it was renamed (by default `paper`); `commit` is the side compared to, by default the base branch's tip. It evaluates both sides from git exactly as `paper_evaluate` does and writes only `comparison.json` and `comparison.md` to `out`, by default `.tmb/paper-review/<the full commit id>/<the paper's repo path without its extension>/compare/<the base's full commit id>/`, so two bases never share a folder. The comparison holds both commits and papers; the claims added, removed, changed and unchanged, by id, sorted; for each changed claim the parts that differ, each before and after: its registry fields by name, the tagged sentences added and removed with their status, its operands' values, its defeaters' states, its sub-claims, its own verdict, its final verdict, its acceptance and its fingerprint; the claims whose final verdict or acceptance flipped, listed first in `comparison.md`; the argument graph's nodes and edges added and removed; and the findings that appeared or went away, matched by layer, type and subject. It returns the counts and the out folder. A side that cannot be read, such as no such commit or no paper or registry there, is refused naming the side and the commit, and nothing is written; a commit compared with itself shows no change, and the same input writes the same bytes |

`tmb paper` runs the same three tools as you, with the same inputs and the same out folder files, so a person or a CI job reviews a paper without an agent session:

| Command | Runs |
|---|---|
| `tmb paper scan <paper> [--repo <name>] [--commit <commit>] [--registry <path>] [--vocabulary <path>] [--out <folder>] [--json]` | `paper_scan` |
| `tmb paper evaluate <paper> [<scan's options>] [--since <folder>] [--json]` | `paper_evaluate` |
| `tmb paper compare <paper> --base <commit> [<scan's options>] [--base-paper <path>] [--json]` | `paper_compare` |
| `tmb paper snapshot <paper> [<scan's options>] [--json]` | `paper_evaluate`, then copies its `snapshot.json` into the working tree beside the paper as `<the paper's path without its extension>.review.json`, for you to commit; it never commits. It refuses when the working tree's paper, a file it includes, the registry or a data file differs from the commit's, naming them, since the snapshot would be stale once committed; when that path is a symlink, or it or a parent folder resolves outside the repo or inside its git folder; and when a file already there is not a snapshot of a known version, naming it. An existing snapshot is replaced |

It prints the counts and the out folder, or with `--json` the tool's summary. It exits 0 when nothing blocks; 1 when a scan or an evaluation has findings, an evaluation has a claim not accepted, or a comparison has a claim that flipped for the worse, from accepted or from supported; and 2 when the tool refuses the call or the command does not take it, printing why. `snapshot` exits 0 once it writes the file. A committed snapshot gone stale is a `stale_snapshot` finding, so a CI job running `tmb paper scan` or `evaluate` can require a current one.

## The record from the command line

The planner records work through tmb's tools: issues and notes, feature branches, tasks and pull requests. You read the same record yourself, and take the few steps that are yours, from the project folder or any folder below it, such as one repo of a workspace. The flows behind these commands are in [3_TASKS.md](../flows/3_TASKS.md), [3_WORKFLOW.md](../flows/3_WORKFLOW.md) and [3_GIT.md](../flows/3_GIT.md).

| Command | Does |
|---|---|
| `tmb issue list [--state open\|closed\|all] [--limit <n>] [--offset <n>]` | List the open issues, newest first, or the closed ones or all, one page at a time. When more remain, the last line says how many and the `--offset` that reads them. |
| `tmb issue show <id>` | Show an issue with its notes and decisions |
| `tmb issue publish <id> [--json]` | Publish a local issue to its repo's remote: `gh` creates it on the GitHub repository that origin names, with its title, body, labels and assignees, and its milestone when that milestone is on the remote, and the record keeps its address, so the syncer follows it from then on. Its type is never sent, since GitHub refuses a create whose type the repository does not define. It prints the address, or with `--json` the issue, and one line for each thing the issue on the remote lacks: a milestone left off, the type left off, and any label or assignee GitHub's answer does not show, such as an assignee it cannot assign. An issue is published once. The Human only, on a terminal: it asks you to type yes. |
| `tmb issue publish --note <id> [--json]` | Publish a note or a decision as a comment on its issue, once that issue is published: `gh` posts its body unchanged, and the record keeps the comment's address while the note stays a note and its text stands, whatever the comment on the remote becomes. It prints the comment's address, or with `--json` the discussion. A note is published once; a comment from the remote is there already. The Human only, on a terminal: it asks you to type yes. |
| `tmb search <query>` | Search issues, notes and decisions |
| `tmb history <id>` | Show every recorded change to an issue or note |
| `tmb sync` | Bring each repo's remote into the record now, without waiting two minutes since the last poll; another poll's claim or the remote's own wait still holds it back ([When the syncer runs](../architecture/TRAJECTORY.md#when-the-syncer-runs)). It prints one line per repo: changed or unchanged with its counts, held until when, or why it was not read; it exits 1 when a repo's remote could not be read, and 0 for an origin not on GitHub, which has nothing to sync. It takes no `--json`. |
| `tmb config` | Show the project's settings: host, base branch, branching strategy, checks and, in a multi-repo workspace, the repos, one per line. In a project where `tmb init` has not run, it says so. |
| `tmb feature list` | List the feature branches, each with the base branch and commit it was cut from, its state and the ids of its tasks. A branch whose pull request is open is checked on GitHub first, through `gh`: `merged` once the pull request merged, `closed` when it closed without a merge. An `approved` branch (a repo with no remote) shows as `merged` once the local base branch holds its work: merged, squashed or rebased onto it by hand. Its line says how to end it when tmb cannot see its merge. |
| `tmb task list [--state in_progress\|in_review\|approved\|failed\|done\|abandoned\|all]` | List the tasks in progress, or those in review, the approved ones (waiting for the Human's local merge in a repo with no remote), the failed ones, the done ones, each with the commit it closed at, the abandoned ones, or all |
| `tmb task brief <id>` | Show a task's kind, feature branch, spec, branch, worktree and the checks that run when it closes |
| `tmb feature brief <name>` | Show a feature branch's tip, its tasks, reviews and waivers |
| `tmb feature waive <name> --reason <text>` | Waive the review of a feature branch at its tip. The Human only, on a terminal: it asks you to type yes. |
| `tmb task waive <id> --reason <text>` | Waive the review of a task on its own branch (GitHub Flow, trunk-based) at its commit. The Human only, on a terminal: it asks you to type yes. |
| `tmb graph map\|find\|symbol\|scope\|concepts\|areas` | Look things up in the code graph ([Code graph lookups](#code-graph-lookups)) |
| `tmb index [--rebuild]` | Bring the code graph up to date, or build it again from nothing. It prints how many files could not be parsed and how many imports of the repo's own code link to no file |
| `tmb dashboard [--port <n>] [--project <dir>]` | Open the dashboard, a local web page over the record |

Add `--json` to any of them but `tmb sync` and `tmb dashboard` for JSON output. A change you make here is recorded as yours, and one made through the tools names the agent's role and host. To record an issue, ask the planner; to change one, add a note or a decision, or close or reopen it, use the dashboard or ask the planner, which is told of each change you make there. A task changes only through the planner and its agents ([PERMISSIONS.md](../architecture/PERMISSIONS.md#2-the-human-shares-the-planners-decisions-and-stays-out-of-its-agents-work)).

### Code graph lookups

The code graph comes from the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package; its [design](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) says how it is built and what each lookup answers.

`tmb graph` reads the project's files with their summaries (`map`), where a name lives (`find`), what calls it (`symbol`), a draft of a task's files (`scope`), the recorded concepts (`concepts`), and the project's areas with the files in no area (`areas`).

| Flag | Does |
|---|---|
| `--area <name>` | On `find` and `scope`: stay inside one area and the areas nested in it. An unknown area is refused with the list of areas |
| `--skip-area <name>` | On `find` and `scope`: leave an area out, such as `tests`. It can be repeated |
| `--task <id>` | Read as that task in progress sees the code; a done task's id reads its feature branch |
| `--feature <name>` | Read a feature branch at its tip, with the work already merged into it. Refused together with `--task` |
| `--repo <name>` | In a workspace of several repos: the repo whose graph to read. Left out, it is the repo whose folder the command runs in; in the workspace folder itself a lookup that names none is refused with the list of repos. A task or a feature branch reads its own repo |

`symbol` (the `code_graph_symbol` tool) lists, apart from the proven callers and calls, the may edges into and out of the symbol: `mayCallers` and `mayCallees`, shown as "may be called by" and "may call", each row labelled "may, 1 of N" with the rule that made it ([Edges on proof](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#edges-on-proof)).

With neither `--task` nor `--feature`, `scope` reads the repo's only open feature branch, and the base branch when several are open.

### Closing a task

A task's close goes through these steps, whoever closes it, and a refusal at any of them leaves the task in progress, the feature branch where it was and the worktree as it was. The design is in [3_WORKFLOW.md](../flows/3_WORKFLOW.md) and [3_GIT.md](../flows/3_GIT.md).

| Step | Refused when | tmb says |
|---|---|---|
| The commit | The worktree has uncommitted changes, or no commit past the point it was cut from | |
| The checks: the project's, then the task's own, one after another in the worktree, 10 minutes each | A check fails, or the task has no checks at all | The command, and the end of its output |
| The fast-forward merge: the feature branch moves to the task's commit. If another task was merged first, tmb rebases the task onto the new tip and runs every check again on the rebased commit | The rebase conflicts, a check fails, or a checkout of the feature branch has uncommitted changes | The conflicting paths, or the failing command |
| The push of the feature branch to `origin`, never forced | Never: a failed push does not reopen the task | Whether the push went through, failed with git's message, or was skipped because there is no `origin` |

- Every check run is recorded with its start, its end, each command's exit code and the end of its output.
- If the feature branch is checked out somewhere, tmb moves it there too.
- The done task records its kind, the review unit it was started under and the commit it merged.

What tmb does with a done task's worktree depends on what is left in it:

| Left in the worktree | tmb |
|---|---|
| Nothing | Removes the worktree and the branch. |
| Only files git ignores, such as build output | Removes both, and the close names the files it dropped. |
| Untracked files git does not ignore | Keeps both. The close names the files and the command that removes the worktree. |
| Changed or staged tracked files | Keeps both, and the close names the files. |
| A lock set by the host | Keeps both, and the close says so. |

- A file nobody ignored may be work that was not committed, so tmb never deletes it by itself.
- tmb tries a kept worktree again when the planner's session starts with no task in progress, and no task in review without a pull request yet (a task on its own branch waiting on its open pull request does not hold it back). It goes once its files are gone or ignored, or the lock is lifted.
- The main folder is never removed.
- Where a task opens its own pull request (GitHub Flow, trunk-based), the worktree follows the same rules and the branch is kept for the pull request.

**A failed task.** `task_close` with `failed` set to `environment_broken` or `spec_contradictory`, and `detail`, marks the task failed instead of closing it. No step above runs, and the worktree stays. The worker marks its own task; the planner any.

**Reopening a task.** `task_start` with `reopen` set to a task in review, failed or in progress, and `note`, moves it to `in_progress` on its branch, or keeps a task in progress there, and records why. `intent`, `files`, `criteria` and `checks` are optional there; any given replace the task's, and the old ones stay in its events. `issue_id`, `kind`, `feature`, `repo`, `replaces` and `doc` are refused: the task keeps its own. A missing worktree is added again from the branch; when the branch is gone too, the reopen is refused ([3_TASKS.md](../flows/3_TASKS.md#reopening-a-task)).

### What a docs task may change

A docs task's close is refused, naming each file, when its change touches a file whose type is not below. A type not listed counts as code, so a change to it goes in a code task.

| Kind | Types |
|---|---|
| Prose | `.md` `.markdown` `.txt` `.rst` `.adoc` |
| Data | `.json` `.yaml` `.yml` `.toml` `.csv` `.tsv` |
| Images | `.png` `.jpg` `.jpeg` `.gif` `.webp` `.svg` |
| Files with no extension | `LICENSE` `NOTICE` `AUTHORS` `CHANGELOG` `README` `COPYING` |

The extension is the file's last one and the name is matched without regard to case, so `guide.MD` and `License` are allowed. A data file can still change behaviour, such as a CI file or a setting; the reviewer catches that.

## Remove

```sh
cd /work/backend
tmb remove backend
```

**Run it inside the project, and name the project's home folder.** The home folder is where `tmb init` ran and the record lives; for a record in `/work/backend/.tmb` the name is `backend`. tmb finds the project from the folder you are in or one above it, and refuses a name that is not its home folder's, naming the project it found. It refuses a path, `.` and no name, with the usage. Outside any project it refuses.

It removes only what `tmb init` added:

- tmb's hooks, keeping your own hooks and settings.
- The agent files tmb wrote in `.claude/agents/`, keeping any you wrote.
- The tool server's entry and its enabled line.
- `.mcp.json` itself, only if init created that file and nothing else is left in it.
- git's pre-push hook, if tmb wrote it.

It keeps the record in `.tmb/`, because that is your data. It does not remove the `.gitignore` lines. It runs only on a terminal, once you type yes to a question that names the project's full home folder.

**`tmb purge <project-name>` also deletes the record, for good.** It does what `tmb remove` does for every host, then deletes `.tmb/`. Its question says the record cannot be recovered: the history of every issue, task and review goes with it. If the removal fails, the record is kept.

**Removing tmb from the machine** is Planned (trustmybot/tmb#498). Until then, delete the program from `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`) and its state folder ([Channels and updates](#channels-and-updates)).

## Tools

The agents work through tmb's tool server, registered as `tmb`. Each call is gated by the caller's role and its [permissions](#roles-and-their-permissions).

**A subagent role is offered only the tools its permissions allow.** Its agent file denies every tmb tool it can never call, read from the same permission table as the gate. Example: the worker keeps `task_brief`, `task_close` and the `code_graph_` lookups, and does not see `feature_pr` or `feature_review`. The planner is the session itself, so it sees every tool, and the gate still decides each call. Edge cases:
- A tool whose permission depends on its input, such as `settings_set`, stays listed when the role holds any permission it can need.
- A grant or revoke rewrites the agent files at once, through `team_role_change` or `tmb role grant` and `tmb role revoke`. A grant or revoke that changes nothing leaves them as they are.

**Each tool carries two MCP annotations.** `readOnlyHint` is true for a tool that only reads. A read that records bookkeeping still counts, such as a code graph lookup recording a miss. `openWorldHint` is true for a tool that may reach GitHub, git's remote or a model, such as `feature_pr`, `task_close` (it pushes) or `issue_get` (it waits on a poll of the remote's issues).

**A tool's name starts with the thing it acts on, in full words.** `issue_note` adds a note to an issue, and `code_graph_scope` reads the code graph. Edge cases:
- A tool that only reads still takes its object's prefix: `run_list` lists runs and changes nothing.
- Whether a tool reaches GitHub is not in its name, because a setting such as remote issue tracking can change it. Each tool's MCP annotations say it instead: `openWorldHint` for a tool that may reach GitHub, `readOnlyHint` for one that only reads.

| Prefix | Tools |
|---|---|
| `issue_` | `issue_create`, `issue_form_list`, `issue_get`, `issue_list`, `issue_update`, `issue_note`, `issue_search`, `issue_history` |
| `feature_` | `feature_start`, `feature_list`, `feature_brief`, `feature_update`, `feature_abandon`, `feature_review`, `feature_waive`, `feature_pr` |
| `task_` | `task_start`, `task_brief`, `task_list`, `task_close`, `task_abandon`, `task_review`, `task_waive`, `task_pr`, `task_history` |
| `run_` | `run_list` |
| `check_` | `check_dry_run` |
| `settings_` | `settings_get`, `settings_set`, `settings_questions`, `settings_answer` |
| `branching_strategy_` | `branching_strategy_scan` |
| `rules_` | `rules_scan`, `rules_merge` |
| `paper_` | `paper_scan`, `paper_evaluate`, `paper_compare` |
| `team_` | `team_role_list`, `team_role_create`, `team_role_change`, `team_role_delete` |
| `code_graph_` | `code_graph_map`, `code_graph_find`, `code_graph_symbol`, `code_graph_scope`, `code_graph_feedback`, `code_graph_area_list`, `code_graph_area_remove`, `code_graph_area_set`, `code_graph_concept_list`, `code_graph_concept_set`, `code_graph_database_list`, `code_graph_database_diagram`, `code_graph_database_remove`, `code_graph_database_set` |
| `skill_` | `skill_eval`, `skill_eval_report` |
| `feedback_` | `feedback_draft`, `feedback_send` |
| `doc` | `doc`, one tool whose `action` is `add`, `update`, `retire` or `list` |

**The design docs are one tool, `doc`.** Each doc says where a design lives (a path in the repo, a link outside it, or its text kept in the record) and what it is for. The planner and you add, update and retire them, through the action `doc.manage`; every role lists them, which is reading the record. `task_start` takes an optional `doc`, the id of a current doc the task implements, and the task's brief then shows that doc's id, title and location. Edge cases:
- A retired doc keeps its row and its location, so a new doc cannot take that location; update the retired one instead.
- `task_start` refuses a doc that is retired or not in the record.

**The issue tools carry an issue's fields.** `issue_create` and `issue_update` set its priority, type, labels and assignees, checked against the project's labels; `issue_update` also adds and removes links between issues; `issue_list` lists newest first or by priority. The rules are in [ISSUES.md](../architecture/ISSUES.md#how-fields-and-labels-are-applied). `issue_form_list` lists the project's GitHub issue forms with their fields, read from the base branch with git, and `issue_create` fills one in from its `form` and `fields`, so the planner drafts an issue by the same fields a person's web form asks ([One board, two authors](../architecture/ISSUES.md#one-board-two-authors)).

**Former names**, for reading older transcripts: `discussion_append` is `issue_note`; `search` and `history` are `issue_search` and `issue_history`; `review_record` is `feature_review`; `onboard_questions` and `onboard_answer` are `settings_questions` and `settings_answer`; `role_list` is `team_role_list`, and `role_create`, `role_change` and `role_delete` take the `team_` prefix; each `graph_` tool takes the `code_graph_` prefix, with `graph_area_upsert` and `graph_concept_upsert` now `code_graph_area_set` and `code_graph_concept_set`. The actions `graph.read` and `graph.write` are `code_graph.read` and `code_graph.write`, and `role.create` and `role.delete` are `team.role_create` and `team.role_delete`. A grant or revoke recorded under a former action name still applies.

Open, for the Human (trustmybot/tmb#566): whether `feature_pr` and `task_pr` keep "pr".

## Roles and their permissions

Each role holds the permissions in tmb's [permission table](../architecture/PERMISSIONS.md), changed by your grants and revokes. `tmb role grant worker task.abandon` lets the worker abandon its own task; `tmb role revoke worker task.abandon` takes it back. Waiving is never granted to a role: only you waive. Each change is recorded with who made it.

- The planner creates and deletes the project's own roles. A role with no permissions granted holds only reading the record and the code graph, and a grant to a role that does not exist is refused.
- Refused: granting `tmb.uninstall`, `project.remove`, `project.purge`, `project.freeze`, `issue.publish`, `extension.install` or `extension.remove`, which stay yours; revoking reading; changing your own permissions; a permission tmb does not have.
- The planner makes these changes too, through its tool, but never grants its own role a permission, nor one it does not hold. Those are yours, with `tmb role grant`.

## Steps only you may take

Some commands are rows of yours in the [permission table](../architecture/PERMISSIONS.md): `tmb feature waive`, `tmb task waive`, `tmb role grant`, `tmb role revoke`, `tmb issue publish`, with or without `--note`, `tmb skill install`, `tmb skill remove`, `tmb remove`, `tmb purge`, `tmb freeze` and `tmb unfreeze`. `tmb update` is not one. The planner may change the branching strategy through tmb's tools when you ask it to, but it never waives: tmb refuses an agent's waiver. The rule is in [ENGINE.md](../architecture/ENGINE.md#ways-into-the-engine).

- Each runs only on a terminal, and asks you to type yes first. Anything else changes nothing.
- Without a terminal, as in an agent's shell, it is refused, does nothing and records nothing.
- Changing the branching strategy is yours too, but no command sets it: you ask the planner, or edit `.tmb/config.toml`. The planner sets it by itself only where none is set.
