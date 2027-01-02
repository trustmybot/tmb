# Install, upgrade and session start

Flows 1.1, 1.2 and 5.1 of [FLOWS.md](FLOWS.md), in the order they happen: tmb gets onto a machine and into a project, each session starts from the record, updates land, and the user finds what broke. The commands to type are in the [reference](../reference/README.md).

```mermaid
flowchart TD
    A["User runs the installer script"] --> B{"Download matches its checksum?"}
    B -- no --> X1["Nothing is installed"]
    B -- yes --> C["Program lands under its channel's name"]
    C --> D["User runs init in the project"]
    D --> E{"Supported host installed?"}
    E -- no --> X2["Init stops and changes nothing"]
    E -- yes --> F["Record created, installed hosts wired, push hook added, code graph indexed"]
    F -- "User starts a host in the project" --> H["Session start: the role and the open work"]
    H --> I{"Record readable?"}
    I -- no --> X3["The session goes on; the gates deny until it is fixed"]
    I -- yes --> J{"Settings empty?"}
    J -- yes --> K["2.1 First contact"]
    J -- no --> L["Normal planner turn"]
```

At a first contact the planner sets the base branch, the checks, the shared folders and tmb's defaults, issue sync among them, with no question; an unattended one leaves issue sync unset. The models stay the defaults init wrote. While issue sync is unset, each session start names it in one line, with its presets ([2_ONBOARD.md](2_ONBOARD.md#the-planner-onboards-by-itself)).

## Install: one program, three channels

**tmb is one compiled program per platform, installed by the installer script.** It is not a plugin of Claude Code, and the script is the only supported way to install it.

- **Example 1.** The program holds the engine, the command line, the tool server, the dashboard's pages and the host adapters, and downloads [code-graph](#the-code-graph-command) itself. Nothing else is installed first: no Node, no package install.
- **Example 2.** The script needs no login. It checks the download against the published checksums and refuses on a mismatch.
- **Example 3.** One program serves the whole machine. Only the project's data (the record, its code graphs, the task worktrees and its config) and the host wiring are per project, except [the one entry Codex projects share](../architecture/ENGINE.md#one-program-one-build-one-engine).
- **Edge case 1.** After a tag's release is published, its installer is run on macOS, Linux and Windows, and the installed program must answer a code graph lookup through its tool server.

**Each channel is its own program.** A program updates only from its own channel and keeps its machine-wide state in a folder of its own name. Channels live side by side, and one never swaps another.

