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
- Has the program download code-graph, which it needs, and put its command beside itself; a `code-graph` you installed is left alone. When that fails, it says why and which command completes the install ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)).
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

- **A project runs the program that initialised it.** Its hooks, its tool server and git's push hook call that program, so a project initialised with `tmb-dev` always runs dev. To move a project to another program, run that program's `init` in it. Codex is the exception: projects share one entry, and the last `init` in any of them sets the program Codex runs in all of them. A project that also uses Claude Code keeps its own program there, and `tmb doctor` says when the two differ ([ENGINE.md](../architecture/ENGINE.md#one-program-one-build-one-engine)).
- **A program refuses a project whose record a newer tmb has reshaped,** and names the program that did. Run that one there, or update this program with its `update` command; a program pinned to one release names the installer command instead. A session still on an older build when a newer one reshapes the record writes nothing, and its call runs again on the installed build ([1_INSTALL.md](../flows/1_INSTALL.md#hot-update)).
- **A `tmb` whose version names dev or rc keeps following that channel.** The installer points it out when it installs the channel's own name.

| Command | Does |
|---|---|
| `tmb update` | Look for a newer build now and install it at once. It names each session still on an old build by its folder, title and start time, and why. It also brings the newest code-graph this program takes, names the one in use and each newer one it refused, with the reason, and puts the `code-graph` command back when it is missing or damaged ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)) |
| `tmb-dev botob install` | Install the newest BoToB at `~/.local/bin/btb`, or have the one there update itself. On macOS only, and it takes no version. After an install or update it names another `btb` that a shell finds first. In a project's folder it then asks for [your approval](../flows/1_INSTALL.md#authorize-botob-for-a-project). See [BoToB: one program for every project](../flows/1_INSTALL.md#botob-one-program-for-every-project) |
| `tmb update --check` | Download and verify a newer build and keep it for the next run, without installing it. It also says when a newer code-graph is there |
| `tmb update mode` | Show what tmb does by itself about a newer build on this machine, and the build that waits, if any |
| `tmb update mode auto`, `notify` or `off` | Set it: `auto` installs a newer build at once, `notify` keeps it and has the planner tell you once, `off` never looks. You can ask the planner to set it ([1_INSTALL.md](../flows/1_INSTALL.md#an-open-session-looks-for-updates)) |
| `tmb code-graph install [<version>]` | Install the code-graph release you name, such as `0.1.0-rc.2`, older or newer than the one in use, or the newest this program takes when you name none. A running session moves to it at its next fresh tool list or tool call. A named one, the one in use included, stays until a release newer than all that were out when you chose it ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)) |
| `tmb --version` | Print the program's name, its version, the source commit it was built from and the channel it follows. A dev build's version is `X.Y.Z-dev.<n>.gh<PR>`: `<n>` counts the commits since the last stable release and `<PR>` is the pull request that brought in the build's commit |

Each program keeps itself up to date on its own channel ([1_INSTALL.md](../flows/1_INSTALL.md) has the steps):

- **A look while a session is open and in use,** at most every 2 minutes on dev and every hour on rc and stable, for the whole machine. A newer build is downloaded in the background, checked against the published checksums and, in the default mode, installed at once. With no network tmb runs the version it has.
- **An update is hot.** Every tmb call runs the installed build at once, and a running session's engine moves to it at its next fresh tool list or tool call, whatever tasks and runs are open. Older fronts may need a tool call to move. The next tool result reports the move and names any tool changes, after which the front can replace itself when the session is quiet. The conversation stays open. If the move fails, follow the notice to restart the tool server in the host. If the host still shows older tool definitions, follow the host-specific recovery steps in [Hot update](../flows/1_INSTALL.md#hot-update).
- **Old builds go by themselves.** Each install deletes the ones no running session uses; [`tmb doctor`](#check-this-machine-and-project) deletes what is left on your yes.
- **Each project catches up by itself.** Its record is upgraded the first time tmb opens it, after a copy of it is made ([1_INSTALL.md](../flows/1_INSTALL.md#the-record-follows-the-program)). The files `tmb init` wrote are refreshed at the next session start, the session says so in one line, and they apply from the session after. If a refresh fails, the session goes on and the line names `tmb init`. A project whose wiring calls another channel's program is left alone.
- **`TMB_NO_UPDATE=1` turns updates off,** those of code-graph included, but not `tmb code-graph install`, and the [daily price copy](../architecture/TRAJECTORY.md#prices-are-copied-once-a-day). A tmb run from source does neither by itself.
- **Each program has a state folder of its own name,** such as `~/.local/state/tmb-dev` (`$XDG_STATE_HOME/tmb-dev` when that is set; Windows: `%LOCALAPPDATA%\tmb-dev`), so one never swaps another.

## Set up a project

In the project's root folder:

```sh
tmb init
```

Init shows how to start each host. For Claude Code as the planner:

```
tmb is set up for Claude Code.

Start here
  1. Run `claude` in this folder.
  2. Trust the folder, if it asks.
  3. Send `@bro`.

Log: .tmb/init.log
```

| Command | Does | Asks questions |
|---|---|---|
| `tmb init` | Prepares the project: creates its record, wires the host, adds git's push hook and indexes the code graph. It waits for no graph: a current one it leaves alone, and those missing or behind one background process builds, which can take minutes for a first graph ([When init builds the code graph](../flows/2_ONBOARD.md#when-init-builds-the-code-graph)). It fills unset role preferences from [the user’s host settings or the adapter’s recommendation](../architecture/CONFIG.md#the-default-models). | None |
| `tmb remove <project-name>` | Undoes what `tmb init` added ([Remove](#remove)). | Yes, a typed yes |
| `tmb purge <project-name>` | Does what remove does, then deletes the record for good ([Remove](#remove)). | Yes, a typed yes |
| `tmb uninstall` | Removes this program from the machine, with its state folder, its kept builds, the `code-graph` command it installed and, when it runs this program, the Codex entry all projects share; projects keep tmb's files in them and their record ([Remove tmb from the machine](#remove-tmb-from-the-machine)). | Yes, a typed yes |
| `tmb role list` | Lists each role's permissions in this project. A role the project changed is marked, a granted permission with `+` and a revoked one with `-` ([Roles and their permissions](#roles-and-their-permissions)). | None |
| `tmb role quota claude-code` | Reads status line JSON from stdin and records account-bound subscription usage. See [subscription launches](../architecture/ADAPTERS.md#subscription-launches) for opt-in setup. | None |
| `tmb role start <role> <start line> [<instructions>...] [--host <id>] [--review <standard\|deep>] [--model <model>] [--effort <effort>] [--server <url>] [--billing api] [--max-usd <amount>] [--provider openrouter] [--served-by <company>] [--quantization <name>]`, or `--review panel --host <id>` for a reviewer | Runs a role on the host that `--host` or `role_hosts` names for it, records what that host reports, prints its final answer and exits with its exit code. `--host <id>` names a host set up in the project for that start alone, winning over `role_hosts` and writing no setting, on the user's word. `--model <model>` and `--effort <effort>`, together or either alone, run the role on that model of the host's own and at that effort for that start alone, winning over `role_models` and writing no setting ([ADAPTERS.md](../architecture/ADAPTERS.md#one-start-on-a-model-of-its-own)); when the role has a `range`, they must lie within it. A pair the host is known not to take is refused, and tmb says when the host ran another model than the full id tmb handed it. With `--server <url>`, `--model` is required and names a model of that local model server. `--billing api` pays for that start alone from the user's own API key, in `TMB_ANTHROPIC_API_KEY` for Claude Code and `TMB_OPENAI_API_KEY` for Codex, on the user's word, and `--max-usd <amount>` is the most it may spend, $5 when nothing names it, and never above the role's own limit when it has a `range`; on Codex the project must hold the model's prices ([ADAPTERS.md](../architecture/ADAPTERS.md#a-role-on-the-users-own-api-key)). `--provider openrouter` runs that start alone on the user's own OpenRouter key, from `TMB_OPENROUTER_API_KEY`, else on macOS from the Keychain item `tmb-adapter-openrouter`. `--model` is then OpenRouter's full ID, `maker/model`, and is required unless the role's pair is on OpenRouter; `--max-usd` counts what OpenRouter reports that each request really cost. `--served-by <company>` and `--quantization <name>` ask for one serving company or one quantization, on Claude Code alone ([ADAPTERS.md](../architecture/ADAPTERS.md#on-openrouter)). With [Quota Balancer](../architecture/CONFIG.md#quota_balancer), subscription checks apply even to pinned starts and resumes. With balancing enabled, each unpinned worker or reviewer dispatch and retry chooses the host with the highest minimum percentage points/hour until reset. The command reports the decision time, limiting window, rate and resets on stderr. Otherwise starts need a host from `--host` or `role_hosts`. Otherwise the planner runs it as its brief gives it; for a role the project created, what it is to do follows the start line as further arguments, a lone `-` among them standing for what standard input holds. `--review panel --host <id>` starts a reviewer of an open [panel review](../flows/3_WORKFLOW.md#panel-review) on that host, for the report or the answer it owes |
| `tmb role start <role> --resume <question> [--max-usd <amount>]` | Continues a role that asked a question with `question_ask`, once `question_answer` saved the answer: its next turn in the same conversation, on the host, model, folder and billing of the run that asked, as a run of its own. `--max-usd` sets another limit for this start on the API, never above the role's own when it has a `range`. Refused, before the host starts, for a question with no answer or one continued already, and where the conversation cannot go on, naming what to do instead. A start whose role asks prints the question and exits 0 ([ADAPTERS.md](../architecture/ADAPTERS.md#a-role-that-asks-a-question)) | None |
| `tmb role start planner --host <id> --server <url> --model <name> [--effort <effort>] [<first words>...]` | Opens an interactive planner session on a local model server in the project folder (Claude Code or Codex), with optional first words as its opening prompt. Every role started from that session runs on the session's server, with no credentials sent, and its record holds the server's model, provider `local` and no price. A role whose own `role_models` pair names another local server runs there instead, and one with a `range` runs on its hosted models. To fit a 64k window, the session leaves out built-in tools outside the host's core set (`Read`, `Edit`, `Write`, `Bash` and `Skill` on Claude Code) and other MCP servers on Claude Code. Of tmb's own tools outside the planner's short list (such as `settings_set`, `doc`, `task_list`, `code_search` and most `code_graph_*` tools) it leaves out only the definitions: the planner reaches each one its role may use by name with `tool_call`. On Codex it runs with `approval_policy="on-request"` in `workspace-write`, so starting a role asks once to escalate past Codex's sandbox, which blocks the network and cannot hold a second Codex ([ADAPTERS.md](../architecture/ADAPTERS.md#the-planner-on-a-local-model)) | None |
| `tmb role grant <role> <permission>`, `tmb role revoke <role> <permission>` | Gives a role a permission, or takes one away ([Roles and their permissions](#roles-and-their-permissions)). | Yes, a typed yes |
| `tmb freeze --reason <text>` | Freezes all work in the project: every agent start whose role the host names (a worker's, a reviewer's, a created role's), `task_start` and `task_close` are refused, each naming who froze, when and why, until `tmb unfreeze` ([Steps only you may take](#steps-only-you-may-take)). | Yes, a typed yes |
| `tmb unfreeze` | Lifts the freeze, so the work goes on ([Steps only you may take](#steps-only-you-may-take)). | Yes, a typed yes |
| `tmb skill list` | Lists the project and published skills installed, each with its source and the roles it is attached to ([4_EXTENDING.md](../flows/4_EXTENDING.md#skills)). | None |
| `tmb skill vet --from <git url> [--path <folder>] [--ref <ref>]` | Reads a published skill from git without installing it: its tier, its commit, its files and the tools it asks for, and the draft command pinned to that commit. It keeps no files: make the draft and read it there ([4_EXTENDING.md](../flows/4_EXTENDING.md#a-published-skill-from-git)). | None |
| `tmb skill draft --from <git url> [--path <folder>] --commit <sha>` | Copies a published skill at that commit into `.tmb/skills/<name>`, which no host reads and git does not show, for the planner to fit before you install it. Records nothing. Refused when a draft of that name, or the origin file of one whose folder is gone, is there already, when the fetch fails, and for what a vet refuses ([4_EXTENDING.md](../flows/4_EXTENDING.md#one-way-in-draft-check-approve-place)). | None |
| `tmb skill draft <name>` | Copies an installed skill's approved files into `.tmb/skills/<name>`, a published one's with its origin, so you or the planner change them there and you install it again. Records nothing. Refused when a draft of that name is there already, and when no copy has the approved files, naming what settles it ([4_EXTENDING.md](../flows/4_EXTENDING.md#one-way-in-draft-check-approve-place)). | None |
| `tmb skill install <name> --role <role> [--role <role>...]` | Checks the skill's draft in `.tmb/skills/<name>`, copies it into the skill folder of every host set up, attaches it to the roles and deletes the draft; a published skill's copies are kept out of git. With no draft, it replaces an installed skill's roles, and an edit made to one copy is approved and copied to the others; a skill that only a host's folder holds is installed from there. Refused, naming every fault, when the skill check fails, and with one of tmb's own skills, copies that disagree, an edited copy in a draft's way, a folder tmb does not hold, a name another source holds, no `--role`, or a role the project does not have. `--from` is refused and names the draft command. A refused or failed install leaves nothing behind and keeps the draft. Before the yes, it names each folder and the hosts that read it, where the files come from, the origin, the roles and the last evaluation's scores; when any of these but the scores changed before you typed yes, it installs nothing, and you run it again. When it cannot show them, as when the check fails or a file cannot be read, it says why and asks nothing. | Yes, a typed yes |
| `tmb skill restore` | Copies each installed skill into the skill folders that lack it, as after you add a host. It copies only files you approved, changes no folder that is there, and names what it could not copy with what settles it; it exits 1 when it left any ([4_EXTENDING.md](../flows/4_EXTENDING.md#skills)). | None |
| `tmb skill remove <name>` | Deletes each copy tmb holds and marks the skill removed; for a project skill you commit the deletion, and a published skill's lines leave `.git/info/exclude`. A copy edited since you approved it, and a folder tmb does not hold, are kept and named with the command that deletes them. Before the yes, it names each folder it deletes and each it keeps, with the hosts that read it; when one changed before you typed yes, it removes nothing. A skill an older tmb installed with no hash of its files is deleted as it is, which those lines say; when the hosts' folders hold different files, none is deleted. A skill that is not installed is refused with no question. A failed delete marks the skill broken and says so. | Yes, a typed yes |

At the first session the planner fills the settings init left empty ([Onboarding by itself](#onboarding-by-itself)). To set a value yourself, ask the planner, or edit `.tmb/config.toml` ([CONFIG.md](../architecture/CONFIG.md)).

Each role's model preference can name a family such as `opus` and an optional effort. Use `range` to give the least and the most the role may run on; every model between them is allowed. See [role model configuration](../architecture/CONFIG.md#role_models).

### init

`tmb init` asks nothing and never waits for input, on a terminal or not.

- **It detects supported hosts.** With none installed, init stops before making changes. See the [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session) for each host.
- **In a linked git worktree outside its project's folder there is nothing to set up.** It says that the folder is a linked worktree whose project it already uses, naming the main checkout, changes nothing and exits 0. Every other command there already acts on that project. In a repo whose project sits in a subfolder, this holds in that subfolder of the worktree and below it.
- **It configures all installed supported hosts by default** and records each role in `host_roles`, and a default model for the worker and the reviewer in `role_models` where a host has none ([CONFIG.md](../architecture/CONFIG.md#the-default-models)). Existing settings are kept.
- **It takes three flags:**

  | Flag | Does |
  |---|---|
  | `--host <id>` | The host to wire. One host per run. |
  | `--add-push-gate` | Adds tmb's one line first in a pre-push hook another tool owns. Without it tmb leaves that hook alone, the log names the line to add, and the push gate is off in that repo. |
  | `--role <planner\|reviewer>` | The role this host's main agent takes in the project. Without it, a host keeps its stored role, and a new one is the planner. |
- **It shows only the steps to start each host set up in the project,** one block per host, and whether some things are left, which the planner settles at the first session. What it did, the settings, how the empty ones get filled and each problem are in `.tmb/init.log`, written anew at each run ([2_ONBOARD.md](../flows/2_ONBOARD.md#init-shows-little-and-leaves-the-rest-to-the-planner)). The heading and the commands are coloured as in [Help and mistyped commands](#help-and-mistyped-commands).
- **It fails only when no planner could read its prompt,** such as with no supported host or a record it cannot open. Any other failure is in the log, and the planner's session start names it with its fix.
- **It sets a host up again when its wiring is not where this tmb puts it.** Example: a project an earlier tmb wired for Codex in its own `.codex/` files. A plain `tmb init` moves that wiring to your own Codex folder; the refresh after an update never does.
- **When you explicitly select a host again, init refreshes its managed files** and takes out what this version no longer uses: tmb's role files for roles that no longer exist, and tmb's hooks under an event they no longer use. Your own entries stay.
- **It keeps a tmb file you edited, and then exits 1.** It writes everything else, and `.tmb/init-conflicts.log` names each such file, one line for each host it belongs to, so a skill two hosts share has two: its path, whether this version still ships it, and how to settle it. Delete the file and run `tmb init --host <host>` again (a plain `tmb init` skips a host already set up) to take tmb's version back, or delete tmb's marker line to keep it as yours; tmb then never touches it. The screen names that log, which the planner reads and asks you about. The session start names the files too, while the log holds any. With no such file, init exits 0 and deletes the log ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).

### One repo or a workspace of several

The folder you run `tmb init` in decides the project's shape ([One record, one or several repos](../flows/3_GIT.md#multi-repo-workspaces)):

| The folder | The project |
|---|---|
| Is a git work tree, or inside one | One repo, the folder itself, named `.` |
| Is in no git work tree and holds no git repo | One repo: init runs `git init` in it and says so, before it writes anything, so `.git/info/exclude` gets init's lines on the first run. A folder that held nothing also gets an empty first commit, under your git identity; one with files gets none, and init says you make the first commit ([A repo with no commit](../flows/2_ONBOARD.md#a-repo-with-no-commit)) |
| Is not a git work tree but holds git repos | A workspace: its repos share one record in that folder |

In a workspace init also:

- Finds the repos up to two folders down and stores them in the `repos` setting, each with the base branch its own git points at and the checks that the repo or its CI names and whose tool is on the machine. It records each top-level folder that is not a repo as `{"git": false}`, and leaves it alone. Its log has a line for each repo or folder it added, with where a base branch came from and which checks it found and did not store, with why, and for each one it dropped because it is gone. A repo's policy set before is kept. A repo folder renamed or moved inside the workspace is the same repo when its first commit is that of exactly one repo gone from the scan: the log says `Renamed repo <old> to <new>: the same first commit <short sha>.` in place of the drop and add lines, the repo keeps its record and its policy moves to the new name. A new folder that matches several gone repos is added, and init names the ones that matched; a second clone of a repo still there is always a new repo.
- Writes git's pre-push hook into each repo that is not exempt, and `tmb remove` deletes each. The hook is shared by every worktree of that repo, so a session already working there meets the gate at its next push.
- Has each repo's code graph built from its own base branch, in the background.

**A record that names no repos, in a folder that holds several.** Run `tmb init` there again: it finds and stores them as above. Until then a lookup of the code graph is refused and names the repos it found, and no push is gated. `tmb doctor` and the planner's session start say that the gate is off.

A project of one repo whose folder later becomes a workspace keeps its tasks. `tmb init` run again gives each task that names no repo the one its branch or its pull request shows, and says how many it gave and left, and each one given. Proofs that name different repos give none. The task's runs and checks follow it. A task nothing points to keeps no repo, and `tmb doctor` lists it.

Each repo's policy is set by the planner, or in `.tmb/config.toml` under `repos`, such as `repos."apps/web".base_branch = "main"`. The fields are in [CONFIG.md](../architecture/CONFIG.md#the-repos-policy).

- The planner sets a repo's policy with `settings_set` and `repos`. A repo it names keeps no part of its old policy. Repos it does not name keep theirs.
- `base_branch`, `checks` and `shared_folders` are not used in a multi-repo workspace: each repo has its own in `repos`, and `settings_set` refuses them.
- The planner names the repo when it starts a feature branch or a task; with several repos, one that names none is refused with the list.

### Onboarding by itself

When a planner's session starts and the base branch or the checks is empty, the session start lists them with what tmb found, and the planner fills them before other work, following its onboarding skill ([2_ONBOARD.md](../flows/2_ONBOARD.md)):

- **It applies the base branch and the checks it recommends** and shows them. It tells you it changes a value when you ask, and that `.tmb/config.toml` holds them all. In an unattended run it names each value it applied.
- **It sets without asking the account, issue sync, under participating whose mentions count, and the issue lists**, each while it is unset, and tells you what it set. The models stay the defaults `tmb init` stored. In an unattended run it leaves these unset.
- **It asks you only [what has no good or sure value](../flows/2_ONBOARD.md#what-setup-may-ask)**, such as which of several logins is yours or whether tmb may add its line to another tool's pre-push hook, in at most two groups of four questions, with the host's question UI: cards by AskUserQuestion in Claude Code, by `ask_question` in Antigravity and by `request_user_input_async` in Codex, with no change to your Codex settings. A session whose tool is missing, refused or cancelled, or in Codex gets no reply in 5 minutes, gets them as numbered text. So does a set in Codex with a question to pick several of.

| Tool | Does |
|---|---|
| `settings_questions` | tmb's values for the unset settings, which take no question: [the account](../flows/2_ONBOARD.md#the-account-is-ghs-login), [issue sync](../flows/2_ONBOARD.md#issue-sync-starts-at-all-activity), [whose mentions count](../flows/2_ONBOARD.md#whose-mentions-count), [the issue lists](../flows/2_ONBOARD.md#the-issue-lists-follow-the-project), the base branch and the checks. And the [ranked questions](../flows/2_ONBOARD.md#what-setup-may-ask) the planner may ask; called with the ids it picks, `ask`, it lays them out for the host. The ids `role_model:worker` and `role_model:reviewer` ask for [another model](../flows/2_ONBOARD.md#models-on-request), which it never lists |
| `settings_answer` | Stores each answer its question takes, names each one it refuses with why, and says what to ask again or next. With none to store it is an error. After a yes to [the push hook's question](../flows/2_ONBOARD.md#the-push-hooks-question), `push_gate` says for each repo whether the gate is on now. An answer is an option's label or its value, [read against the question as the session last showed it](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way); [a number counts only from the numbered text](../architecture/COMMAND_PLAN.md#6-answers-come-back-together-applied-all-or-none) |
| `settings_get`, `settings_set` | Read the settings and what tmb found; set one, the planner's alone |

With several sessions at work, you can give one an area in your own words, such as "you own Dashboard". The planner records it with `settings_set` as `session_areas`, a list of labels such as `["area/dashboard"]`; it replaces that session's list, and `[]` gives the areas up. That session's start then lists those areas' open issues first, and the conversation keeps them through a compaction, a resume, a restart, a `/clear` and an edited message. A forked chat is a new conversation and owns none. It is refused for a label no list holds and no issue carries, and in an unattended run. `settings_get` shows `session_areas` when the session owns some.

The checks tmb finds in a repo, to suggest. It runs none of them while it looks:

| Where it looks | What it suggests |
|---|---|
| `package.json` | The scripts `lint`, `typecheck`, `test` and `check`, and those such as `lint:boundaries`, `test:lint` and `format:check`, run with bun, npm, pnpm or yarn as the nearest lockfile shows. Never one that writes, watches or releases, or needs a browser, a container or a login, by its name or by what it runs. |
| The CI: `.github/workflows` and `.gitlab-ci.yml` | The steps that run on a pull request, when the step is one line that starts with a known check tool or such a script, and holds no expression, variable, secret or redirect. A job with services is left out. |
| The language's project file | Its usual commands. Rust: `cargo test`, `cargo fmt --check`, `cargo clippy`. Go: `go test ./...`, `gofmt -l .` in a form that fails when it lists a file, `go vet ./...`. Python: `pytest`, and `ruff check`, `ruff format --check` or `mypy` when the project's config names the tool. One whose tool the CI already runs in that folder is left out. |

- **Subfolders.** Project files count up to three folders down, when git tracks them. Folders of test data or others' code, such as `fixtures`, `examples` and `vendor`, do not. The command runs in its folder: `cd rust && cargo test`. A Cargo or JavaScript workspace is suggested at its root only.
- **Details.** `settings_get` lists the commands in `detected.checks` and, in `detected.check_details`, says of each where it comes from (`from`), whether the repo or its CI names it (`proven`) and, when its tool is not on the PATH, the tool and how to install it (`missing`). `detected.check_notes` names the CI tmb did not read, and says when more than 20 commands were found and the rest left out.

The base branch it suggests is the one origin names as its default, else the current branch, else `main`. To name a role's model to the planner, or its local server: [2_ONBOARD.md](../flows/2_ONBOARD.md#models-at-setup).

### Settings

The keys, and where they are kept, are in [CONFIG.md](../architecture/CONFIG.md). Init's log holds the settings in force, and `tmb config` shows them later.

Four of them say what issues and pull requests carry, each set for every repo and, in a workspace, per repo: `labels` (the label list), `types` (the issue types), `fields` (the issue fields and their values) and `required` (what a new issue and pull request must carry; nothing while unset). Set them only in your own words to the planner, or in the file ([CONFIG.md](../architecture/CONFIG.md#repo-defaults)).

The following example shows what `tmb init` writes for Claude Code. Other [host adapters](../architecture/ADAPTERS.md) use their own files.

- Creates the project's record, `.tmb/trajectory.db`, which holds issues, notes and decisions.
- Registers tmb's tool server as `tmb`, keeping any other servers: in a git repo in your private Claude Code config, so nothing shows in the repo, and in a workspace folder that is no repo in its own `.mcp.json` ([where Claude Code finds it](../architecture/ADAPTERS.md#where-claude-code-finds-the-tool-server)).
- Adds eleven hooks to `.claude/settings.local.json`, the project settings file that is yours alone, and keeps everything else in that file:
  - Two SessionStart hooks start each session. `tmb hook session-start-role` gives the role this host was set up with, the planner unless you chose the reviewer. `tmb hook session-start` gives the open work from the record. They are two because Claude Code caps the text one hook may add.
  - A PreToolUse hook runs `tmb hook pre-tool-use` before Claude Code starts a subagent, or reads a task's brief or closes a task through tmb's tools. It also runs before `change_claim`, which it denies to a subagent. tmb judges no file write and reads no shell command.
  - A PostToolUseFailure hook runs `tmb hook post-tool-use-failure` when a subagent start fails after tmb allowed it, for example when Claude Code cannot make the worker's worktree. tmb ends the run that start opened, as stopped.
  - A SubagentStop hook runs `tmb hook subagent-stop` when a subagent ends.
  - A UserPromptSubmit hook runs `tmb hook user-prompt-submit` when you send the main agent a message. It adds what changed outside the chat since the planner was last told: issues, pull requests, their comments and failed checks, whether you changed them on the dashboard or the sync brought them in from GitHub. A post from GitHub is named with who wrote it and their role, or as the project's account's, and one by an account outside the project comes without its title or text ([ISSUES.md](../architecture/ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it)). It prints nothing when there are none.
  - A SessionEnd hook runs `tmb hook session-end` when the session ends.
  - Two hooks give a main chat [its name in BoToB](../flows/1_INSTALL.md#claude-code-chats-register-by-themselves): `tmb hook botob-enroll` at SessionStart, and `tmb hook botob-enroll-prompt` at UserPromptSubmit when the start could not. They add nothing to the chat.
  - A UserPromptSubmit hook runs `tmb hook botob-posts`, which brings [the unread posts of the chat's BoToB groups](../architecture/COMMUNICATION.md#group-posts-come-with-the-next-prompt). It prints nothing while BoToB has nothing to give.
  - A Stop hook runs `tmb hook stop` when the main agent's turn ends. It ends the run its session claimed, if any.
- Lists the project's shared folders under `worktree.symlinkDirectories` in `.claude/settings.local.json`, beside your own entries, so every worktree Claude Code makes links them; tmb's onboarding and `settings_set` keep the list current, and `tmb remove` takes only tmb's entries away.
- Writes two agent files in `.claude/agents/`, marked as tmb's: `worker.md`, the worker that carries out one task, and `reviewer.md`, the reviewer that judges a finished change. The reviewer gets no tool that edits files, and keeps its shell to run checks. Both get tmb's tools.
- Writes tmb's own skills in `.claude/skills/`, one folder each, marked as tmb's. A role loads one when its trigger fires.
- Never overwrites an agent file in `.claude/agents/` that tmb did not write, nor one of its own that you edited since tmb wrote it.
- In a git work tree, keeps what it writes out of git with lines in the repo's `.git/info/exclude`, and never edits `.gitignore`: `.tmb/`, `.claude/settings.local.json`, and each agent file and skill folder of tmb's. It says so in one line per host. With `tmb_files = "shared"` in `.tmb/config.toml`, the agent files and skill folders get no line, and lines added earlier are taken out, so git shows them; the rest stay hidden, and going back to `private` names any of them git tracks with the `git rm --cached` command that stops tracking them, which tmb never runs ([CONFIG.md](../architecture/CONFIG.md#tmb_files)). A path git already ignores or tracks gets no line, and nothing else in `.claude/` does, so a file you add there still shows in `git status`. A project an earlier tmb set up, whose lines are in `.gitignore`, gets the missing ones in `.git/info/exclude` the next time tmb refreshes its files, and its `.gitignore` stays as it is.
- In a git work tree, writes git's pre-push hook, so every push asks tmb first, and tmb refuses only an unreviewed push to the base branch; in a multi-repo workspace, one in each repo tmb works in. A pre-push hook that is not tmb's is left alone, and init's log names the line to add to it.
- Has the code graph of the base branch built in the background, once it has a commit; in a multi-repo workspace, each repo's from its own base branch.

Run again with the same tmb and the folder unchanged, init changes no file but its log and records nothing.

Once the project is set up:

- tmb records each subagent start and subagent end that the hooks report.
- tmb refuses subagent starts, saying why, while it cannot read the record or the record was made by a newer tmb. A record file that is there but empty counts as one it cannot read.
- tmb lets a worker start only when its start prompt names a task in progress as `task_id=<id>` and that task's worktree exists. It records the worker's run from its start to its end.
- When tmb allows an action it says nothing, so Claude Code still asks you for permission as it would without tmb.

## Unattended runs

When no one can answer during a run, such as in CI, a scheduled job or an agent test, start it with `TMB_UNATTENDED=1` set, for example `TMB_UNATTENDED=1 claude -p "<prompt>"`. Only the value `1` turns this on. The rules are in [ENGINE.md](../architecture/ENGINE.md).

- **The planner applies its defaults and names each one it used.** A recommended answer counts as the answer: the planner records it on the issue as a note marked as its own assumption, with origin, scope and reason, never as your decision, and goes on to start the feature branch and its first task. It stops only when no default is safe, and says why.
- **The unattended mode itself is not stored,** so your next session is a normal one. tmb allows and refuses actions exactly as in a normal session.

## Help and mistyped commands

`tmb --help` lists the commands in four groups, one line each. `tmb help <command>` and `tmb <command> --help` give that command's detail, and the same works one level down, as in `tmb feature waive --help`. The commands only a host, git or tmb itself calls are left out; `tmb help --all` lists them last.

A command that asks you questions, today `tmb doctor --fix`, takes `--plan`. It changes nothing and prints, as JSON, what the command would do and the questions it needs answered. In a session the planner reads the same plan with `command_plan`, asks you with cards or numbered text, and applies your answers with `command_apply`. The format is in [COMMAND_PLAN.md](../architecture/COMMAND_PLAN.md#the-plan-document).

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
| `tmb doctor --fix` | Runs fixes that delete nothing without asking, then lists the remaining fixes it can do and asks once, `[y/N]`. Without a terminal it changes nothing and says that the planner can ask when any fix needs confirmation, while still running fixes that delete nothing when no other fix needs a yes. |
| `tmb doctor --fix --plan` | Changes nothing and prints, as JSON, the fixes that need no yes, the question on the others and a fingerprint. |
| `tmb doctor --fix --apply <fix>` | Applies the fixes that need no yes and each one named, with no question; `--apply` repeats, once per fix, by its value in the plan. `--apply none` names none. With the plan's `--fingerprint <value>`, nothing is applied once the state moved. |

| On this machine | Fix |
|---|---|
| The program: its name, version, channel, where it is installed, and whether it is the one on the PATH | The install step |
| Old builds kept on disk, each with its version, its size and the sessions that use it | Deletes each one no running session uses, on your yes. One a session uses is never offered |
| The update mode, and the last look for an update with its outcome, reason and time; a downloaded update that has not applied, and why, with how far behind the installed build is, in builds and in days. Failures are a warning once they last a day | `tmb update` |
| Entries of sessions whose process ended | Removes them, on your yes |
| Running dashboards on another build than the installed one, each with its project, address and build: about to move, or [why it stays](../flows/1_INSTALL.md#a-running-dashboard-moves-by-itself), which is a warning | Shown only: the line gives the command that starts it again on its port |
| Files an update left when it stopped half-way | Removes them, on your yes |
| Other channels' programs installed side by side, each with its version | Shown only |
| The [`code-graph` command](../flows/1_INSTALL.md#the-code-graph-command) tmb brings: in place, missing or damaged, or another tmb program's or your own; whether its version was chosen by name; a newer one this tmb refused, with the reason; and a different one your PATH finds first, with its version when its path names one | Puts back a missing or damaged one. Another program's or your own is shown only |
| The state folder can be read and written | The step that gives you access |

| In this project | Fix |
|---|---|
| The record: readable, its shape's version, and which program wrote it | Repairs a damaged record on your yes, keeping the damaged file beside it; for a newer shape, the program to use |
| The host files and git's pre-push hook match what this tmb wires | `tmb init`, with `--host <host>` for a host's files. Init leaves alone a file that is not tmb's or that you edited: to use tmb's version, move or delete the file first, or for a skill its whole folder; to keep yours, do nothing |
| Each host runs the program the project is tied to; Codex may not, as projects share its entry | `init` with the program you want, which sets Codex's for every project on that entry |
| A project folder that is not a git repo and holds repos the record does not name: the push gate is off there, the repos are not set and no code graph can be built | `tmb init`, run again in the project folder |
| The program the project is tied to, and any running session that keeps it on an older build | Shown only |
| Empty settings | Ask the planner, or edit `.tmb/config.toml` |
| Runs past their role's usual time, each with a judgment and its figures ([TRAJECTORY.md](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)), check runs with a start and no end, except a done or abandoned task's and one followed by a later check run of the task that ended ([the rule](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)), sessions with no end that their host does not show active, and open code tasks no agent run is on | Shown only: the planner decides |
| Worktrees and branches of done and abandoned tasks still on disk | Removes each on your yes, by the same rules as closing a task: a worktree with work nobody committed stays |
| A repo with [no code graph yet](../flows/2_ONBOARD.md#until-the-first-graph-is-there): that it is being built for the first time, or that nothing builds it, with the reason its last build failed | `tmb init`, run again, starts the build in the background |
| The code graph behind its base branch, built by an older indexer, or with files not parsed | The next lookup brings it up to date; a file not parsed is parsed again when its content changes, or by Rebuild from scratch on the dashboard's Code Graph page. When a newer code-graph built the graph, update or restart instead, unless the one in use was chosen by name or took the place of a newer one: the next lookup then rebuilds it |
| A [graph file an earlier tmb kept](../architecture/ENGINE.md#where-a-repos-code-graph-lives) under `.tmb/`, with its size: which of its areas, concepts, databases and misses the repo's graph lacks or holds with another text, or why it cannot be read | tmb never deletes it. When nothing is lacking or different, which is information and no warning, the line gives the command that deletes it and its side files |
| A language built without its tool, or whose tool is gone since ([which languages count](../architecture/ENGINE.md#a-graph-that-is-incomplete-says-so)): the language, its code files, the cost. A language with little of the code is listed as information | `tmb tools install` or the language's own toolchain, after which the next lookup rebuilds the graph; for a tool that could not run, what the reason says, then Re-index on the dashboard's Code Graph page |
| A code graph whose layer's note names something on this machine or in the repo that you can change, such as a copy of a language tool that was passed over, or packages not installed: the finding names the repo and quotes those parts of the note. A part that only informs, such as a language with no language tool, is no finding | Act on the note, such as installing the project's dependencies, then Re-index on the dashboard's Code Graph page |
| GitHub's CLI, `gh`, installed and signed in. It is optional: without it tmb syncs no issues and files no feedback itself, and the workflow runs without it, so a missing or signed-out `gh` is a note, never a warning | Shown only: the line says how to install it or sign in |
| For a repo that follows Feature branch with a GitHub origin, the guards only GitHub can enforce on its base, read from branch protection and the rulesets: a pull request with an approval or the `tmb/review` status check, so nothing merges by hand; `tmb/review` required, so a push made with `--no-verify` cannot merge without tmb's pass; and no direct push. On a base with a merge queue, also each required check whose GitHub Actions job does not run on `merge_group`, and `tmb/review` when no job reports it there, when that job runs on any other event, or when the rule takes it from one app only, and a repo that does not allow auto-merge, where `gh pr merge` cannot queue ([3_GIT.md](../flows/3_GIT.md#with-a-merge-queue)). With gh missing or signed out, GitHub offline, or an answer of 403 or 404, it says it could not check and why | Shown only: each finding names the setting to turn on in GitHub's Settings > Branches, Rulesets or General, or the workflow file and what to add. tmb never changes either, and a missing guard is a warning, never a failure |
| Other records in a folder above the project or below it | Shown only |
| Work that went around tmb: since the record was made, the commits on each base branch that are not the record's own, as a count, a share and the newest one's date, and pull requests merged with no task where `gh` is signed in. A commit is the record's own when it, or a branch it merged, is a task's commit or a feature branch's, or it names a pull request of a task or feature branch in the record. With no GitHub to ask it counts with git alone and says so; it reads at most 5000 commits per repo and says when it stopped | Shown only: a push typed by hand stays allowed |
| Runs that ended in the last 30 days with no cost or no duration, and main sessions that ended with no cost, counted by reason. A run whose agent never started is left out. Older ones never warn: they are one figure in the details | Shown only |
| With an installed `tmb-dev` on macOS: whether tmb can use [the shared BoToB](../flows/1_INSTALL.md#botob-one-program-for-every-project) now, whether a shell finds [another `btb`](../flows/1_INSTALL.md#botob-one-program-for-every-project) first on the PATH, what its last install or update came to, [what an older tmb left of it](../flows/1_INSTALL.md#what-an-older-tmb-left), a writer lock left by a crash, whether tmb keeps to [one data folder](../flows/1_INSTALL.md#one-botob-folder-for-each-state-folder), whether you [approved BoToB for the project](../flows/1_INSTALL.md#authorize-botob-for-a-project), which its Codex chats need, and which open Claude Code main chats are [not registered](../flows/1_INSTALL.md#claude-code-chats-register-by-themselves) yet, with what registers them. On Linux and Windows one line says that BoToB is not available yet | Shown only: each line names the command or what to correct |
| With an installed `tmb-dev` on macOS, once BoToB has a group or sent a Codex chat a notice: what keeps [the unread posts of its groups](../architecture/COMMUNICATION.md#group-posts-come-with-the-next-prompt), and on Codex the text of waiting BoToB messages, from a chat. That is an open Claude Code or Codex main chat opened in another folder than the project's own; a shared BoToB without `group_unread`; a Codex hooks file, the shared one or the project's own, without the hook for group posts, told with the host files; and, when Codex is wired here, the events of tmb's hooks that Codex says you have not trusted, or not since they changed, and whether you turned off the hook for group posts. Nothing is printed when none holds, and nothing about trust when Codex does not answer in 3 seconds | Shown only: open a new chat in the project's own folder, `tmb update`, `tmb init --host codex`, or the command that opens Codex and what to choose there |
| While [`wake_from`](../architecture/CONFIG.md#wake_from) names a login: whether the session listener runs, when the comments were last read, whether tmb's BoToB credential is on disk, how many of the open sessions BoToB can wake and why it cannot wake each other one, [what became of the last 5 wakes](../architecture/COMMUNICATION.md#a-comments-wake-may-go-through-botob) of the last 7 days, how many comments of those days that may wake were sent to no session, and a listed login that is also the project's account, whose comments wake nobody. In a project of several repositories each wake names its own, and one last seen waiting that tmb no longer looks up, such as one whose session closed, is uncertain. On macOS it needs a look, while a planner is open, when [this tmb can wake none](../architecture/COMMUNICATION.md#a-comments-wake-may-go-through-botob): it is not an installed `tmb-dev`, though one that serves the project may still wake them, its credential is missing, not usable or could not be checked, or no open planner has a usable name. Nothing is printed while `wake_from` is empty | Shown only |
| Your changes to GitHub's issues that waited more than a day for GitHub or for your answer, or whose issue is gone from GitHub: the field, the issue, since when and what each waits for; nothing is printed otherwise | `tmb sync pending` |
| Edits somebody else made on GitHub of your own texts that waited more than a day for your answer: which text of which issue or pull request, by whom and since when; nothing is printed otherwise | `tmb sync pending` |
| Issues, notes and decisions queued for GitHub that were refused or waited more than a day: the issue, since when and why; nothing is printed otherwise | `tmb sync pending` |
| Runs that ended in the last 30 days whose amount is more than 2% from the cost their host itself reported, which shows a wrong count of tokens or a wrong price: how many, and the largest difference. A run with tokens that have no price is not compared; nothing is printed otherwise | Shown only |
| Token prices last copied over 7 days ago, or never after a failed try, and why; nothing is printed otherwise | `tmb sync prices` |
| Tasks that name no repo in a multi-repo workspace, made before the project became one | `tmb init` again |
| The size of the record, its file with the `-wal` file. Past 500 MB it is a warning that names what fills it: the three largest of the change log, the full-text search and the other tables, each with its indexes, its size and its share; the kinds of entry that take most of the change log; the free space in the file, and the `-wal` file, each when it is a fifth of the size or more; and the copies of the record beside it, which are yours to delete: every other file whose name starts with `trajectory.`. Only `tmb doctor` shows it: the quick checks leave it out, as you cannot make a record smaller | Shown only: the record works at any size, and nothing in it may be deleted |
| Worktrees of the project's repos, wherever they sit, that the host's files do not wire, so a session there runs without tmb's hooks, its tool server or both: a count and the first few. A repo's main folder and a task's worktree are left out | Shown only |

- **It never deletes without your yes**, and never touches a file tmb did not write.
- **It runs with a broken record.** Every check that does not need the record still runs, and the ones that do say why they were skipped. A record an older tmb wrote is upgraded by the next tmb command, not by doctor.
- **A check that fails by itself looks like tmb's own bug.** Its line says so and names `tmb feedback`, which can put that error in a report.
- **The planner's session start names what doctor finds**, in one line: "N things need a look: `tmb doctor` (checked <time>)". The count is from the last run of the quick checks, which use git and not GitHub: a process of its own runs them after a session start, and `tmb doctor` runs them again, so what you fixed is no longer counted. What the start reads itself comes first: that the push gate is off, when the record names none of the repos in a folder of repos; that updates have failed for a day; and a newer code-graph this tmb refused, with the reason. It says nothing when there is nothing to say.

## Report a bug in tmb

When tmb itself goes wrong, a bug report can reach tmb's maintainers as a public issue on `trustmybot/tmb`, from the account `gh` is signed in as, or from yours when you submit the bug form yourself. Before a report is published, you read it whole and say what to do with it.

| Command | Does |
|---|---|
| `tmb feedback [<text>]` | Drafts a report, shows it whole and asks one question before sending: send a new report, add it to a matching one, or send nothing. Enter, or anything but a clear pick, sends nothing. `<text>` says what you were doing; without it tmb asks. The report includes the last error tmb gave on this machine in the past 24 hours. With signed-in `gh`, the command searches GitHub for duplicates using the cleaned first error line. |
| `tmb feedback on` and `off` | Turns the feedback program on or off. |
| `tmb feedback status` | Shows whether the program is on, and why. |

- **On or off only decides whether the planner offers a report.** With the program on, the planner may draft one when tmb breaks, and shows it to you first. `tmb feedback` works either way.
- **The program is on by default, on every channel.** You are not asked to join, as each report needs your yes anyway ([1_INSTALL.md](../flows/1_INSTALL.md#bug-reports)). `tmb init` says in one line, at each run, that it is on and how to turn it off. What a report holds is said once per program and machine: at the end of `tmb init` on a terminal, else at the planner's first session. An off you set stays.
- **The setting is yours, not the project's.** It is kept once per machine for each channel's program.
- **How a report is sent.** With GitHub's CLI signed in, tmb files the issue after your answer and prints its link. Otherwise it opens the repo's bug form in your browser, filled in, and you press submit there; with no browser it prints the link. A report too long for a link is saved to a file, and the form asks you to attach it.
- **Without a terminal** the draft is only saved to a file, and nothing is sent.
- **What a report holds.** tmb's version, channel and program name, your OS, your agent program and its version, the command that failed, the error and tmb's own stack, the kinds of the last ten events in the record, and your sentence on what you were doing.
- **What it never holds.** Source code, file contents, prompts, an agent's messages or environment variables. Your home folder is written as `~` and the project's folder as `<project>`, and values that look like tokens or passwords are removed. That cleaning is best effort, which is why you read every report.
- `tmb feedback` takes no flags but `--help`; any other flag exits with code 2.

| Variable | Does |
|---|---|
| `TMB_NO_FEEDBACK=1` | Turns the program off, whatever the setting says. Only `1` or `true` counts. |
| `DO_NOT_TRACK=1` | The same. |
| `TMB_FEEDBACK_REPO=owner/name` | Sends reports to another repo, to try the two routes on a fork. |

The planner has two tools for this, `feedback_draft` and `feedback_send`. Both are available to the planner while the program is on. `feedback_draft` gives the publication question as a card or as numbered text. `feedback_send` requires your answer to that question. Numeric answers work with numbered text. Session drafts use the built-in form and check the project record for matches. When you request or authorize a GitHub duplicate lookup, `feedback_draft` can send a public-safe error excerpt in `github_query` to GitHub through signed-in `gh`. In an [unattended run](#unattended-runs) a draft is kept as a file and no report is sent.

## How the planner explains

| Command | Does |
|---|---|
| `tmb explain adaptive`, `plain` or `technical` | Sets how the planner explains technical work to you. |
| `tmb explain` | Shows the style, and whether it is the default. |

- **`adaptive` is the default.** The planner matches your own wording. `plain` leads with the outcome in everyday words and defines any term it needs on first use. `technical` uses the field's precise terms with no glossing.
- **It changes only the planner's replies to you.** Docs, specs, issues, decisions and the planner's messages to workers and the reviewer keep precise field terms in every style, and a worker's or the reviewer's prompt never carries it.
- **The setting is yours, not the project's.** It is kept once per machine for each channel's program, beside the feedback program's setting ([CONFIG.md](../architecture/CONFIG.md#kept-per-machine-not-in-the-record)).
- Any other value exits with code 2 and names the allowed ones.

## Find a skill

`skill_search` uses `record.read`. Pass a skill name or up to 256 characters describing the work in `query`. For example, `{"query":"check documentation against implementation"}` asks for likely matches. An exact name comes first. `limit` defaults to 5 and accepts 1 through 10.

Each entry in `matches` gives the skill's `name`, a short `description` and the absolute `path` to its local `SKILL.md`. Search uses words from the installed name and description. It covers TMB's built-in skills and project skills attached to the calling role on Codex, Claude Code and Antigravity. It skips missing or unreadable copies. An empty result means no match in that scope. Searching runs no skill and grants no permissions.

## Evaluate a skill

The planner evaluates a skill you or it wrote with two tools, both its alone (`skill.eval`). `skill_eval` checks the skill's folder, a draft's in `.tmb/skills/` included, against the [Agent Skills specification](https://agentskills.io/specification) and starts a run of the cases in its `evals/` folder, each once with the skill and once without it, in a throwaway copy of your base branch with tmb set up; it returns a run id at once. In a workspace the copy holds each repo's base branch and the root's own files: those git tracks there, or, where it tracks none, the text files of at most 1 MB. `skill_eval_report` reads the run: still running, with how many cases there are (`case_count`) and the scores of each case that ended both with and without the skill (`cases`); done, with every case's score in both arms and the difference; or failed, with the error and the cases that did end with scores. `report_path` is a page that links to each case's report. The report stays on your machine under `.tmb/skill-evals/`. Only Claude Code is covered so far; on another host both tools refuse. How it works: [SKILLS_EVAL.md](../prompt-engineering/SKILLS_EVAL.md).

## Scan the docs' rules

The doc-review audit reads the docs, prompts and skills for claims that disagree. Its automated part is two tools, both the planner's alone (`checks.dry-run`), neither writing outside its out folder:

| Tool | Does |
|---|---|
| `rules_scan` | Reads the pages at one commit through git, never the working tree: by default every tracked `.md` file but `CHANGELOG*`, at the base branch's tip. Its inputs, all optional, are `repo` (the repo's workspace name, needed only in a workspace of several repos), `commit`, `paths` (globs), `vocabulary`, `examples` (globs) and `out`. On a page `examples` matches, by default `prompts/**`, `**/SKILL.md`, `**/ROLE.md` and `**/references/**`, backticked paths are examples by rule, so only its markdown links are checked. It writes to `out`, by default `.tmb/doc-review/<the commit's first 8 characters>/`: `lines.jsonl`, every non-blank line with its kinds and keys; `mechanical.jsonl`, one finding per defect with every site (a retired name still used, a link or backticked path missing at the commit, unless its line is marked Planned or git ignores the path, as a generated file, a backticked tool name tmb does not serve, a Planned mark on an issue closed by the commit's time, a count its list or table misses, where only a count that introduces one is checked and a bullet starting with a count, such as "Two hooks", counts as that many); `tables/<key>.jsonl`, the claims of each key on two pages or more, each claim in one table; `decisions.jsonl`, the decisions and notes on the issues the pages cite, made by the commit's time; and `summary.json`, which it also returns. It changes nothing else, refuses an `out` that is the repo itself, resolves outside it or lies in its git folder, and the same input writes the same bytes |
| `rules_merge` | Joins the findings in a `rules_scan` out folder, its inputs, both optional, `repo` (the repo's workspace name, needed only in a workspace of several repos) and `out`, by default the base branch tip's. It reads `mechanical.jsonl`, each finding becoming one with the id `mech:<type>:<subject>`, and every `findings/*.jsonl` the audit's judgment agents wrote, one row `{id, check, kind, sites, keys, text}` per finding, `kind` being `fix` or `question` and each site `{page, line}`. It refuses a row missing a field, naming its file and line, an id two rows share, and an `out` that is the repo itself, resolves outside it or lies in its git folder. It writes `items.jsonl`, where findings sharing a site, the same page and line, are one item keeping every finding whole, and `merge-summary.json`, which it also returns: the findings in, the items out, how many merged, and `everyIdOnce`, true when every id is in exactly one item. The same folder writes the same bytes |

The vocabulary is a committed markdown table headed `| key | aliases | retired |`, one key per row, its aliases and retired names separated by commas. Each maps to its key, case-insensitively and as whole words, so the pages that name one thing differently share one table. The vocabulary file is left out of the pages scanned.

## Review a paper's claims

A research paper's claims are checked against its committed data by two tools, both the planner's alone (`checks.dry-run`), neither writing outside its out folder and neither calling a model. How the review decides: [PAPER_REVIEW.md](../architecture/PAPER_REVIEW.md).

| Tool | Does |
|---|---|
| `paper_scan` | Reads the paper at one commit through git, never the working tree. Its input `paper`, the Markdown file's repo path, is required; the rest are optional: `repo` (the repo's workspace name, needed only in a workspace of several repos), `commit` (by default the base branch's tip), `registry` (the claim registry, by default `claims.json` in the paper's folder), `vocabulary` (as `rules_scan`'s) and `out`. It runs the structural layer, the reporting guidelines over the document and the argument graph, and the rules scan's missing paths, wrong counts and, with a vocabulary, retired names on the paper's lines. It writes to `out`, by default `.tmb/paper-review/<the commit's first 8 characters>/`: `argument-graph.json`, `findings.jsonl`, one finding per row with its layer, type, subject, detail and lines, and `summary.json`, which it also returns. A paper or registry missing at the commit is refused by its path; a registry that does not parse is a finding. It refuses an `out` that is the repo itself, resolves outside it or lies in its git folder, and the same input writes the same bytes |
| `paper_evaluate` | Takes `paper_scan`'s inputs and `since`, the out folder of an earlier `paper_evaluate`. It does `paper_scan`'s work, then tests each claim on the data files its registry's evidence queries name, read at the commit relative to the paper, propagates the verdicts up the argument graph and runs the reporting guidelines over verdicts. Beside `paper_scan`'s files it writes `verdicts.json`, each claim's final verdict, reason chain, matched numbers and fingerprint, a SHA-256 of its registry entry, tagged sentences, operand values and sub-claims' fingerprints, and `report.md`: the counts, each claim's verdict (supported and accepted, supported but not accepted, refuted or untested) with its reason chain and the written numbers that matched its operands, the findings by layer, the skipped reporting guidelines, the overridden findings, and the judgment items, each untagged sentence with a claim marker, listed and counted. With `since`, the summary and the report list the claims whose fingerprint changed, were added or were removed; every claim is still evaluated. A data file missing at the commit is refused by its path |

## The record from the command line

The planner records work through tmb's tools: issues and notes, feature branches, tasks and pull requests. You read the same record yourself, and take the few steps that are yours, from the project folder or any folder below it, such as one repo of a workspace. The flows behind these commands are in [3_TASKS.md](../flows/3_TASKS.md), [3_WORKFLOW.md](../flows/3_WORKFLOW.md) and [3_GIT.md](../flows/3_GIT.md).

| Command | Does |
|---|---|
| `tmb issue list [--state open\|closed\|all] [--limit <n>] [--offset <n>] [--repo <name>] [--milestone <title>]` | List the open issues, newest first, or the closed ones or all, one page at a time. When more remain, the last line says how many and the `--offset` that reads them. `--repo` keeps the issues of one repo, by its workspace name; `--milestone` keeps those in the milestone of that title, of that repo with `--repo`. |
| `tmb issue show <id>` | Show an issue with its notes and decisions, or a pull request the record holds with its reviews and comments |
| `tmb search <words> [--area <name>] [--type concept\|area\|code\|issue] [--limit <n>] [--repo <name>]` | Search by a topic or a question: up to three concepts and up to three areas, each kind ranked by itself, then code, then issues, notes, decisions and pull request reviews, each group under its heading. `--area` keeps to one area and those nested in it, and leaves issues out; when no concept or area there matches, it names up to three of each from outside. Concepts come first, unless only an area is named exactly as the query. An area and a concept are found by their everyday search words too, which are not shown. `--type` searches one of the four. `--limit` is the most concepts, the most areas and the most of each other group. In a workspace, code is searched in the repo you are in, or the one `--repo` names. While a repo's code graph is not built, has an older schema or cannot be read, a search with neither filter still shows issues and says why code was not searched. Before it brings a graph that is behind up to date, it says so on stderr. When the graph is incomplete, its warning goes to stderr, or with `--json` into `warning`. When a newer tmb or code-graph wrote the graph, this tmb leaves it as it is, so its answers may be behind until tmb is updated: a notice says so on stderr, or with `--json` in `newerReader`. `--json` gives one object with `topics`, `code` and `issues`, each left out when not searched. |
| `tmb index [<repo>] [--commits <range> [--done] \| --new] [--area <name>]` | Bring a repo's code graph up to date and list the areas and concepts those commits, or with `--new` the ones not compared yet, made outdated, and the code files they added with no concept; with `--done`, remember the commits as compared ([Updating areas and concepts](#updating-areas-and-concepts)) |
| `tmb history <id>` | Show every recorded change to an issue, task or note |
| `tmb session list` | List the open planner sessions, on every host: each one's address, its host, whether it is at work or idle, and the name its host shows. A session with no address gets one now. A matching [planner binding](../architecture/COMMUNICATION.md#an-optional-name-in-botob) adds the session's BoToB name, which `btb send` takes, and the last verification time (`botob.name` and `botob.verified_at` in JSON). A missing timestamp means no matching verification is recorded. Listing sessions does not check live delivery |
| `tmb session rename <address> <new address>` | Give a planner session, open or closed, another address: one word of at most 32 characters. One that another session has is refused, naming who has it. The user only, on a terminal: it asks you to type yes. |
| `tmb sync` | Bring each repo's remote into the record now, without waiting two minutes since the last poll; another poll's claim or the remote's own wait still holds it back ([When the syncer runs](../architecture/COMMUNICATION.md#when-the-syncer-runs)). It prints one line per repo: changed or unchanged with its counts, held until when, or why it was not read. It ends with how many posts were refused and how many still wait, when there are any. One more line names a repo whose `sync` has no effect on what is read, as another repo [decides for its remote](../architecture/TRAJECTORY.md#repos-on-one-remote). It exits 1 when a repo's remote could not be read, and 0 for an origin not on GitHub, which has nothing to sync. It takes no `--json`. |
| `tmb sync pending [--json]` | List the edits somebody else made on GitHub of your own texts, with both texts and who edited each when, and on a terminal ask about each: keep yours, take GitHub's, or decide later. The question says whether [yours replaces the text on GitHub](../architecture/TRAJECTORY.md#a-text-the-user-kept-is-put-back-on-the-remote) or stays in tmb alone; one you kept is listed with why it is not on GitHub yet. Then list the [outcomes somebody else ticked](../architecture/TRAJECTORY.md#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation) that keep an issue from closing, and on a terminal ask whether they are met. Then list the issues, notes and decisions queued for GitHub that wait or were refused, each with why, and ask nothing about them. Then list your changes to GitHub's issues that GitHub did not take ([why one waits](../architecture/TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept)): the issue and its link, the field, your value and GitHub's, since when and why; a state goes with its status, as one change. On a terminal it asks about each. For one in conflict: keep yours, keep GitHub's, or decide later; when GitHub's value changed again, it shows the new one and asks again. For one that waits for GitHub, or whose issue is gone: take it back or not. With `--json`, or with no terminal, it only lists and changes nothing, and leaves out a stranger's title and text, and your edit of either, so an agent can read the list and never answer. It exits 1 when an answer could not be carried out. |
| `tmb sync prices` | Copy what is new in the published token prices into the record now, even with `TMB_NO_UPDATE=1`; tmb does it by itself [once a day](../architecture/TRAJECTORY.md#prices-are-copied-once-a-day), and once a model is first used. An amount is worked out when it is read, so the new prices also apply to usage the record already holds. It prints how many rows and exchange days it added, or why it copied no prices, and only then exits 1. |
| `tmb sync backfill [<kind>] [--author <login>]... [--dry-run\|--decline]` | Fill past data the record lacks, for the repo of the folder you run it in and the items your own account wrote, and those of each `--author`. None starts by itself: the planner asks you first ([the rule](../architecture/TRAJECTORY.md#a-backfill-runs-only-on-the-users-yes)). With no kind, it lists each with what it owes and costs. `github-fields` reads the commit ids, size, merge state, reviews and review threads of held pull requests, and the pin, linked branches and duplicate of held issues. `pull-request-links` links held pull requests to every task whose commit they hold, and those with no link to the task or feature branch their head commit or head branch names, with zero requests. It prints how many are linked by tmb, by commit and by branch name, those linked before included, how many are ambiguous, how many stay unlinked, and how many commit lists `github-fields` has yet to read; run again, it prints the same. `change-accounts` reads the newest timeline items of held issues and pull requests, and names the login that made each change held with none. `list-fields` fills the author and the description of held pull requests, and the other fields a list gives of items held from before the record kept them ([what it fills](../architecture/TRAJECTORY.md#a-backfill-runs-only-on-the-users-yes)). While `sync` takes no pull requests `pull-request-links` says so and changes nothing ([the rule](../architecture/TRAJECTORY.md#a-pull-request-is-linked-to-its-work-by-evidence)). `--dry-run` says what it would do, and sends and writes nothing; `--decline` keeps your no until more is owed. After a rate limit it sends nothing before the time GitHub named, and says so. `github-fields`, `change-accounts` and `list-fields` print how many items they read, left and still owe, and exit 1 when stopped before the end. |
| `tmb config` | Show the project's settings: host roles, base branch, checks, the label list, the issue types, issue fields and required metadata when set, and, in a multi-repo workspace, the repos, one per line. In a project where `tmb init` has not run, it says so. |
| `tmb feature list [--repo <name>]` | List the feature branches, or with `--repo` those cut in one repo, each with the base branch and commit it was cut from, its state and the titles of its tasks. A branch with a pull request is `merged` once the syncer read that it merged, `closed` once it read that it closed without a merge. An `approved` branch (a repo with no remote) shows as `merged` once the local base branch holds its work: merged, squashed or rebased onto it by hand. A reviewed branch with no pull request in the record shows as `merged` once the base branch holds its work ([Merge gate](../flows/3_WORKFLOW.md#merge-gate)). Its line says how to end it when tmb cannot see its merge. |
| `tmb task list [--state in_progress\|in_review\|approved\|failed\|done\|abandoned\|all] [--repo <name>]` | List the tasks in progress, or those in review, the approved ones (waiting for the user's local merge in a repo with no remote), the failed ones, the done ones, each with the commit it closed at, the abandoned ones, or all; `--repo` keeps those cut in one repo |
| `tmb task brief <id>` | Show a task's kind, feature branch, spec with each criterion's mark, branch, worktree and the checks that run when it closes |
| `tmb feature order` | Show the open feature branches in the order to integrate them, one block per repo and base branch: each line gives the position, the name and `ready`, or `not ready` with each reason (not reviewed at its tip, review failed, stale review on an older commit, the base moved since the review, a branch it waits on, an unverified prerequisite, a cycle). The next candidate is marked `->`, and a closing line says that remote checks and branch protection are not read, so GitHub's own mergeability still decides. It only reads: it fetches nothing, refreshes no pull request, queues and merges nothing and writes nothing to the record. The planner reads the same order with `feature_list` and `order: true` ([Feature branch integration order](../architecture/ISSUES.md)). |
| `tmb feature brief <name>` | Show a feature branch's tip, its tasks, reviews and waivers |
| `tmb feature waive <name> --reason <text>` | Waive the review of a feature branch at its tip. The user only, on a terminal: it asks you to type yes. |
| `tmb dashboard [--port <n>] [--project <dir>]` | Open the dashboard, a local web page over the record |

Use `tmb issue list --json` or `tmb task list --json` to get the record IDs for `tmb issue show <id>`, `tmb task brief <id>` or `tmb history <id>`. When titles repeat, use the IDs to choose the record. For a GitHub issue or pull request, `tmb issue show` also accepts `owner/repo#N`.

Add `--json` to any of them but `tmb sync`, `tmb sync prices`, `tmb sync backfill` and `tmb dashboard` for JSON output; `tmb index` prints [one JSON object per line](#the-lines-of-tmb-index---json). A change you make here is recorded as yours, and one made through the tools names the agent's role and host. To put local issues, notes or decisions on GitHub, name them in the setting [`sync.issues.push`](../architecture/CONFIG.md#sync): each one written from then on is posted at the next sync under the account `gh` is signed in as, and an older issue only when you edit it, with its whole text. An `@name` in it notifies that person. Otherwise an agent or you create it there with whatever GitHub tool is at hand, and the syncer brings it into the record. To record an issue, in a milestone its repo has or a new one, to change one, to add a note or a decision, or to close or reopen it, use the dashboard or ask the planner, which is told of each change you make there. On the dashboard you can also pin up to three rows per repo on the Issues, Tasks and Runs & Gates lists; pinned rows stay above the list, and pins are kept in the record, never on GitHub. The token chart in the Cost section of Insights adds up main session and run usage, cache tokens included. Repo and effort filters exclude main session usage because sessions name neither. Its Live page, at `#/live`, shows the work in progress now, and each session's card says the folder the session was launched in, then its repos: "Whole workspace" for the workspace folder, or "Folder shop/web". In a project of one repo the project folder goes unsaid, and only a folder below it is named. A session whose folder the record does not have shows its repos alone, or "No repo". Its Milestones page, at `#/milestones`, lists each milestone with its open and closed issues and its percent complete, and changes none. Its Trace page, at `#/trace/<kind>/<id>`, opens from the Trace link of an issue, a task, a pull request or a decision and follows that change: its goal, decisions, work and what still waits, and from a decision also [what rests on it](../architecture/TRAJECTORY.md#what-rests-on-a-decision). It changes nothing. Its Labels page, at `#/labels`, shows the label list in force by group, says whether it is tmb's default or the project's own, and saves your edits to the `labels` setting ([CONFIG.md](../architecture/CONFIG.md#the-labels-list)), never to GitHub. Its Sync card, at `#/sync`, sets what tmb sends to GitHub, `sync.issues.push`, asks you before a save that starts posting or drops what waits, and lists the posts that wait or were refused, each with its reason. The Issues page's Manage button opens these lists and the issue types as four cards in one drawer: Milestones, Labels, Types and Sync. Its Code Graph page indexes a repo's code graph with Index or Re-index, rebuilds it with Rebuild from scratch, or indexes every repo with Index all repos: run in the project folder while the dashboard keeps answering. That run installs the pinned tool of each detected language the machine has no copy of, unless installs are off in `tools.json`; a lookup never does, and a tool server [does it by itself as it starts](../architecture/ENGINE.md#a-missing-tool-is-installed-without-a-command). A task changes only through the planner and its agents ([PERMISSIONS.md](../architecture/PERMISSIONS.md#2-the-user-shares-the-planners-decisions-and-stays-out-of-its-agents-work)).

### Code graph lookups

The code graph comes from the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package; its [design](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) says how it is built and what each lookup answers.

To look code up yourself, run the `code-graph` command in the repo; `code-graph --help` lists its commands. tmb [installs it](../flows/1_INSTALL.md#the-code-graph-command). Agents use tmb's `code_graph_*` tools.

Unlike the agents' tools, the command cannot read the code as a task or a feature branch sees it. It also reads the graph as tmb last brought it up to date, and says when that is behind HEAD.

### Updating areas and concepts

**`tmb index [<repo>]` brings one repo's code graph up to date. With `--commits` or `--new` it lists the areas and concepts that commits made outdated, and the code files they added that no concept covers, for the planner to settle. It starts no agent and writes no area or concept.** A lookup brings the graph up to date by itself, but never says what a commit made outdated.

- **`--commits <commit>`** compares what one commit changed, such as the merge of a pull request. **`--commits <old>..<new>`** compares a range, such as the one `git pull` prints. The end may be older than the newest base commit, but must be on the base branch.
- **`--new`**, in place of `--commits`, compares the base commits that are left: from the first one not compared yet for the area of `--area`, or for any area without it, to the newest. With none left it says so and exits 0.
- **`--done`**, with the same `--commits` and `--area` as the listing, says that what was listed is settled. It remembers those commits as compared, and lists and builds nothing. It takes no `--new`, as commits may have come since the list was made.
- **What it lists.** Each entry comes with its reason and the changed files behind it:
  - **Marked by the graph:** code, a design page or every file it names is gone, or an area's size moved by more than a quarter, and the commits touched what it names.
  - **Changed in place:** the commits changed lines inside a function or a file the concept is anchored to. Its text may still be true. When the concept was written again after the last of these commits to touch each changed file, the reason says so with the time, as in `written again since, at 2026-12-27 07:19 UTC: check that it covers this change`: its writer may have seen only a later change.
- **New files with no concept.** A list of its own names each code file the commits added that no concept is anchored to, by the file or a symbol in it, at its path now. The planner writes a concept for each that does something of its own. Left out are a file the commits only renamed, one deleted since, the built-in `tests` area, files that are not code, such as prompts and CI workflows, and code that holds only re-exports, types and constants. That is judged by what the graph holds of the file, not by its name, `.d.ts` files aside: one with a function, a method with a body or a call at its top level outside a constant's value is named, and so is a code file the graph sees nothing in, such as a PowerShell script. An older file with no concept is not named.
- **What it counts only.** Entries the graph marked before these commits, and with `--area` the entries and new files of other areas. Files in no area do not count.
- **What tmb remembers.** The base branch's first-parent commits in a range count as compared for the area of `--area` and those nested in it, or for all areas without it, once `--done` says so. A run that lists entries or new files is not remembered, and ends with the `--done` command to run; one that lists neither is remembered by itself, also when it counts those of other areas. A forgotten `--done` only lists the same commits again. A range that starts inside a merged branch does not count that branch's merge, as it leaves out part of what the merge brought in; when it holds no other base commit, `--done` refuses it, so a run that lists something for it ends without the command and says why.
- **A long list.** Above 50 entries and new files the run says that they can be worked off in parts: a shorter `--commits` range each, with its own `--done`.
- **What a session start says.** A planner's session start names, for each repo, how many base commits were not compared yet for which areas, and the `--new` command that compares them; with none left it says nothing. When the text is cut to a host's budget and the line with it, a short line gives the most left for any area of each repo. Counting first starts at the last base commit older than a day, or at the first commit of a younger branch. The first session start or `--commits` or `--new` run stores that start, with nothing marked as compared, so no commit drops off the count as days pass. When the base branch loses the commit counted from, as after a rewrite or while it holds a local commit for a time, counting goes on from the newest first-parent base commit in that commit's history, so a commit compared before may count again; with no such commit, or when git no longer has the one counted from, a new start is stored as at first.
- **`--area <name>`** lists the entries of that area and those nested in it, and those that belong to no area or only to the built-in `tests` area, whose own entry it lists too. Of the new files it names those of that area and those nested in it, and those in no area.
- **Without `--commits` and `--new`** it brings the graph up to date and counts the marked entries.
- **The repo.** A workspace needs a repo's name; a project of one repo takes none.
- **When it runs.** When you run it, and when the planner does, without asking: after a merge into the base branch, after a pull, and when its session start names commits not compared yet. A task's close is too early, as a concept can only name code on the base branch. tmb never starts it by itself. The Update button of the dashboard's Code Graph page runs it without `--commits`, then offers a request to copy into a planner's chat that names the outdated entries.
- **Ctrl+C** or SIGTERM ends the build too; a graph that was built stays.
- **Exit code.** 0 when it ended well, whether or not it lists entries; 130 after SIGINT and 143 after SIGTERM; 2 for a usage mistake; 1 for everything else.

#### The lines of `tmb index --json`

Stdout holds one JSON object per line and nothing else; every message goes to stderr. `event` says which line it is, and the outcome is the last. A stream that ends without an outcome is a crash: tmb could not run at all, as when code-graph does not load, or the process was killed. The reason is on stderr where there is one. A usage mistake, exit code 2, prints no line either. Its type in the code is `IndexLine`.

```json
{"event":"step","step":"building"}
{"event":"outcome","state":"done","compared":{"from":"3712593cc26882cf166b158c9b5b2e483bda7bcf","to":"4f518c79bd66932be35f694fe329e7369c7141c9"},"areas":[],"concepts":[{"name":"Price rule","reason":"changed in place: src/price.ts#priceOf; its text may still be true","files":["src/price.ts"]}],"inOtherAreas":2,"outdatedBefore":5,"newFiles":["src/discount.ts"],"newFilesInOtherAreas":1,"reason":null}
```

| `event` | Field | Holds |
|---|---|---|
| `step` | `step` | The step that starts: `building` the graph; no such line with `--done` |
| `outcome` | `state` | `done`, also when it lists entries or new files; `failed`; or `stopped` after a signal |
| `outcome` | `compared` | The two commits compared, `from` and `to`; `from` is `null` before a repo's first commit. `null` when no commits were named and when `--new` finds none left. A range is compared from where its two ends part, so only commits of the newer end count |
| `outcome` | `areas`, `concepts` | The entries the commits made outdated, each with its `name`, `reason` and changed `files`; empty when `compared` is `null`, and with `--done` |
| `outcome` | `inOtherAreas` | With `--area`, how many more entries the commits made outdated in other areas |
| `outcome` | `outdatedBefore` | How many entries the graph marks that the commits did not touch, in the area asked for when one is |
| `outcome` | `newFiles` | The paths of the code files the commits added that no concept covers, sorted, each once; empty when `compared` is `null`, and with `--done` |
| `outcome` | `newFilesInOtherAreas` | With `--area`, how many more such files the commits added in other areas |
| `outcome` | `reason` | Why it failed, in one line; `null` unless `state` is `failed` |

### Closing a task

A task's close goes through these steps, whoever closes it, and a refusal at any of them leaves the task in progress, the feature branch where it was and the worktree as it was. The design is in [3_WORKFLOW.md](../flows/3_WORKFLOW.md) and [3_GIT.md](../flows/3_GIT.md).

| Step | Refused when | tmb says |
|---|---|---|
| The [checklist](../flows/3_TASKS.md#the-checklist-at-the-close): `task_close`'s `checklist`, one entry per success criterion with `item`, `done` and `note` | A criterion is unmarked, marked twice or not in the list, or one is marked not finished; the marks of the last are kept | The criteria by number and text, and each unfinished one's reason |
| The commit | The worktree has uncommitted changes, or no commit past the point it was cut from | |
| The checks: the project's, then the task's own, one after another in the worktree, 10 minutes each | A check fails, or the task has no checks at all | The command, and the end of its output |
| The fast-forward merge: the feature branch moves to the task's commit. If another task was merged first, tmb rebases the task onto the new tip and runs every check again on the rebased commit | The rebase conflicts, a check fails, or a checkout of the feature branch has uncommitted changes | The conflicting paths, or the failing command |
| The backup push to `origin`, with a [lease exception after a squash merge](../flows/3_GIT.md#a-feature-branch-is-never-rewritten) | Never: a failed push does not reopen the task | Whether the push went through, failed with git's message, or was skipped because a pull request is open, a pass or a waiver already covered the branch, or there is no `origin` |

- Every check run is recorded with its start, its end, each command's exit code and the end of its output.
- If the feature branch is checked out somewhere, tmb moves it there too.
- The done task records its kind and the commit it merged.

What tmb does with a done task's worktree depends on what is left in it:

| Left in the worktree | tmb |
|---|---|
| Nothing | Removes the worktree and the branch. |
| Only files git ignores, such as build output | Removes both, and the close names the files it dropped. |
| Untracked files git does not ignore | Keeps both. The close names the files and the command that removes the worktree. |
| Changed or staged tracked files | Keeps both, and the close names the files. |
| A lock set by the host | Keeps both, and the close says so. |

- A file nobody ignored may be work that was not committed, so tmb never deletes it by itself.
- tmb tries a kept worktree again when the planner's session starts with no task in progress. It goes once its files are gone or ignored, or the lock is lifted.
- The main folder is never removed.

**A failed task.** `task_close` with `failed` set to `environment_broken` or `spec_contradictory`, and `detail`, marks the task failed instead of closing it; `checklist` with it is refused. No step above runs, and the worktree stays. The worker marks its own task; the planner any.

**A task's title.** `task_start` takes an optional `title`, for a new task and a reopen; every list and brief shows the task under it. Left out, a new task takes its intent's first line. Only the first line of a title is kept, cut at 200 characters; none is refused for its length.

**Reopening a task.** `task_start` with `reopen` set to a task in review (old records only), failed or in progress, and `note`, moves it to `in_progress` on its branch, or keeps a task in progress there, and records why. `intent`, `files`, `criteria`, `checks`, and `review` with `review_reason` are optional there; any given replace the task's, and the old ones stay in its events. The checklist's marks are dropped. `title` is optional too and is no part of the spec: one given replaces the task's; with none, a new `intent` gives a new title only when the old title was the old intent's first line. `issue_id`, `kind`, `feature`, `repo`, `replaces` and `doc` are refused: the task keeps its own. A missing worktree is added again from the branch; when the branch is gone too, the reopen is refused ([3_TASKS.md](../flows/3_TASKS.md#reopening-a-task)).

**A task that is rework.** `task_start` takes `cause` (`failed_check`, `review_comment` or `human_feedback`) with `cause_ref`, the id of the record that asked for it, for a new task and a reopen ([3_TASKS.md](../flows/3_TASKS.md#why-a-task-is-rework)). `failed_check_list` then names that task in the failure's `fixedBy`, and `escaped_review: true` lists the failures whose commit your review had passed, with or without such a task. `task_history` names a task's failed checks, with what failed inside each, in `failedChecks`, and the items of a close refused as unfinished, each with its number and note, in that change's `unfinished`. It also shows each question the task's runs asked, with its answer, whose answer it is and both times.

### What a docs task may change

A docs task's close is refused, naming each file, when its change touches a file whose type is not below. A type not listed counts as code, so a change to it goes in a code task. So does a change of a symlink or a submodule, whatever its name, also one that adds, removes or replaces it; a git setting that hides submodule changes, such as `ignore = all` in `.gitmodules`, does not hide it from the close.

| Kind | Types |
|---|---|
| Prose | `.md` `.markdown` `.rst` `.adoc` |
| Plain text | `.txt` |
| Data | `.json` `.yaml` `.yml` `.toml` `.csv` `.tsv` |
| Images | `.png` `.jpg` `.jpeg` `.gif` `.webp` `.svg` |
| Files with no extension | `LICENSE` `NOTICE` `AUTHORS` `CHANGELOG` `README` `COPYING` |

A feature branch that changes only prose, images and files with no extension gets [the doc review alone](../flows/3_WORKFLOW.md#feature-branch-review); a data file or a plain text file does not count there, as `package.json` and `requirements.txt` change what a project builds.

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
- The tool server's entry, from your private Claude Code config and from `.mcp.json`, and its enabled line.
- The project from the list of those that use tmb's shared Codex entry. The entry and its hooks go with the last project on it; while others use it, tmb says that it stays and names them ([ADAPTERS.md](../architecture/ADAPTERS.md#where-codex-finds-the-tool-server-and-the-hooks)).
- `.mcp.json` itself, only if init created that file and nothing else is left in it.
- git's pre-push hook, if tmb wrote it.

It keeps the record in `.tmb/`, because that is your data. It also keeps each repo's [`.code-graph/`](../architecture/ENGINE.md#where-a-repos-code-graph-lives), which the `code-graph` command shares, with its areas and concepts. It takes out the `.git/info/exclude` lines init added and keeps yours; the `.tmb/` line stays while the record does, and `tmb purge` takes it out. It leaves `.gitignore` as it is, lines an earlier tmb added there included. It runs only on a terminal, once you type yes to a question that names the project's full home folder.

**`tmb purge <project-name>` also deletes the record, for good.** Each repo's [`.code-graph/`](../architecture/ENGINE.md#where-a-repos-code-graph-lives), with the areas and concepts in it, stays. `tmb purge` does what `tmb remove` does for every host, then deletes `.tmb/`. Its question says the record cannot be recovered: the history of every issue, task and review goes with it. If the removal fails, the record is kept.

### Remove tmb from the machine

```sh
tmb uninstall
```

**`tmb uninstall` removes the program you run it with from the machine.** It deletes that program from `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`) and its state folder, which holds the kept builds ([Channels and updates](#channels-and-updates)). The `code-graph` link it placed is deleted, or handed to another tmb program that is still installed ([1_INSTALL.md](../flows/1_INSTALL.md#uninstall)). When tmb's shared Codex entry runs this program, it also takes that entry, its hooks and the list of projects out of your Codex folder, and leaves the rest of those files. Nothing else is deleted. Each channel is its own program: `tmb-dev uninstall` removes tmb-dev.

- **It lists first.** Before its question it prints each path it deletes, the program the `code-graph` link is handed to, if any, and each file it takes its Codex entry out of. It does not undo tmb's files in each project, so it says how to: run `tmb remove <project-name>` or `tmb purge <project-name>` in each project before you uninstall, as both need the program.
- **It is yours alone.** It runs only on a terminal, once you type yes; anything else deletes nothing.
- **It refuses a run from source,** where there is no installed program, and deletes nothing.
- **A symlink is not what goes.** When you reach the program through a symlink, the file the symlink points to is deleted, and the symlink is left.
- **It deletes only tmb's own state folder.** It refuses, before its question and deleting nothing, a state folder that is the root or home folder, that holds the program's own folder, or that holds anything tmb does not write there, which it names: a `TMB_STATE_DIR` pointed at a project, say. Paths are compared with symlinks resolved.
- **It refuses while a running session uses a kept build,** naming each; end those sessions first. Run from a kept build itself, it refuses and says to run the installed program's uninstall.
- **A Codex file it cannot read stops it** before its question, naming the file, and nothing is deleted.
- **A failed delete is reported.** It takes out the shared Codex entry first, then deletes the program, then the state folder. When one fails, it still does the others, lists what is left and why, and exits 1.
- **On Windows** a running program cannot be deleted, so it is renamed aside in its folder and a hidden PowerShell deletes it once tmb exits. If PowerShell cannot start, the program is renamed back and reported as left.
- **Projects keep tmb's files in them and their record.** Package managers' installs are not removed (trustmybot/tmb#91).

## Tools

The agents work through tmb's tool server, registered as `tmb`. Each call is gated by the caller's role and its [permissions](#roles-and-their-permissions).

**The permission gate checks every call.** Tool visibility depends on the host. Codex role files supply instructions and model settings without a tool deny list. In Claude Code, the role's agent file denies every tmb tool it can never call, read from the same permission table as the gate. Example: the worker keeps `task_brief`, `task_close` and the `code_graph_` lookups, and does not see `task_start` or `feature_review`. The planner is the main session. For Claude Code's agent files:
- A tool whose permission depends on its input, such as `settings_set`, stays listed when the role holds any permission it can need.
- A grant or revoke rewrites the agent files at once, on every host the project is set up for, through `team_role_permission_set` or `tmb role grant` and `tmb role revoke`. A grant or revoke that changes nothing leaves them as they are.

**Each tool carries two MCP annotations.** `readOnlyHint` is true for a tool that only reads. A read that records bookkeeping still counts, such as a code graph lookup recording a miss. `openWorldHint` is true for a tool that may reach GitHub, git's remote or a model, such as `task_close` (it pushes) or `issue_get` (it waits on a poll of the remote's issues).

**tmb serves code-graph's read-only tools, and `code_graph_diff`.** code-graph's tools reach the agents as code-graph lists them, its annotations unchanged, each under `code_graph.read`. `code_graph_diff` is the one exception to the read-only rule: its `readOnlyHint` is false because it writes each side of a diff as a layer to code-graph's graph database, a cache, never the project's files. So the reviewer can call it. Edge cases:
- tmb fills its `base` and `candidate`, so an agent types no commit id: with `feature`, where the feature branch leaves its base branch, the merge-base `feature_brief` reviews from, and its tip; with `task_id`, the task's base commit and its commit. A `base` or `candidate` the caller gives wins.
- Both sides are always commits, so the diff never reads the main folder's working tree or index: `cached`, or a call that names neither a view nor both sides, is refused.
- The diff layers go into the repo's graph file, [`.code-graph/graph.db`](../architecture/ENGINE.md#where-a-repos-code-graph-lives). Its folder ignores itself in git, so it never shows as a change.

**A tool's name starts with the thing it acts on, in full words.** `issue_note` adds a note to an issue, and `code_graph_scope` reads the code graph. Edge cases:
- A tool that only reads still takes its object's prefix: `run_list` lists runs and changes nothing.
- Whether a tool reaches GitHub is not in its name, because a setting such as remote issue tracking can change it. Each tool's MCP annotations say it instead: `openWorldHint` for a tool that may reach GitHub, `readOnlyHint` for one that only reads.

| Prefix | Tools |
|---|---|
| `issue_` | `issue_create`, `issue_form_list`, `issue_get`, `issue_list`, `issue_update`, `issue_note`, `issue_answer_edits`, `issue_confirm_ticks`, `issue_search`, `issue_history` |
| `decision_` | `decision_link`, which adds or removes one [link from a decision or a note](../architecture/TRAJECTORY.md#a-decision-links-to-what-it-concerns) already recorded; `issue_note` takes the links of a new one in `links`. Only the user's entry replaces or narrows the user's, such a link is never removed, and none replaces a later one |
| `feature_` | `feature_start`, `feature_list`, `feature_brief`, `feature_abandon`, `feature_review`, `feature_waive` |
| `task_` | `task_start`, `task_brief`, `task_list`, `task_close`, `task_abandon`, `task_history` |
| `run_` | `run_list` |
| `question_` | `question_ask`, for a role that needs an answer midway; `question_answer`, for the planner, which gives the command that continues the role. The planner asks you its own questions with the host's question tool ([ADAPTERS.md](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way)) |
| `failed_check_` | `failed_check_list` |
| `failed_review_` | `failed_review_list` |
| `check_` | `check_dry_run` |
| `settings_` | `settings_get`, `settings_set`, `settings_questions`, `settings_answer` |
| `command_` | `command_plan`, `command_apply` |
| `rules_` | `rules_scan`, `rules_merge` |
| `paper_` | `paper_scan`, `paper_evaluate` |
| `team_` | `team_role_list`, `team_role_create`, `team_role_permission_set`, `team_role_delete` |
| `code_` | `code_search`, which finds the areas, the concepts and the code about a topic or a question, given in several wordings in `queries` or in one in `query`; `code_graph_find` is for a name or a path you know |
| `code_graph_` | `code_graph_map`, `code_graph_find`, `code_graph_symbol`, `code_graph_scope`, `code_graph_stats`, `code_graph_unresolved`, `code_graph_dead`, `code_graph_duplicates`, `code_graph_impact`, `code_graph_tests_for`, `code_graph_path`, `code_graph_diff`, `code_graph_feedback`, `code_graph_area_list`, `code_graph_area_remove`, `code_graph_area_set`, `code_graph_concept_list`, `code_graph_concept_remove`, `code_graph_concept_set`, `code_graph_database_list`, `code_graph_database_diagram`, `code_graph_database_remove`, `code_graph_database_set` |
| `change_` | `change_claim`, one tool whose `action` is `claim`, `done`, `give_up` or `list`: how one planner session takes up an outside change that several were told of, and says when it is done or given up. It is the planner's alone; `change_trace`, which [follows one change through the record](../architecture/TRAJECTORY.md#one-change-is-followed-by-its-recorded-links) and, from a decision, [names the work that rests on it](../architecture/TRAJECTORY.md#what-rests-on-a-decision), for every role that reads the record |
| `skill_` | `skill_search`, `skill_eval`, `skill_eval_report` |
| `feedback_` | `feedback_draft`, `feedback_send` |
| `tool_call` | `tool_call`, only in a [planner's session on a local model](../architecture/ADAPTERS.md#the-planner-on-a-local-model): the definition of any other tool by its exact name, or its run |
| `session_start` | `session_start`, only where [Codex does not run tmb's hooks](../architecture/ADAPTERS.md#where-codex-does-not-run-tmbs-hooks): the planner's prompt and the project's state, for the main session alone; it takes no input |
| `doc` | `doc`, one tool whose `action` is `add`, `update`, `retire` or `list` |

**The design docs are one tool, `doc`.** Each doc says where a design lives (a path in the repo, a link outside it, or its text kept in the record) and what it is for. The planner and you add, update and retire them, through the action `doc.manage`; every role lists them, which is reading the record. `task_start` takes an optional `doc`, the id of a current doc the task implements, and the task's brief then shows that doc's id, title and location. Edge cases:
- A retired doc keeps its row and its location, so a new doc cannot take that location; update the retired one instead.
- `task_start` refuses a doc that is retired or not in the record.

**`failed_check_list` says what became of each failed check.** Each failure says where it ran in `ranOn`: a pull request, or [a base branch or a merge queue](../architecture/TRAJECTORY.md#a-check-can-fail-after-the-merge), then with its `branch` and the newest 5 of its `pullRequests`, with how many in all. It comes with `failures`, the names of its failed tests or of a code scan's alerts (null: not read yet; empty: none, or no longer readable), `reviewTests`, how the [review's tests](../architecture/TRAJECTORY.md#what-the-reviews-tests-said-of-a-failure) ended for each of those names, how it ended (`fixed`, `rerun`, `merged_red`, `closed` or `open`), the first later pass and the last one before it, the tasks it may come from, and `repeats`: the other pull requests, and red stretches of base branches, of the repo on which the same check failed on one of the same names, given in `sharedFailures`, also when it was fixed there; where either names none, those on which it was merged red or is still red. TRAJECTORY.md holds the rules for [the names](../architecture/TRAJECTORY.md#what-failed-inside-a-failed-check) and [the rest](../architecture/TRAJECTORY.md#how-a-failed-check-ended).

**`failed_review_list` lists the failed reviews of all feature branches, newest first.** Each comes with its time, branch, repo and commit, its blocking findings, how many `notes` did not block, and its `round`: which failed review of that branch it is, from 1, as a later round's findings are often on a fix. `feature` narrows the list to one branch. `total` counts the failed reviews and `findings` their blocking findings, over the whole period and not only the page. Edge cases:
- A blocking finding over 400 characters is cut and ends in `…`.
- A reviewer's report in a panel is no verdict, so it is left out. A review that a rebase carried counts once, as the one it came from.
- A reviewer on a branch with a panel does not see that branch's verdicts by others, and its totals leave them out.
- A review of a single task, which only old records hold, names no feature branch and is left out.

**`failed_check_list` and `failed_review_list` take a period, `since` and `until`.** It goes by when the check ended or the review was given. `since` is in the period and `until` is not, so one period's `until` is the next one's `since`. Each is an ISO date, which means its start in UTC, or a date and time, in UTC unless it names an offset. Edge cases:
- Either may be left out, and the period is then open on that side.
- With either given, a check that never ended is left out.
- A value that is no date, or a `since` that is not before `until`, is refused with what to pass instead.

**The issue tools carry an issue's fields.** `issue_create` and `issue_update` set its priority, type, labels and assignees, checked against the project's labels; `issue_update` also sets its [status](../architecture/ISSUES.md#an-issues-status), adds and removes links between issues, and its `repo` takes only the repo the issue already names, since every issue names one from when it is made; on a mirrored issue the priority is GitHub's issue field `Priority`, and an agent changes its links only ([why](../architecture/ISSUES.md#an-agent-writes-nothing-to-the-remote)); `issue_list` lists newest first or by priority, and its `repo`, `milestone` and `status` narrow the list to one repo's issues, one milestone's and one status's, as `repo` narrows `task_list` and `feature_list`. The rules are in [ISSUES.md](../architecture/ISSUES.md#how-fields-and-labels-are-applied). `issue_form_list` lists the project's GitHub issue forms with their fields, read from the base branch with git, and `issue_create` fills one in from its `form` and `fields`, in the repo `repo` names in a workspace of several repos, so the planner drafts an issue by the same fields a person's web form asks ([One board, two authors](../architecture/ISSUES.md#one-board-two-authors)). For the user alone, `issue_update` also takes `replace_remote` and `take_remote`, the two answers to a change that is [in conflict with GitHub's](../architecture/TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept), and `base`, the older body, labels or assignees that an edit was made from, so that [what changed since is merged in](../architecture/TRAJECTORY.md#both-sides-changes-are-merged).

**Former names**, for reading older transcripts: `discussion_append` is `issue_note`; `search` and `history` are `issue_search` and `issue_history`; `review_record` is `feature_review`; `onboard_questions` and `onboard_answer` are `settings_questions` and `settings_answer`; `role_list` is `team_role_list`, `role_create` and `role_delete` take the `team_` prefix, and `role_change` and `team_role_change` are `team_role_permission_set`; each `graph_` tool takes the `code_graph_` prefix, with `graph_area_upsert` and `graph_concept_upsert` now `code_graph_area_set` and `code_graph_concept_set`. The actions `graph.read` and `graph.write` are `code_graph.read` and `code_graph.write`, and `role.create` and `role.delete` are `team.role_create` and `team.role_delete`. A grant or revoke recorded under a former action name still applies. An input too: `asked_as` of `code_graph_area_set` and `code_graph_concept_set` is `search_terms`, and `placements` of `code_graph_area_set` is `symbols`. A call with `team_role_change`, `asked_as` or `placements` still does what the new name does, for a session open during the update; any older name is an unknown tool. Answers changed with the code graph's v0.1.0-dev.44.gh122: an area's `placements` are its `symbols`, `lane` is `codeType`, and `mayCallers` and `mayCallees` are `possibleCallers` and `possibleCallees`. The code graph's own inputs `from_lane`, `to_lane` and `may` are `from_code_type`, `to_code_type` and `include_possible`, and it still takes the old ones.


## Roles and their permissions

Each role holds the permissions in tmb's [permission table](../architecture/PERMISSIONS.md), changed by your grants and revokes. `tmb role grant worker task.abandon` lets the worker abandon its own task; `tmb role revoke worker task.abandon` takes it back. Waiving is never granted to a role: only you waive. Each change is recorded with who made it.

- The planner creates and deletes the project's own roles. A role with no permissions granted holds only reading the record and the code graph, and asking the planner a question, and a grant to a role that does not exist is refused.
- Refused: granting `tmb.uninstall`, `project.remove`, `project.purge`, `project.freeze`, `extension.install`, `extension.remove` or `session.rename`, which stay yours; revoking reading; changing your own permissions; a permission tmb does not have.
- The planner makes these changes too, through its tool, but never grants its own role a permission, nor one it does not hold, nor `review.record`. Those are yours, with `tmb role grant`.

## Steps only you may take

Some commands are rows of yours in the [permission table](../architecture/PERMISSIONS.md): `tmb feature waive`, `tmb role grant`, `tmb role revoke`, `tmb skill install`, `tmb skill remove`, `tmb session rename`, `tmb remove`, `tmb purge`, `tmb uninstall`, `tmb freeze` and `tmb unfreeze`. `tmb update` is not one. tmb refuses an agent's waiver. The rule is in [ENGINE.md](../architecture/ENGINE.md#ways-into-the-engine).

- Each runs only on a terminal, and asks you to type yes first. Anything else changes nothing.
- Without a terminal, as in an agent's shell, it is refused, does nothing and records nothing.