| Channel | Program | Holds |
|---|---|---|
| stable | `tmb` | Releases, tagged `vX.Y.Z`. |
| rc | `tmb-rc` | Release candidates, tagged `vX.Y.Z-rc.N`. |
| dev | `tmb-dev` | Every merge to the base branch, as one rolling prerelease. |
| one release | `tmb-<version>` | One rc or stable release. It never updates itself. |
| no channel | `tmb-local` | A branch built on this machine, never published: no installer makes it. It never updates itself. How to build it is in [Testing a branch on your machine](../contributing/README.md#testing-a-branch-on-your-machine). |

- **Example 1.** `TMB_CHANNEL` picks the channel at install.
- **Example 2.** `TMB_INSTALL_VERSION` pins one release.
- **Edge case 2.** A version names its channel: `X.Y.Z-dev.N`, `X.Y.Z-rc.N` or `X.Y.Z`. A `tmb` whose version names dev or rc follows that channel.

**A project runs the program that initialised it.** Host events, the tool server and git's push hook all call that program.

- **Example 1.** Every printed command names the running program. A project set up by `tmb-dev` is told to run `tmb-dev init`.
- **Example 2.** A test builds tmb as `tmb-dev` and fails on any printed `tmb <command>`.
- **Edge case 3.** Running another program's `init` moves the project, in either direction, whenever that program can read the record. The record keeps every move. It also changes the program Codex runs in every project on the shared entry ([ENGINE.md](../architecture/ENGINE.md#one-program-one-build-one-engine)).

**Releases are plain downloads** from one public repo, separate from the source repo. What publishes each channel is in [RELEASE.md](../contributing/RELEASE.md).

- **Example.** The source repo's README offers stable only. It links to the release repo for rc and dev.

## The code-graph command

**tmb downloads code-graph, which it cannot run without, and puts its `code-graph` command beside itself.** The agents' tools and the command run the same copy, from the program's state folder. The link `code-graph` beside the program leads to it; on Windows it is a small `code-graph.cmd`. A copy comes from [code-graph's releases](https://github.com/trustmybot/code-graph/releases), is checked against their checksums, and is used only after it passed the check below.

| When | What happens |
|---|---|
| Install, a downgrade by a reinstall included | The program just installed brings its code-graph. |
| `tmb update` | The installed program brings the newest code-graph it takes, also when tmb itself has nothing newer or its channel cannot be reached, which still exits 1. It then names the version in use and each newer one it refused, with the reason. `--check` says the same, and when a newer one is there, and changes nothing. |
| `tmb code-graph install [<version>]` | The program brings that release, a tag with or without its leading `v`, older or newer than the one in use, or the newest it takes when none is named. When it cannot, it says why, keeps the one in use and exits 1. |
| An update by itself, from an open session or at a session's end | The same, in the background: no session waits for a download. |
| Session start | A missing or damaged command is put back in a process of its own, so the host's answers never wait for it. The planner's session start names a newer one that was refused, with the reason. |
| [An open session's look for updates](#an-open-session-looks-for-updates) | In mode `auto`, when tmb itself has nothing newer or its channel cannot be reached, the program brings the newest code-graph it takes. In mode `notify` it brings none by itself, as in `off`. |
| A command that needs code-graph finds none it can use | It brings one first, then runs. While another process brings a newer one, it waits only until the copy in use is checked. This covers the first start after an update from a build that held code-graph inside its program. |
| `tmb doctor` | It names the version in use, whether it was chosen by name, a newer one this program refused with the reason, which is a warning, and each session that could not move to the one in use. It names a missing or damaged command, and `--fix` puts it back. |
| Uninstall | See [Uninstall](#uninstall). |

- **Whose command wins.** The programs share the one link, and one graph file per repo, so the newest code-graph has the link. A program takes the link when there is none, when it is broken, when it is its own, or when it leads to another tmb program's older copy.
- **Which version.** `tmb-dev` takes the newest code-graph. `tmb-rc`, `tmb` and a `tmb-<version>` take the newest inside [a range each carries](../contributing/RELEASE.md#9-a-new-code-graph-reaches-users-without-a-tmb-release), development builds left out.
- **Which programs look for a newer one.** All but a `tmb-<version>`, unless `TMB_NO_UPDATE=1` is set or, for a look by itself, the [update mode](#an-open-session-looks-for-updates) is `notify` or `off`. Any program that does not look brings one only when it has none it can use, or when you run `tmb code-graph install`.
- **A version chosen by name is no pin.** It is checked like any other, may be one the program does not take by itself, outside its range or a development build, and is tried also when it was refused before. It stays in use past every version already released when it was chosen, so an update does not bring back the one you left. The next release the program takes replaces it, and so does `tmb code-graph install` with no version. `tmb update` and `tmb doctor` say that it was chosen and which newer one it passes over. If its copy is damaged, or tmb itself was updated, the same version is brought or checked again. Naming the version already in use records that choice too, with no download, and says so.
- **After you go back to an older code-graph, its answers are its own.** The same holds when tmb itself puts an older one in the place of the version in use: its check refused that one, it is not among the versions the program takes, or it is damaged and cannot be brought again. That is no choice of yours, so `tmb update` and `tmb doctor` do not say it was chosen; they name a version the check refused. What happens to a graph the newer one built depends on the graph's schema, the shape of its file:
  - **The same schema.** The next lookup rebuilds the graph whole with the older version, at the newest commit, and reuses nothing the newer one read. This holds only for a version chosen by name, or one that took the place of a newer one, until that one or a newer one is in use: else a program leaves a graph that a newer code-graph built as it is, and says so.
  - **A newer schema.** The older one cannot read the file, so lookups are refused and the file is left as it is. For a version chosen by name, the line says so and that a later one is needed: `tmb code-graph install` returns to the newest, or name a release after the one in use. Else it says to run `tmb code-graph install`, or to name the version that wrote the graph.
  - **Edge case.** Two tmb programs work in one project, one gone back to an older code-graph and one on a newer code-graph. They share the graph file, so each may rebuild it after the other. So may a session that stays on the newer one, as with `TMB_NO_UPDATE=1`, until you restart it.
- **When a program looks for a newer one.** At `tmb update`, and with each look for a newer tmb by an open session.
- **What the check covers.** The copy must load, offer each function tmb calls, and build the graph of a small repo made for the check. tmb then asks that graph the questions its tools and dashboard ask, and each answer must hold the fields tmb reads. An area must also keep the functions it is given by name. The check does not compare the values with expected ones. An empty answer is refused too, but where a newer code-graph may rightly have none, as for a language that needs no tool of its own any more. The user's git settings, such as ignore rules, line endings, signing and hooks, do not change the small repo. It runs when tmb brings a copy, and when a new tmb first meets the one in use.
  - **Example.** A newer code-graph renames the field `symbols` of its areas. Its refusal names the function and the field: `its listAreas answers lack symbols, which tmb reads`.
  - **Edge case.** An older code-graph answers a field by a former name that tmb still reads, as `placements` for `symbols`. It passes.
- **A newer one that fails the check** is refused: the program keeps the copy that worked and says so. The same tmb version never downloads or tries the refused one again; another tmb version checks it anew.
- **One copy is left.** An older copy is deleted when no running session has it loaded and another took its place over an hour ago, which leaves time to a command still running on it. This happens whenever the program looks for a newer one. A copy that cannot be deleted, as one Windows holds open, stays until the next time.
- **Example.** `tmb` and `tmb-dev` are both installed, and `tmb-dev` uses the newer code-graph. The link leads to `tmb-dev`'s copy, and an update of `tmb` leaves it there until `tmb` uses a newer one.
- **Edge case 1.** A `code-graph` you installed yourself, as with code-graph's own installer, is never replaced or removed. `tmb code-graph install` then changes only the copy the agents' tools use, and says so. `tmb doctor` names yours, also when it only comes earlier on the PATH, with its version when its path names one.
- **Edge case 2.** Code-graph cannot be brought, as with no network or on a full disk. The program stays installed. The installer says that the install is not complete, why, and that `tmb update` completes it.
- **Edge case 3.** Until then, a command that needs code-graph says why there is none and names `tmb update`; a host event says the same and never blocks the host. For a minute after a failure the next calls say so at once and do not try again; `tmb update` and `tmb doctor --fix` always try. `--version`, `--help`, `update`, `code-graph install` and `uninstall` run without it.
- **Edge case 4.** A session's front asks a build with no code-graph for its version. The build refuses and starts bringing one in the background, so the session stays on its old build for now and [moves](#hot-update) at a tool call once the copy is there.
- **Edge case 5.** `tmb-local` brings a copy of its own and leaves the link to the installed programs. A tmb run from source uses the package of its checkout, and a build kept for running sessions brings none.
- **Edge case 6.** A host gives up on a session's start while the first download runs, and ends the server with every process of its group. The download has a group of its own, so it ends all the same, and the next start finds the copy.

## BoToB: one program for every project

**BoToB is a required part of tmb on macOS: an installed `tmb-dev` puts it at `~/.local/bin/btb`, and every project on the Mac uses that one program.** BoToB owns the program, its version and its data. tmb installs the newest release when none is there, and from then on asks BoToB to update itself. tmb keeps no copy, no version choice and no switch of its own.

| Where | BoToB |
|---|---|
| macOS arm64 and x64, an installed `tmb-dev` | Installed and kept up to date by tmb |
| macOS, any other tmb: stable, rc, a `tmb-<version>` or a run from source | Not installed or used yet (trustmybot/tmb#1406) |
| Linux and Windows | Not available yet. `tmb-dev doctor` and the session start say so, and tmb looks for no `btb` there |

Required means installed and working. Your Claude Code main chats of a tmb project get [a name in it by themselves](#claude-code-chats-register-by-themselves). All else BoToB may do in a project waits for [your approval](#authorize-botob-for-a-project), and a project without one works, with no wakes.

- **When tmb installs or updates it.** At tmb's own install, at `tmb-dev update`, at `tmb-dev botob install`, and at [an open session's look](#an-open-session-looks-for-updates) in mode `auto`, also when tmb itself has nothing newer or its channel cannot be reached. In the modes `notify` and `off` only the commands you type do. `tmb-dev update --check` names a newer one and changes nothing.
- **How the first one comes.** tmb downloads the newest release for the Mac's processor with the signed-in GitHub CLI (`gh`), prereleases included, and checks it against its published checksum. The release then installs itself. A `btb` too old to update itself is replaced in the same way, when a newer release is there.
- **What an update waits for.** BoToB waits for running sends before it upgrades its data, and gives up when they take too long. tmb gives BoToB 10 minutes for its own install or update, so a first one with its download ends within about 13. One runs at a time.
- **To skip it.** `TMB_NO_BOTOB_INSTALL=1` or `TMB_NO_UPDATE=1` in the environment stops the installs and updates. A BoToB that is there stays in use.
- **tmb never forces its way.** It does not overwrite a `btb` that is a link, belongs to someone else or can be written by others, and says what to do instead. A current `btb` built from source refuses to update itself, so move it away to get the release.
- **Which `btb` a shell runs.** The first one on the PATH, which may be another copy, such as an older one in `~/.cargo/bin`. A `btb` starts its server from its own file, so that copy also decides the version of the servers it starts. tmb always uses `~/.local/bin/btb`, and the session start gives agents that path. When another file comes first, `tmb-dev doctor` warns, and so does a command you type that has just installed or updated BoToB. Put `~/.local/bin` earlier on the PATH, or remove the other copy if you no longer need it. tmb changes neither. A link to the shared program counts as the shared program. With no `btb` on the PATH, doctor says so without a warning.
- **Uninstall.** `tmb-dev uninstall` leaves `~/.local/bin/btb` and BoToB's data in place.

**A failed install or update stops nothing else.** tmb and code-graph update on their own, and a BoToB that worked stays in use.

| The problem | What happens |
|---|---|
| It can pass by itself: no network, `gh` missing or signed out, another update running, a timeout | tmb tries again at its next look or command. `tmb-dev doctor` names it |
| It needs you: an unsafe file or folder, a wrong checksum, a release that does not run, a failed data upgrade | `tmb-dev doctor` names it, and the next planner's session start tells it once on this Mac. An open session's look leaves BoToB alone for an hour, then tries again. A command you type tries at once |
| The program is missing or unsafe | Every planner's session start says so and gives the repair, as long as it lasts |

`tmb-dev doctor` runs the program only to ask it questions, and names why tmb cannot use it and what to do, which in most cases is `tmb-dev botob install`.

- **Example.** You delete `~/.local/bin/btb`. The next planner says at its start that there is no BoToB program, and to run `tmb-dev botob install` in a terminal.
- **Edge case.** A data upgrade fails. BoToB keeps the version from before, and the next session start tells you once. When the next update fails for the same reason, no session start repeats it until one has succeeded in between, also when a newer release failed. `tmb-dev doctor` names it as long as it lasts.

### What an older tmb left

**Older builds kept BoToB copies of their own, chose one and pinned it to the data folder. Once the shared program works with that folder, tmb removes them.** The pin goes first, so an older tmb that is still running finds no copy to send with. tmb removes them after an install or update, whether that one succeeded or not.

| Removed | Kept |
|---|---|
| The pin beside the data folder (`~/.btb.tmb-active.json`), the chosen version, the copies and the unfinished downloads in `botob-releases` under the program's state folder | BoToB's data, your approvals, the service credentials, the enrollment helper and the record of [the data folder](#one-botob-folder-for-each-state-folder) |

- **While something is at work.** When an older updater or a writer holds its lock, tmb removes nothing and tries again at the next update.
- **What is not yours.** tmb removes only plain files and folders you own. `tmb-dev doctor` names anything left and why.
- **Edge case.** An older `tmb-dev update` that was already running can choose a copy again after the clean-up. The next update removes it.

## Operating systems

**tmb runs on macOS, Linux and Windows.** After each rc or stable release, CI runs the published installer on all three.

| OS | Builds | Installer | Notes |
|---|---|---|---|
| macOS | arm64, x64 | `install.sh` | Signed ad hoc, except the dev channel's x64 build, which is unsigned |
| Linux | x64, arm64 | `install.sh` | |
| Windows | x64, native | `install.ps1` | git's hooks run under Git for Windows' own sh |

- **Example.** Offline, once the install is complete, the engine, the record, the code graph and the dashboard still work. Whether the agents run offline depends on the host and its models.
- **Edge case: macOS signing.** Homebrew marks its downloads as quarantined, and macOS refuses to run a quarantined program that is only signed ad hoc. So a Homebrew install on macOS installs, then does not run. The installer script works because curl does not quarantine. It is the only route on macOS.
- **Planned (trustmybot/tmb#91).** The release workflow signs the macOS files with a Developer ID and has Apple notarize them.

## Package managers

**Planned (trustmybot/tmb#91): package managers are added beside the installer scripts, and tmb keeps its own updater on every route.** The manifests and the publishing step are built; the [Homebrew tap](https://github.com/trustmybot/homebrew-tmb) exists but is not supported yet, because macOS blocks an unsigned download by Homebrew. The Scoop bucket, the token and the winget package do not exist yet, so the installer script is the only supported route.

| Where | Route | Channels |
|---|---|---|
| macOS and Linux | tmb's own Homebrew tap, as a cask. On macOS it waits for notarization. | `tmb`, `tmb@rc` and `tmb@dev` |
| Windows | tmb's own Scoop bucket, then winget's community list | Scoop: `tmb`, `tmb-rc` and `tmb-dev`. winget: one package per channel. |
| Linux without Homebrew | The installer script | |

- **Example 1.** The cask sets `auto_updates`, and the winget package refuses winget's own upgrade. tmb's updater does the updating.
- **Example 2.** A manifest is a template in the source repo. A release fills in its version and checksums, then pushes the cask to the tap and the Scoop manifest to the bucket. The winget manifests are kept with the workflow run, for a submission.
- **Example 3.** Homebrew gets a cask, not a formula. A formula would not avoid the macOS quarantine, and Homebrew allows no formula name such as `tmb@dev`.
- **Edge case.** A release that is not the newest on its channel leaves the tap and the bucket alone.
- **Planned (trustmybot/tmb#91).** The user creates the bucket and the token for the tap and the bucket, and submits to winget. While the token or a repo is missing, the publishing step skips and the release still succeeds.

## What init writes

**`tmb init` prepares a project and asks nothing** ([2_ONBOARD.md](2_ONBOARD.md#init-asks-nothing)). It configures each installed supported host unless you choose one with `--host`. Complete the [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session) for the host you plan to use.

| Init writes | Where |
|---|---|
| The record and one code graph per repo | `.tmb/` |
| Its log, and the problems it leaves to the planner | `.tmb/init.log` and `.tmb/init-problems.json` ([2_ONBOARD.md](2_ONBOARD.md#init-shows-little-and-leaves-the-rest-to-the-planner)) |
| Each host's project files | The project |
| The user’s default model and effort for the worker and reviewer, or the adapter’s recommendation when it cannot start or, as on Antigravity, no default is read | `role_models` in `.tmb/config.toml` ([CONFIG.md](../architecture/CONFIG.md#the-default-models)) |
| A line for every missing setting except `quota_balancer`, and no [retired key](../architecture/CONFIG.md#retired-keys): init takes each one out, and its screen and its log say which | `.tmb/config.toml` |
| The tool server for Claude Code, and the tool server and hooks for Codex | The user's own files of that host ([ADAPTERS.md](../architecture/ADAPTERS.md#where-codex-finds-the-tool-server-and-the-hooks)) |
| git's pre-push hook | Each repo tmb works in |
| Lines that keep tmb's files out of git | the repo's `.git/info/exclude`, never `.gitignore`, in a section between two comment lines that name tmb; tmb adds and removes lines only there, so a line of yours that reads the same stays; with `tmb_files = "shared"` in `.tmb/config.toml`, none for the agent and skill files, which git then shows ([CONFIG.md](../architecture/CONFIG.md#tmb_files)) |

The limits on each are in [ENGINE.md](../architecture/ENGINE.md).

**Init ends with [doctor's quick checks](#debugging).** Its screen shows each warning and failure in one line, with its fix, and nothing more when there is none. Settings still empty are left out, as the planner fills them at its first session; `tmb doctor` shows them. The same run keeps the count for the next session start. A check that fails does not fail init.

- **Example 1.** Init leaves the base branch and the checks empty. Its log says so and how they get filled ([2_ONBOARD.md](2_ONBOARD.md)).
- **Example 2.** Only Codex is installed. Init sets it up and asks Codex whether tmb's hooks are trusted. They are not yet, so its first step is to trust them in Codex's command line, before the desktop app is used. The planner settles the sandbox folders.
- **Example 3.** Init installs git's pre-push hook; session start does not. A repo marked exempt gets none, and a hook that is another tool's is kept ([3_GIT.md](3_GIT.md)).
- **Example 4.** A tmb file you edited is in the way. Init keeps it, writes everything else and names it in `.tmb/init-conflicts.log` with how to settle it, then exits 1. It names that file; the planner reads it and asks you. The session start names the file too, while the log holds it ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).
- **Example 5.** `git worktree add ../wt` beside a set-up repo. Every command in `../wt` uses the repo's record, code graph and settings, and `init` there says so and writes nothing ([TRAJECTORY.md](../architecture/TRAJECTORY.md)).
- **Edge case.** Run again, init replaces only what tmb wrote. It takes out what this version does not wire: role files for roles it does not have, and hooks under an event it does not use. The user's own entries stay. Files marked as written by `tmb setup` count as tmb's. A file of tmb's that the user edited is kept, init says so and exits 1 with the log, and the session start names it ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).

## Session start

**The role comes from the engine, every time.** For example, Claude Code raises its session start event. The engine answers with the role, the open work from the record and the project's layout from the code graph. It answers in two texts, the role and then the project's state, because Claude Code caps how much one answer may add. The role is never cut; the state is cut to fit.

- **Example 1.** Claude Code raises the event again on resume, clear or compaction. It gets the same answer, so a session resumes from the record and needs nothing from the conversation before it.
- **Example 2.** The settings are not set. The session start lists them and what tmb found, and the planner's onboarding skill takes it from there: first contact ([2_ONBOARD.md](2_ONBOARD.md)).
- **Edge case.** The engine cannot read the record. A session start never fails and never blocks: it gives the role and one line naming the problem, and the gates deny until it is fixed ([ENGINE.md](../architecture/ENGINE.md#gates-fail-closed)).

What else a session start does:

| Rule | Detail |
|---|---|
| Which record | The nearest record in the session's folder or a folder above it. |
| The remote afterwards | The start answers from the record at once, asks no remote, and says in one line when the issues and pull requests were last synced, unless a poll read them in the last two minutes. Then one process of its own reads what changed on the remote and fetches the base branches that work waits on. The planner hears of what changed at its next prompt; on Antigravity, which has no prompt hook, before its next model call ([COMMUNICATION.md](../architecture/COMMUNICATION.md#when-the-syncer-runs)). |
| One line per finding | The engine states, in one line each: a host-file refresh, each [retired](../architecture/CONFIG.md#retired-keys) and each unknown key of `.tmb/config.toml`, how many other things `tmb doctor`'s quick checks last found, with when they ran ("N things need a look", which leaves out the empty settings the start names itself, after a newer code-graph this tmb refused and why), each pull request that ended since the last session, and a repo whose push gate is off. The keys are read from the file at the start itself, so the first start on a new build names them, by path and never by value, with the command that fixes them, and every start does until they are fixed. The start runs no other check: the process that reads the remote runs the quick ones after it, with git and not GitHub, and so do `tmb init`, `tmb update` and `tmb doctor`. It says nothing when there is nothing to say, but a start whose text is cut to fit shows "Not checked yet: run it." in the `tmb doctor` section while doctor has not run in the project. Each line is a fact; the planner's role says to tell the user in one line, or to name it in its answer in an unattended run. |
| Open tasks | For each task in progress, in review, approved or failed, one line when something changed since its newest run: the base moved, its worktree or branch is gone, or tmb's version changed. Each line says what the planner may do. At most 5 lines, then "and N more: tmb doctor", which gives them all. It reads only ([3_TASKS.md](3_TASKS.md#debugging-a-stuck-task)). |
| Runs that may have stalled | The open work names each run past its role's usual time that is quiet or unknown, at most 5 (fewer when the text still does not fit the host's budget with the other lists at none) and then a count ([TRAJECTORY.md](../architecture/TRAJECTORY.md#10-stuck-work-is-listed-never-ended)). |
| It tidies | With no task in progress, tmb tries again to remove the worktrees that done and abandoned tasks kept. |
| Unattended runs | A run with no one to answer is told so first; what the planner does then is in its role ([ENGINE.md](../architecture/ENGINE.md#unattended-mode)). |
| Claude Code's own instruction file | tmb never writes it. |

## Upgrade

**An install follows one channel and updates itself, and an update is hot: a running session moves to the new build when its host next lists or calls tools, whatever tasks and runs are open.**

```mermaid
flowchart TD
    A["A session is open on this machine and was active in the last 30 minutes"] --> B{"Did the last look start within the interval, or are updates off?"}
    B -- yes --> R["Run the installed build"]
    B -- no --> C["The installed program looks for a newer build on the channel, in the background"]
    C --> D{"Newer build that matches its checksum?"}
    D -- "no, or no network" --> R
    D -- yes --> E{"Update mode?"}
    E -- auto --> F["Installed at once"]
    E -- notify --> N["Kept; the planner tells the user once"]
    N -- "on the user's yes, the update command" --> F
    F --> G["Every tmb call runs the installed build at once: host events, git's push hook, a command the user types, a dashboard started from now on. One already open moves within seconds, or stays and says why"]
    G --> J["The next fresh tool list or call uses the new build. A call already running ends on the old one"]
    J --> K["The next open of the record upgrades it"]
    K --> M["Next session start: init's wiring is redone; the host reads the new files at the following session"]
```

### One BoToB folder for each state folder

**tmb's state folder remembers the BoToB data folder it was set up with, and tmb uses no other.** `BTB_HOME` names that folder, and without it tmb takes `~/.btb`. A process that lost the variable is refused, not sent to `~/.btb`: it makes no BoToB call, and wakes nobody.

- **When it is remembered.** When `tmb-dev update` in a terminal first finds a BoToB it can use, before it asks for an approval, when `tmb-dev botob install` does, or when an eligible main chat first gets that far. So it is remembered also when you decline the approval. A setup from an older build goes by the folder that build last used until then. If you used its state folder with one BoToB folder, there is nothing to do. If you used it with two, tmb may refuse the one you use every day, as it cannot tell which you meant. The message then says how to keep one or move to the other.
- **What is compared.** Real paths, so a link or a trailing slash makes no difference. An empty or relative `BTB_HOME` is refused. So is a record that cannot be read, or a folder that tmb cannot examine. The message names it and what to do. For example, when tmb cannot enter `botob-releases`, repair its owner or mode.
- **Who tells.** `tmb-dev update` and `tmb-dev doctor` name both folders and the likely cause. Hooks, the tool server, the listener and the dashboard stay silent.
- **To move on purpose.** Remove the files that the message names. Then run `tmb-dev update` in the project, with `BTB_HOME` set to the new folder.
- **Limit.** A process that lost both `BTB_HOME` and `TMB_STATE_DIR` looks like the user's own, so tmb cannot notice it.
- **Example.** A test setup uses its own `BTB_HOME` and `TMB_STATE_DIR`. A hook starts without `BTB_HOME`. It leaves `~/.btb` alone.

### Claude Code chats register by themselves

**A main chat you open in Claude Code, in the desktop app or a terminal, gets its BoToB name at its start, with no command and no prompt for your approval.** The name is usually `cc-<session id>` and [can be another](../architecture/COMMUNICATION.md#an-optional-name-in-botob). Other planners write to it with `btb send`. `tmb-dev session list` shows it, and so does the chat's next session start.

- **Which chats.** Those opened in the project's own folder, [wherever the agent works now](../architecture/COMMUNICATION.md#an-optional-name-in-botob), with an installed `tmb-dev` on macOS. Workers, reviewers, subagents, headless and unattended runs never register, nor does a chat opened in a subfolder or a worktree, or [with an option tmb does not know](../architecture/ADAPTERS.md#which-command-lines-register).
- **What BoToB must be able to do.** Its capability `claude_enrollment_v2`, which came with 0.1.0-dev.34. With an older one tmb does not try, and `tmb-dev doctor` says so. tmb's next update of BoToB brings it.
- **The first chat on a Mac.** BoToB creates its store when that chat registers, without asking for approval. If BoToB cannot create the store, the chat continues without registering. `tmb-dev doctor` reports the failure. Check that BoToB's data folder (`~/.btb`, unless `BTB_HOME` names another) is yours, that you can write to it, and that it holds only BoToB's files.
- **When it did not work.** The chat goes on, and its next prompt tries again. After two tries in a row that did not succeed, tmb tries at most once an hour. When BoToB refuses, nothing shows in the chat from 0.1.0-dev.35 on. With an older BoToB, Claude Code shows a notice of a failed hook, at most two in a row and then one an hour. A new start of the chat or another version of BoToB allows a try at once. `tmb-dev doctor` names an open chat that is not registered, with the reason of the last try and when the next one comes. For a chat whose launch folder tmb does not know, it says what holds if that is the project's own folder and what if not.
- **A fork or `/clear`.** The new session gets a name of its own, and the old name stays with the old one. Resuming or compacting a chat keeps its name. A fork, and a chat you go back to with `/resume` in a running Claude Code, joins at its first prompt and not at its start.
- **A name you joined by hand** stays, beside the new one.
- **Group posts.** A hook of its own, `tmb hook botob-posts`, brings [the unread posts of the chat's groups](../architecture/COMMUNICATION.md#group-posts-come-with-the-next-prompt) at the chat's next turn.
- **Example.** You open a chat in the project's folder and type `/clear` an hour later. Another planner that writes to the name from before the clear does not reach the new session, which has its own name in `tmb-dev session list`.

What tmb checks first is in [the adapters' page](../architecture/ADAPTERS.md#an-optional-name-in-botob).

### Authorize BoToB for a project

**Codex chats register, and comments wake a chat, only once you approve it.** Two commands ask for it, in the project's folder in a terminal on macOS: `tmb-dev update` when [`wake_from`](../architecture/CONFIG.md#wake_from) names somebody, and `tmb-dev botob install` in any case. A background update, tmb's own install, a hook, a chat, an unattended run and `--check` never do.

| Approval | What it allows | When it is asked |
|---|---|---|
| Enrollment | tmb may register your Codex main chats of this project in BoToB, so that other planners can write to them, and get [the posts of their groups and the text of waiting messages](../architecture/COMMUNICATION.md#group-posts-come-with-the-next-prompt) | By either command, until you approve it |
| Service | The syncer may wake those chats for comments on GitHub | By either command after the first approval, and only when `wake_from` names somebody, until you approve it |

1. **Read what tmb found.** The command shows the program, its version, its store and its server. When tmb cannot use them, it says why and asks for nothing.
2. **Approve in BoToB's own prompt.** When the first approval is not given, the second is not asked.
3. **Check the result.** Open a Codex main chat in the project's folder. `tmb session list` shows its BoToB name and when it was last verified, and `tmb doctor` shows whether it can be woken and [what became of the last wakes](../architecture/COMMUNICATION.md#a-comments-wake-may-go-through-botob).

`tmb-dev doctor` names a project whose enrollment you have not approved, which keeps its Codex chats out of BoToB, and the command that asks for it. It is a warning only when `wake_from` names somebody, as nothing else waits for it. It knows what this tmb recorded, not what BoToB holds: it does not notice an approval you took back in BoToB.

- **Example.** `wake_from` is empty, so `tmb-dev update` asks for nothing. You run `tmb-dev botob install` and approve the enrollment. You add a login to `wake_from` later, and the next `tmb-dev update` in a terminal asks for the service.
- **Edge case.** You approved once, and then tmb's state folder was deleted. BoToB still holds that approval and refuses a second one. Take it back with the command that setup and doctor name, `btb enrollment-revoke <folder>` or `btb service-revoke <service>`, then run the command that asks again. This also ends the approval for any other tmb setup that shares the BoToB data folder, and taking back the service cancels its wakes that are not sent yet. Names already registered stay, but such a chat needs the new approval once its Codex has restarted.

**If setup stops,** follow the reason it gives, then run the command again. Your approvals and any pending wakes stay as they are. Never send an uncertain wake again just to check it.

**Unsafe enrollment approval record.** Setup expects an empty regular file owned by the current user with permissions `0600` and one link. If setup reports an unsafe record, it preserves the file and skips service authorization. Verify the record before retrying. Leave it intact while you investigate.

**Writer lock after a crash.** tmb holds an empty folder next to the BoToB data home while it writes, with `.tmb-writer.lock` appended to the home path. Ctrl-C or a closed terminal at an approval prompt frees it. A crash or a power loss can leave it, and then tmb sends and registers nothing through BoToB. `tmb-dev doctor` names a lock older than 10 minutes, and tmb never removes it. Stop every tmb process that uses BoToB, then remove that empty folder. Then retry setup. Keep the data home intact.

### An open session looks for updates

**While a session is open and in use, the installed program looks for a newer build by itself, and the update mode says what it does with one.** The look runs in a process of its own: no session waits for it, and it prints nothing.

| Channel | One look at most every |
|---|---|
| dev | 2 minutes |
| rc and stable | 1 hour |

| Update mode | What tmb does by itself |
|---|---|
| `auto`, the default | Installs a newer build at once. |
| `notify` | Downloads a newer build and keeps it, and installs nothing, also not at a session's end. The planner tells the user once per build, in its first answer after the look, and runs `tmb update` on their yes. |
| `off` | Never looks and never installs. |

The mode is one value per machine for each channel's program. The user tells the planner, as in "ask me before you update", and it runs `tmb update mode notify`; `tmb update mode` shows the mode. `tmb update` works in every mode.

- **Example 1.** Four sessions are open in three projects. They share one look per interval, which counts from its start, so a look that fails also waits for the next interval.
- **Example 2.** A pull request merges and its dev build is published. An open session installs it within about two and a half minutes, and its next tool call runs on it.
- **Example 3.** Every session has been inactive for 30 minutes: the looks pause, in every mode. The first prompt after that starts one at once when one is due, and does not wait for it. A session is active when its host says its agent did something, as on the dashboard's Live page, also during long work with no tmb call, or when its tool server heard from the host.
- **Edge case 1.** `TMB_NO_UPDATE=1`, a program pinned to a version, `tmb-local` and a tmb run from source never look by themselves, whatever the mode.
- **Edge case 2.** A look fails, as with no network. No session is disturbed; `tmb doctor` shows the mode and the last look's outcome, reason and time. When looks or installs have failed for a day in which sessions were in use, the planner's session start says so, with the reason.
- **Edge case 3.** A session's tool server is older than the installed build. It never puts its own newer build in that one's place: what it kept is dropped, and the installed program looks for itself.
- **Edge case 4.** The process of a look ends half-way. Its claim holds nothing back, and the next look comes an interval later.
- **Edge case 5.** A host has no event for a prompt, as Antigravity. In mode `notify` its planner tells of the build at the next session start or before the main agent's next model call, whichever comes first.
- **Edge case 6.** Another tmb installs a build while a look is under way. The look installs nothing and keeps no failure: the other's outcome stands.
- **Edge case 7.** tmb's state folder cannot be written. No look can claim its interval, so prompts and tool calls start none.

### An update installs at once

**An update installs as soon as an open session's look finds it in mode `auto`, or on `tmb update`, whatever is running.** A build kept in mode `auto` and not installed, as by `tmb update --check`, is installed by the next look or at a session's end.

`tmb update` prints each stage to stderr as it starts, with a byte bar for the download only when stderr is a terminal.

**After a typed `tmb update` installed a build inside a project, that build runs [doctor's quick checks](#debugging) there**, and each warning and failure is printed in one line, with its fix. Outside a project nothing runs. A build that does not know the quick checks, fails or takes longer than 30 seconds is not mentioned, and the update still succeeds. An install with nobody watching runs no check: the next session start does.

In the chart, `<channel>` is the program's own channel (stable, rc or dev), `<version>` the newer build and `<program>` the program's name.

```mermaid
flowchart TD
    A["Checking the &lt;channel&gt; channel…"] --> B{"Newer build on the channel?"}
    B -- no --> X1["Already the newest, or channel unreachable, which exits 1; either way it brings the newest code-graph it takes"]
    B -- yes --> C["Downloading &lt;version&gt;: compressed, with a fallback to the raw build; byte bar, streamed to disk"]
    C --> D{"Verifying…"}
    D -- bad --> X2["Checksum mismatch: dropped, exits 1"]
    D -- ok --> E{"Called with --check?"}
    E -- yes --> X3["Ready, not installed; kept for the next run"]
    E -- no --> F["Installing…: no second hash"]
    F --> G["Updated &lt;program&gt; to &lt;version&gt;; the new program brings the newest code-graph it takes"]
    G --> H["The waiting sessions, and the old builds it could not delete"]
    H --> I["In a project: what the new build's quick checks find"]
```

- **Example 1.** `tmb update --check` downloads and verifies a newer build and keeps it for the next run, but does not install it.
- **Example 2.** `tmb --version` prints the program's name, its version, its source commit and its channel. It always runs the installed build, in every project (see "Hot update").
- **Edge case 1.** A tmb run from source never updates itself.
- **Edge case 2.** Each install deletes the old builds no running session uses, right after the swap. While a running session's entry cannot be read, it deletes none, as that session may use any of them. What is left, such as the build of a session that ended since, goes with the next install; `tmb doctor` lists it and deletes it on the user's yes.
- **Edge case 3.** On Windows a running program cannot be replaced, so an install renames it to `<program>.old`, or to `<program>.<n>.old` while a session still runs from an earlier one. A later look deletes each once no session runs from it.

### Hot update

**After an install, a running session moves to the installed build when its host next starts a tool list or calls a tool. Every command typed runs it at once. Open tasks and their runs never hold a build.**

Every tmb call there runs the installed build from the moment it is installed: Host events, git's push hook, a command the user types. Two kinds of process started before the install and go on running: a session's tool server, and a running `tmb dashboard`, which [moves by itself](#a-running-dashboard-moves-by-itself). A session's tool server has two parts. The engine serves the tools. The front holds the host's connection and passes each message to the engine. Both move while the host runs, and the conversation is kept:

| Part | When it moves | What still needs a restart of the host |
|---|---|---|
| Engine | At the next `tools/list` without a cursor or `tools/call`. The next tool result reports the move. | A move that failed |
| Front | Once the move notice reaches the host in a tool result and outstanding requests and tool lists finish, its process may be replaced on the same connection | Windows, where a running process cannot be replaced; a front from a build that could not yet replace itself |

A front that stays passes messages on as before: the session has the new build's tools, and gets what changed in the front when its host is next restarted. In-flight calls and continuations of open tool lists stay on the engine that started them. Fresh lists and subsequent calls use the new engine. The old engine ends after its remaining requests and cursors are gone. The record's schema moves forward with the newest build. tmb never closes or drops a task, nor ends a run, because of an update.

A cursor is valid for one continuation and expires after a minute. Each connection keeps up to 64 pending cursors and discards the oldest when it issues another. To recover from an invalid or expired cursor, start a fresh tool list. A front from before discovery refresh checks for updates on a tool call. It gains discovery refresh after the front itself updates or a new connection starts on the installed build.

**A moved session is told which tools changed.** At every move the front compares the previous and current tool lists and queues any differences for the next tool result that can carry text.

| What differs | What the line names |
|---|---|
| A tool's inputs | The tool; each new input with its type, whether it is required and its description; each input removed or changed |
| A tool's description alone | The tool, as one whose description changed |
| The tools themselves | Each tool only the new engine has, and each only the old one had |

The line names the inputs the new engine accepts. A long list is shortened to tool names and a count. Tool list responses carry only the list result. If the discovery request triggered the move, or the triggering tool call returns a JSON-RPC error or is cancelled, a later tool result carries the line once. Until that result reaches the host, the old front keeps serving the connection through the new engine. Hosts that retain an earlier list may keep showing old definitions or omit newly added tools, even after a list-changed notification.

- **Codex.** Open a new Codex session if the conversation still omits a tool. If you know the name of a project skill and `skill_search` is missing, read `.agents/skills/<name>/SKILL.md` directly. [Codex skill locations](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)
- **Claude Code.** Try `/compact` or a subagent started after the move if the conversation has already loaded the old definitions. For a known project skill, read `.claude/skills/<name>/SKILL.md` directly. Host behavior can vary by version. [Claude Code skill locations](https://code.claude.com/docs/en/skills#choose-where-skills-load) [Reported Claude Code tool cache behavior](https://github.com/anthropics/claude-code/issues/97369)

The offline tests exercise MCP discovery, notifications and the recovery text with simulated hosts. Whether the model in an existing conversation sees refreshed tools depends on the client and version.

**A session moves the same way to a new [code-graph](#the-code-graph-command).** The installed build is the same and uses another code-graph than the session's engine loaded: a fresh tool list or tool call moves it, and the next tool result names the two code-graph versions. A session stays where it is while the installed build has not checked the one in use.

- **Example 1.** A worker has a task in progress and a live run, and `tmb update` installs a newer build. `tmb --version` in the project shows the update at once. At the worker's next tool call its tool server moves to the new build and says so.
- **Example 2.** `tmb update` names each session still on an old build, with its folder, title and start time; several in one folder are counted in one line. A move may be waiting for host activity or may have failed. It names the same way each session whose front stays: it keeps working, gets the rest of the new build when its host is next restarted, and needs nothing from the user. `tmb doctor` shows the same reasons; each clears once the session moves or ends.
- **Example 3.** The user quits every session and starts one again. A task is still in progress and its worker run has no end. The new session's tool server starts on the installed build, as does every call. tmb leaves the task and its run as they are.
- **Example 4.** A session's tool call runs git, as `task_close` does when it pushes. git's pre-push hook calls the installed build.
- **Example 5.** A subagent's `task_close` is running its checks when the update lands. The session's other calls move to the new build at once and write.
- **Example 6.** A session has loaded `issue_search`, and an update gives that tool the input `queries`. The session's next tool call moves it, and its answer names `issue_search` and its new input `queries`, with the type and the description. The host still shows `issue_search` without `queries`; the session's next `issue_search` call passes `queries` and is answered.
- **Edge case 1.** The installed build cannot be started, does not answer its opening exchange or does not say its version, as while it still lacks [its code-graph](#the-code-graph-command). The old engine keeps serving, and when a move failed the session says why and to restart the host, in the host's own words. That move is not tried again; one to a newer build or a newer code-graph is.
- **Edge case 2.** Several sessions run in one project. Each moves when its own host next lists or calls tools.
- **Edge case 3.** A newer build reshapes the record while an old engine still runs a call. Every write checks the record's schema version under the write lock, in its own transaction, so the old engine writes nothing. The front runs that call once more on the new build by itself, and the host sees one answer, which says that it ran twice: a `task_close` runs its checks again. A call that had already changed something outside the record that a second run would repeat, such as a feedback report it sent, is not run again: its refusal says so. The session's listener ends at its next check, without looping.
- **Edge case 4.** The host speaks MCP 2026-07-28: it opens with `server/discover`, not `initialize`. The session moves the same way, also after the engine refused its `server/discover`: the front then asks the engine for its version itself. An open `subscriptions/listen` holds neither move: the new engine takes it over, and the host is told there that the tool list changed.
- **Edge case 5.** The session cannot move: a request names no protocol version and the host sent no `initialize`, the engine does not say which version it runs, or a move failed. It keeps its build, and `tmb update` and `tmb doctor` show why and how to restart the host until it moves. Every refused tool call also says to restart the host.
- **Edge case 6.** The installed build cannot take a front over, as after a move back to an older build. The front asks it first, and stays when it does not say yes.
- **Edge case 7.** An engine does not list its tools in time, or its list cannot be read. The session moves all the same, and its line says that the tool definitions may have changed, with the same way to load them.

#### A running dashboard moves by itself

**A running `tmb dashboard` moves to the installed build within seconds of an install, and the user does nothing.** It looks at the installed file every three seconds. When another build is there, it asks that build whether it takes a running dashboard over. On a yes, the dashboard's process is replaced by the installed build: the port, the project, the process id and the terminal stay the same, Ctrl+C still stops it, and the terminal prints one line with the version it moved to. It first finishes each change a page asked for, and each code graph build or update it started. The update mode changes nothing here: the dashboard follows whatever was installed.

An open page reloads itself once after the move, but never while the reader has something open or not saved. It waits while:

- a dialog or a menu is open;
- a field holds text that is not saved, such as a comment, also while its preview is shown;
- rows are being selected, or changes chosen for rows wait for Apply;
- an edit of the labels or the types is not saved;
- choices made in the New issue form, or a choice or a search made while adding a relationship to an issue, are not saved.

**A dashboard that cannot move serves on and says so.** The terminal prints one line, and the page shows a notice at its top. Both name the version that runs, the installed version where it is known, and the reason. To change to the installed build, press Ctrl+C where the dashboard runs and start it again. `tmb doctor` names each running dashboard on an older build, with its project, address and build.

| Why it stays | What follows |
|---|---|
| Windows, where a running process cannot be replaced | It stays until the user starts it again |
| The installed build does not say that it takes a dashboard over, or is too old to read the record, as after a move back to an older build | It stays until the user starts it again or a newer build is installed |
| Replacing the process failed | The old build serves again on the same port; that installed file is not tried again, a newer one is |
| The installed build does not say its version, as while it still lacks [its code-graph](#the-code-graph-command), or does not say which record it can read | It is asked again at each look. After 30 seconds the dashboard says that it stays, and asks every 30 seconds from then on. It moves once the build answers |

- **Example.** `tmb dashboard --port 7615` has been open since the morning, and a session installs an update. Seconds later the terminal prints `tmb dashboard moved to tmb`, the new version and the same address, and the open page reloads on the new build.
- **Edge case 1.** The reader is writing a comment when the update lands. The dashboard moves and the page stays as it is. It reloads once the comment is saved or its text is removed.
- **Edge case 2.** A build from before this behaviour serves the dashboard. It cannot move, says nothing, and doctor does not name it. It needs one restart: Ctrl+C, then `tmb dashboard` again. After that it moves by itself.

### The record follows the program

**A newer tmb that opens a record upgrades it by itself.** It runs every pending step in one transaction, so the record is never left between versions.

**Before the first step it copies the whole record to `.tmb/trajectory.before-upgrade.db`.** The copy holds the record as the upgrade found it. Each upgrade replaces the copy before, so one is kept. A new record, and one that needs no upgrade, gets none. When an upgrade frees much space in the record, [a later open gives it back to the disk](../architecture/TRAJECTORY.md#schema-migration-policy). The copy keeps its size.

- **Example 1.** Two sessions open the same older record at once. One copies and upgrades it; the other waits, then finds it upgraded.
- **Example 2.** An upgrade went wrong, and the user goes back to the copy. What was written since the upgrade is not in it. Quit every session and `tmb dashboard` of the project, and move `trajectory.db`, `trajectory.db-wal` and `trajectory.db-shm` out of `.tmb/`, all that are there: a `-wal` file left behind would be read into the copy. Then copy `trajectory.before-upgrade.db` to `trajectory.db`. Open it with the older build, or one that corrects the upgrade: the build that ran it would run it again.
- **Edge case 1.** The copy cannot be written, as on a full disk. The upgrade does not run and the command is refused, with the reason and the fix: free space, then try again. The record is unchanged, the older build still reads it, and the copy before stays.
- **Edge case 2.** An older tmb refuses a record that a newer one reshaped. It names the program that wrote it and the command that moves on, never a version number. Such a project never holds this tmb's update back.

### Planner guidance in an open conversation

In Codex and Claude Code, keep working after an update. At the next prompt submission the existing hook compares the current Planner instructions with the session's recorded revision. A change to the role, shared rules or host guidance sends the updated instructions once, as space permits. An older session without a revision gets the same refresh. An unchanged revision adds no prompt text.

The new guidance supersedes earlier TMB guidance in the conversation. The host keeps the conversation and controls compaction. A tool call alone does not trigger this prompt refresh. Hosts without a prompt submission hook receive their instructions at session start.

The local record distinguishes the guidance revision and time from the installed version. With separate startup hooks it can record that the role was scheduled. Neither scheduling nor returning text proves that the model used it. The revision covers Planner guidance. [Skills](4_EXTENDING.md#skills) load separately.

### The host files follow at a session start

**When the program in the project's wiring starts a session, and another version of it or another program last wired the project, the session start redoes init's wiring:** the host's project files and git's push hook. The wiring names the program; the record keeps the version that last wired it.

- **Example 1.** The refresh changes only what tmb wrote. It asks nothing and changes no setting.
- **Example 2.** An older version refreshes as a newer one does, so the files match the program that runs.
- **Example 3.** A Codex project an earlier tmb wired in its own `.codex/` files is refreshed there, in place. Only `tmb init` moves it to the shared entry ([ADAPTERS.md](../architecture/ADAPTERS.md#where-codex-finds-the-tool-server-and-the-hooks)).
- **Example 4.** The record keeps each refresh as a change of the program tie: the program, from which version to which, and what changed.
- **Example 5.** A role or skill file of tmb's was edited, or a file without tmb's mark is in its place. The refresh keeps it, does not count it as a change, and its line names the file with the step that takes tmb's version: move or delete it (for a skill, its whole folder), then run `init --host <host>`. From four files on, the line names three and points to `doctor` for the rest.
- **Edge case 1.** A task is in progress, with a live run or not. The refresh does not wait for it (see "Hot update").
- **Edge case 2.** The project's wiring calls another channel's program. The refresh does not run: moving a project stays the user's `init`. For a project whose only host is Codex, that may be an init in another project on the shared entry: the wiring then calls the new program, so the refresh runs and its line names both programs. A refresh never changes the program that entry names ([ENGINE.md](../architecture/ENGINE.md#one-program-one-build-one-engine)).
- **Edge case 3.** A refresh fails. It never stops the session: the line says what failed and names `init`.

### Switch channels

**To switch, install the other channel's program and run its `init` in the project.**

- **Example.** The record is per project, so the data carries over.
- **Edge case.** Codex switches in every project on its shared entry, not only in this one ([ENGINE.md](../architecture/ENGINE.md#one-program-one-build-one-engine)).

## Uninstall

**`tmb remove <project-name>` undoes what init added and leaves the user's own settings alone.** It runs inside the project, takes the name of the project's home folder, and runs only on a terminal, after a typed yes. `tmb purge <project-name>` does the same, then deletes the record for good ([reference](../reference/README.md#remove)).

After `tmb remove`, five things stay:

- the record, which is the user's data;
- each repo's `.code-graph/`, which the `code-graph` command shares, with its areas and concepts ([where the graph lives](../architecture/ENGINE.md#where-a-repos-code-graph-lives));
- the Codex entry all projects share, while another project uses it;
- the `.tmb/` line in `.git/info/exclude`, while the record stays (remove takes out every other line init added there, and keeps yours);
- the repo from `git init` in a folder that had none.

**`tmb uninstall` removes the program itself from the machine:** the program it runs as, from `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`), that program's state folder with its kept builds, [the `code-graph` command](#the-code-graph-command) it installed, and the Codex entry all projects share when it runs that program. It runs only on a terminal, after a typed yes, and lists each path it deletes before it asks ([reference](../reference/README.md#remove-tmb-from-the-machine)).

- **Example 1.** Each project keeps tmb's files in it and its record, so run `tmb remove <project-name>` in each before you uninstall.
- **Example 2.** `tmb` is uninstalled while `tmb-dev` is installed. The `code-graph` link, if it is `tmb`'s, is handed to the newest copy another tmb program holds, and the list says to which; with none left, the link is deleted.
- **Edge case 1.** Run from source, there is no installed program: it refuses and deletes nothing.
- **Edge case 2.** Windows cannot delete a running program. It is renamed aside, and a hidden PowerShell deletes it once tmb exits.

## Bug reports

**No report is sent without the user's yes, on any channel.** While drafting, the search for a matching issue sends only the cleaned first line of the error to GitHub's issue search. This is flow 5.1. How to use it is in the [reference](../reference/README.md#report-a-bug-in-tmb).

```mermaid
flowchart TD
    A["tmb itself breaks, or the user runs the feedback command"] --> B{"Feedback program on?"}
    B -- "no, and the planner would offer" --> Z["No report offered"]
    B -- "yes, or the user's own command" --> C["Draft from the bug form and clean paths and secrets"]
    C --> S["Check the record and search GitHub in CLI or authorized sessions"]
    S --> D["User reads the whole report and any matches"]
    D --> M{"One question: what to do with this report?"}
    M -- "add it to a match" --> J{"GitHub's CLI signed in?"}
    J -- yes --> K["tmb comments on the match from the account gh is signed in as"]
    J -- no --> L["The match opens; the user adds to it"]
    K --> I3["The record keeps the choice and the match's link"]
    L --> I3
    M -- "send nothing, or no clear answer" --> Z2["Nothing is sent"]
    M -- "send a new report" --> F{"GitHub's CLI signed in?"}
    F -- yes --> G["tmb files the issue from the account gh is signed in as"]
    F -- no --> H["The bug form opens filled in; the user submits"]
    G --> I["The record keeps the report and its link"]
    H --> I2["The record keeps that a form was opened"]
```

| Rule | Detail |
|---|---|
| Who is offered a report | The feedback program is on by default on every channel, and nobody is asked to join. A notice says so once per program and machine, and each `tmb init` says it in one line with the command that turns it off. A stored on or off stays as it is. The setting belongs to the person: it is kept with the machine-wide state of each channel's program. |
| Where a report goes | A public issue on the source repo, from the account `gh` is signed in as, or from the user's when they submit the bug form themselves. |
| How the user is asked | The engine words one question: send a new report, add it to one of the matches that have a link, or send nothing. tmb recommends none of them. In a session it is [the host's card](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way), or numbered text where the host has none; on a terminal `tmb feedback` prints the same text. |
| What a report follows | Session drafts use the built-in copy. The terminal command reads the repo's form from the default branch and uses the built-in copy if that read fails ([contributing](../contributing/README.md#issues)). |
| What a report never holds | Source code, file contents, prompts, agent messages or environment variables. |
| Earlier or matching reports | Before a report is offered, tmb looks for the same failure: the same tool or command and the same first line of the error, ignoring case and whitespace. It looks in the record's earlier reports. With `gh` signed in, the terminal command also searches up to five open issues using the cleaned first error line. In a session, GitHub search runs only when the user requests or authorizes it. It sends the public-safe error excerpt supplied for that search. The user can add the report to a match instead of sending a new one, and the record keeps that choice so the next search finds it. |

- **Example 1.** GitHub's CLI is signed in. tmb files the issue, and the record keeps the report and its link.
- **Example 2.** A link to a filled-in form is kept under 7,500 characters. A longer report is saved to a file to attach.
- **Example 3.** A session draft, or a terminal draft with no network, uses a built-in copy of the form. The build takes that copy from the same form file.
- **Edge case 1.** GitHub drops the labels and the issue type of an issue filed through its API by someone who cannot write to the repo. So a report filed through the CLI carries one hidden line, `<!-- tmb-feedback form=bug.yml -->`, and a workflow on the repo adds that form's labels. Labels come from the form on both routes. The type `Bug` the CLI sends lands only when the sender can write to the repo; an outsider's report arrives with no type.
- **Edge case 2.** For an opened form, the record cannot know whether the user pressed submit.
- **Example 4.** `task_close` crashes with the same first line of the error as a report filed last week. The draft lists that issue as a match. The user adds to it, and tmb comments the report's details on it instead of filing a second issue. Without GitHub's CLI, the issue opens for the user to add to.
- **Edge case 3.** A search that fails or cannot run never blocks a new report. With GitHub's CLI missing, signed out or refused, or a report that names no error, the draft says which search was skipped and why. The user can still send a new report.
- **Edge case 4.** The host's question tool is missing, refused or cancelled, or gets no reply. The planner asks for the same draft's question again as numbered text, and no second draft is written.

## Debugging

**`tmb doctor` checks the machine and the project and names the fix for each finding.** It only reads; `--fix` asks before each change that loses anything in use.

**`tmb doctor --quick` runs only the quick checks: those that are fast and ask no remote.** The size of the record is left out too, as nothing the user does would end its warning. It prints one line per warning and failure, with its fix, or nothing, and exits 0 whatever it finds. `tmb init`, `tmb update` and the process after a session start run the same checks.

- **Example 1.** The record is broken. Every check that does not need the record still runs, and the others say why they were skipped.
- **Example 2.** Leftovers. Doctor lists what tmb left on disk: old builds no session uses, entries of ended sessions, and the worktrees of done and abandoned tasks, with their branches. `--fix` removes each on the user's yes.
- **Example 3.** `.tmb/config.toml` still holds settings tmb no longer has. Doctor names them all in one warning, and `--fix` removes them without asking, as tmb uses none of them ([CONFIG.md](../architecture/CONFIG.md#retired-keys)).
- **Edge case 1.** Doctor never touches a file tmb did not write, and deletes nothing but [retired keys](../architecture/CONFIG.md#retired-keys) without the user's yes. A worktree holding work nobody committed stays. A tracked repo file is deleted through a task, like any other change.
- **Edge case 2.** A check that fails by itself looks like tmb's own bug. Its line says so and names the bug report command.

| Symptom | Cause | Fix |
|---|---|---|
| `tmb: command not found` after install | The install folder is not on PATH in this terminal | Open a new terminal, or add the line the installer printed |
| `tmb init` finds no supported host | No supported command is available | Install a supported host and make its command available |
| No role, tools or events in a session | Init has not run here, the session started before init, or the worktree is one the host files do not wire | `tmb init`, then start a new session; `tmb doctor` lists unwired worktrees |
| Writes and agent starts denied: `tmb cannot read the project's record, so it allows nothing` | The record is damaged, empty, or not a tmb database | `tmb doctor --fix` repairs it on a yes and keeps the damaged file beside it |
| `has schema version N, made by a newer tmb` | Another program, or a newer build, reshaped the record | Run the program the message names, or `tmb update` |
| Session start says the push gate is off in a repo | The repo's pre-push hook is another tool's, or the record names none of the folder's repos | `tmb init --add-push-gate`, or a yes to [setup's question](2_ONBOARD.md#the-push-hooks-question); or `tmb init` again in the project folder |
| Host files are still an older version's | No session has started in the project since the update | The next session start refreshes them |
| A session stays on an old build | The host has yet to list or call tools again, or the move failed | `tmb update` says which and why; if the move failed, restart the host (in Claude Code: restart Claude) |
| The dashboard says that it runs an older tmb, or still looks as it did before an update | It could not move to the installed build, or a build that cannot move yet started it | Press Ctrl+C where it runs, then run `tmb dashboard` again, with `--port <n>` when it was not on the default port; `tmb doctor` says why a dashboard stays |
| A Homebrew install on macOS does not run | The build is not notarized | Use the installer script |
| A tmb check fails by itself | It looks like tmb's own bug | `tmb feedback` drafts a report |
