# Install, upgrade and session start

Flows 1.1, 1.2 and 5.1 of [FLOWS.md](FLOWS.md), in the order they happen: tmb gets onto a machine and into a project, each session starts from the record, updates land, and the Human finds what broke. The commands to type are in the [reference](../reference/README.md).

```mermaid
flowchart TD
    A["Human runs the installer script"] --> B{"Download matches its checksum?"}
    B -- no --> X1["Nothing is installed"]
    B -- yes --> C["Program lands under its channel's name"]
    C --> D["Human runs init in the project"]
    D --> E{"Claude Code installed?"}
    E -- no --> X2["Init stops and changes nothing"]
    E -- yes --> F["Record created, Claude Code wired, push hook added, code graph indexed"]
    F -- "Human opens Claude Code in the project" --> H["Session start: the role and the open work"]
    H --> I{"Record readable?"}
    I -- no --> X3["The session goes on; the gates deny until it is fixed"]
    I -- yes --> J{"Settings empty?"}
    J -- yes --> K["2.1 First contact"]
    J -- no --> L["Normal planner turn"]
```

An unattended first contact stores the base branch, the checks, the shared folders and the branching strategy, and leaves issue sync and the models to the Human. While issue sync is unanswered, each session start names it in one line, with how to answer it ([2_ONBOARD.md](2_ONBOARD.md#the-planner-onboards-by-itself)).

## Install: one program, three channels

**tmb is one compiled program per platform, installed by the installer script.** It is not a plugin of Claude Code, and the script is the only supported way to install it.

- **Example 1.** The program holds the engine, the command line, the tool server, the dashboard's pages and the Claude Code adapter. Nothing else is installed first: no Node, no package install.
- **Example 2.** The script needs no login. It checks the download against the published checksums and refuses on a mismatch.
- **Example 3.** One program serves the whole machine. Only the project's data (the record, its code graphs, the task worktrees and its config) and the Claude Code wiring are per project.
- **Edge case 1.** The packaging test comes first: one compiled file must run on all three platforms with no network, open the record, parse code and answer a tool call from Claude Code.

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

**A project runs the program that initialised it.** Claude Code's events, the tool server and git's push hook all call that program.

- **Example 1.** Every printed command names the running program. A project set up by `tmb-dev` is told to run `tmb-dev init`.
- **Example 2.** A test builds tmb as `tmb-dev` and fails on any printed `tmb <command>`.
- **Edge case 3.** Running another program's `init` moves the project, in either direction, whenever that program can read the record. The record keeps every move.

**Releases are plain downloads** from one public repo, separate from the source repo. What publishes each channel is in [RELEASE.md](../contributing/RELEASE.md).

- **Example.** The source repo's README offers stable only. It links to the release repo for rc and dev.

## Operating systems

**tmb runs on macOS, Linux and Windows.** After each rc or stable release, CI runs the published installer on all three.

| OS | Builds | Installer | Notes |
|---|---|---|---|
| macOS | arm64, x64 | `install.sh` | Signed ad hoc |
| Linux | x64, arm64 | `install.sh` | |
| Windows | x64, native | `install.ps1` | git's hooks run under Git for Windows' own sh |

- **Example.** Offline, the engine, the record, the code graph and the dashboard still work. Whether the agents run offline depends on Claude Code and its models.
- **Edge case: macOS signing.** Homebrew marks its downloads as quarantined, and macOS refuses to run a quarantined program that is only signed ad hoc. So a Homebrew install on macOS installs, then does not run. The installer script works because curl does not quarantine. It is the only route on macOS.
- **Planned (trustmybot/tmb#91).** The release workflow signs the macOS files with a Developer ID and has Apple notarize them.

## Package managers

**Planned (trustmybot/tmb#91): package managers are added beside the installer scripts, and tmb keeps its own updater on every route.** The manifests and the publishing step are built; the tap, the bucket and the winget package do not exist yet, so the installer script is the only supported route.

| Where | Route | Channels |
|---|---|---|
| macOS and Linux | tmb's own Homebrew tap, as a cask. On macOS it waits for notarization. | `tmb`, `tmb@rc` and `tmb@dev` |
| Windows | tmb's own Scoop bucket, then winget's community list | Scoop: `tmb`, `tmb-rc` and `tmb-dev`. winget: one package per channel. |
| Linux without Homebrew | The installer script | |

- **Example 1.** The cask sets `auto_updates`, and the winget package refuses winget's own upgrade. tmb's updater does the updating.
- **Example 2.** A manifest is a template in the source repo. A release fills in its version and checksums, then pushes the cask to the tap and the Scoop manifest to the bucket. The winget manifests are kept with the workflow run, for a submission.
- **Example 3.** Homebrew gets a cask, not a formula. A formula would not avoid the macOS quarantine, and Homebrew allows no formula name such as `tmb@dev`.
- **Edge case.** A release that is not the newest on its channel leaves the tap and the bucket alone.
- **Planned (trustmybot/tmb#91).** The Human creates the tap, the bucket and their token, and submits to winget. While any of them is missing, the publishing step skips and the release still succeeds.

## What init writes

**`tmb init` prepares a project and asks nothing** ([2_ONBOARD.md](2_ONBOARD.md#init-asks-nothing)). It finds Claude Code and has the adapter wire tmb in ([ADAPTERS.md](../architecture/ADAPTERS.md)).

| Init writes | Where |
|---|---|
| The record and one code graph per repo | `.tmb/` |
| Claude Code's project files | The project |
| git's pre-push hook | Each repo tmb works in |
| Ignore lines | `.gitignore` |

The limits on each are in [ENGINE.md](../architecture/ENGINE.md).

- **Example 1.** Init leaves the settings empty. It ends by saying so and how they get filled ([2_ONBOARD.md](2_ONBOARD.md)).
- **Example 2.** Claude Code is not installed. Init stops, says it needs Claude Code and changes nothing.
- **Example 3.** Init installs git's pre-push hook; session start does not. A repo marked exempt gets none, and a hook that is another tool's is kept ([3_GIT.md](3_GIT.md)).
- **Example 4.** A tmb file you edited is in the way. Init keeps it, writes everything else and names it in `.tmb/init-conflicts.log` with how to settle it, then exits 1. Its last line names the log; the planner reads it and asks you. The session start names the file too, while the log holds it ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).
- **Edge case.** Run again, init replaces only what tmb wrote. It takes out what this version does not wire: role files for roles it does not have, and hooks under an event it does not use. The Human's own entries stay. Files marked as written by `tmb setup` count as tmb's. A file of tmb's that the Human edited is kept, init says so and exits 1 with the log, and the session start names it ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).

## Session start

**The role comes from the engine, every time.** Claude Code raises its session start event. The engine answers with the role, the open work from the record and the project's layout from the code graph. It answers in two texts, the role and then the project's state, because Claude Code caps how much one answer may add. The role is never cut; the state is cut to fit.

- **Example 1.** Claude Code raises the event again on resume, clear or compaction. It gets the same answer, so a session resumes from the record and needs nothing from the conversation before it.
- **Example 2.** The settings are not set. The session start lists them and what tmb found, and the planner's onboarding skill takes it from there: first contact ([2_ONBOARD.md](2_ONBOARD.md)).
- **Edge case.** The engine cannot read the record. A session start never fails and never blocks: it gives the role and one line naming the problem, and the gates deny until it is fixed ([ENGINE.md](../architecture/ENGINE.md#gates-fail-closed)).

What else a session start does:

| Rule | Detail |
|---|---|
| Which record | The nearest record in the session's folder or a folder above it. |
| The remote first | Before the state is read, tmb reads what changed on the remote, so the open work is fresh ([TRAJECTORY.md](../architecture/TRAJECTORY.md#when-the-syncer-runs)). It waits a few seconds at most: a slow or unreachable remote leaves the record as it is, and the start goes on. The role's text never waits for it. |
| One line per finding | The engine states, in one line each: a host-file refresh, what `tmb doctor` would find ("N things need a look"), each pull request that ended since the last session, and a repo whose push gate is off. It runs only doctor's quick checks, asks git and not GitHub, and says nothing when there is nothing to say. Each line is a fact; the planner's role says to tell the Human in one line, or to name it in its answer in an unattended run. |
| Open tasks | For each task in progress, in review, approved or failed, one line when something changed since its newest run: the base moved, its worktree or branch is gone, or tmb's version or the branching strategy changed. Each line says what the planner may do. At most 5 lines, then "and N more: tmb doctor", which gives them all. It reads only ([3_TASKS.md](3_TASKS.md#debugging-a-stuck-task)). |
| It tidies | With no task in progress, and no task in review without a pull request yet (a task on its own branch waiting on its open pull request does not hold it back), tmb tries again to remove the worktrees that done and abandoned tasks kept. |
| Unattended runs | A run with no one to answer is told so first; what the planner does then is in its role ([ENGINE.md](../architecture/ENGINE.md#unattended-mode)). |
| Claude Code's own instruction file | tmb never writes it. |

## Upgrade

**An install follows one channel and updates itself. A running session keeps the build it started with while one of its own tasks is open, and while another session's task is open unless the new build keeps the record's shape,** so a task never meets a new build half way.

```mermaid
flowchart TD
    A["Session start"] --> B{"Looked within the hour, or updates off?"}
    B -- yes --> R["Run the installed build"]
    B -- no --> C["Look for a newer build on the channel, in the background"]
    C --> D{"Newer build that matches its checksum?"}
    D -- "no, or no network" --> R
    D -- yes --> E["Keep it"]
    E --> F["Installed at a session's end, or by the update command"]
    F --> G{"A session still running in a project?"}
    G -- no --> K["The next open of the record upgrades it"]
    G -- yes --> T{"A task in progress there?"}
    T -- "one of its own" --> H["That session and its project keep their build"]
    T -- "only other sessions'" --> O["It moves only to a build with the record's schema; the project follows"]
    T -- no --> P["The session keeps its build; every other tmb call there runs the new build"]
    O --> J
    H --> I{"Its next tool call, with none of its own tasks in progress?"}
    P --> I
    I -- no --> H
    I -- yes --> J["Its tool server moves to the new build and says so"]
    J --> K
    K --> L{"Next session start: no task in progress?"}
    L -- yes --> M["Init's wiring is redone; Claude Code reads it from the session after"]
    L -- no --> N["Waits, and says so"]
```

### An update installs at once

**An update installs at a session's end or on `tmb update`, whatever is running.**

`tmb update` prints each stage to stderr as it starts, with a byte bar for the download only when stderr is a terminal.
In the chart, `<channel>` is the program's own channel (stable, rc or dev), `<version>` the newer build and `<program>` the program's name.

```mermaid
flowchart TD
    A["Checking the &lt;channel&gt; channel…"] --> B{"Newer build on the channel?"}
    B -- no --> X1["Already the newest, or channel unreachable"]
    B -- yes --> C["Downloading &lt;version&gt;: compressed, with a fallback to the raw build; byte bar, streamed to disk"]
    C --> D{"Verifying…"}
    D -- bad --> X2["Checksum mismatch: dropped, exits 1"]
    D -- ok --> E{"Called with --check?"}
    E -- yes --> X3["Ready, not installed; kept for the next run"]
    E -- no --> F["Installing…: no second hash"]
    F --> G["Updated &lt;program&gt; to &lt;version&gt;"]
    G --> H["The waiting sessions and the old builds"]
```

- **Example 1.** `tmb update --check` downloads and verifies a newer build and keeps it for the next run, but does not install it. `TMB_NO_UPDATE=1` turns updates off.
- **Example 2.** `tmb --version` prints the program's name, its version, its source commit and its channel. In a project that stays on an older build it prints that build's line, then the installed build and that the project waits for a live run to end, then what holds it and how to free it (see "A running session keeps its build").
- **Edge case 1.** A tmb run from source never updates itself.
- **Edge case 2.** tmb never deletes an old build by itself. It says how many old builds no session uses and their size. `tmb doctor` lists them and deletes them on the Human's yes.

### A running session keeps its build

**Only a live run holds a build.** A run is live when it has no end and its session's process still runs. A session stays on its build while one of its own tasks has a live run, and its project stays on that build while a session there does, until one session there moves. Every tmb call there then runs that build, except `tmb dashboard` (see below): Claude Code's events, the tool server, git's push hook, a command the Human types. The record keeps its shape and the host files stay as they are until the session moves.

A task in progress with no live run holds nothing, whoever made it: one whose runs have all ended, one whose run's session has ended, and one that has no run. tmb tells a session's process by its lease, the file each running tool server keeps, which is cleared once the process ends, and maps a run to a lease by the host session, counting the sessions that session started. A run that names no session never holds. With no session of the project running, a session start, the tool server's next call and every typed command run the installed build, whatever tasks are in progress. A task is the session's when a live run of it is the session's. A session with only other sessions' live runs moves only when the new build keeps the record's schema version, which tmb reads from the installed build before starting its tool server, so the move upgrades nothing. A schema version tmb cannot read counts as a reshape: the session then waits until no other session has a live run.

- **Example 1.** The session has no live run. Every other tmb call in its project runs the new build at once, so `tmb --version` there shows the update. At its next tool call the session's tool server moves to the new build by itself, says so, and keeps its conversation.
- **Example 2.** One of its own tasks has a live run. The session and its project stay on its build. `tmb update` names each session still on an old build, with its folder, title and start time, and why it waits; several that wait alike in one folder are counted in one line. At each tool call that does not move, the session records one reason it waits: a call of its own is still running, one of its own tasks has a live run, another session's task has a live run and the installed build's record schema differs from the record's (both versions named), the installed build's schema cannot be read, or the record cannot be read. `tmb doctor` and `tmb update` show that reason; a session from a build that records none shows the move rule's answer at the time. The reason clears once the session moves.
- **Example 2a. A task nobody runs.** The Human quits every session and starts one again. A task is still in progress in the record, and its worker run has no end, but the session of that run is gone. The new session holds nothing and no live run does: every tmb call in the project runs the new build, and the session's tool server starts on it. tmb never closes or drops that task, nor ends its run; it only stops counting it.
- **Example 2b. What holds a pinned project.** In a pinned project `tmb --version` and `tmb doctor` print, below the old build's own output, the installed build and the old build's name, then one line per session with a live run of its own and the tasks with a live run, and the way out. `tmb update` prints the same under each project that still waits.

  ```text
  tmb 0.1.0-dev.450 is installed; this project stays on 0.1.0-dev.448 while a session there has a live run, and its sessions move at their next tool call once the run ends.
  Held by the session in /work/shop ("Fix login", started 12/21/2026, 10:19:33 AM; its process 83132 still runs): one of its own tasks has a live run.
  Tasks with a live run there: "Add refunds" (01MAC1T67MC437DPJ3TM9Z7DGK).
  To free the project: end or restart that session, or close or abandon the task named above. tmb never ends a session or drops a task by itself.
  ```

  A session whose process has ended holds nothing: its lease is cleared the next time tmb reads the sessions. tmb never closes or drops a task for the Human.
- **Example 3.** A session's tool call runs git, as `task_close` and `feature_pr` do when they push. git's pre-push hook then calls tmb, and that call hands over to the project's pinned build like any other call: the git tmb starts never inherits the variables that mark a call already handed over.
- **Example 4.** The Human cancels a tool call (Esc in Claude Code) and the tool server never answers it. The cancelled call no longer holds the session: it moves at its next tool call by the same rule. A schema the installed build failed to report once is asked again at the next call.
- **Example 5. The dashboard.** `tmb dashboard` only reads the record. In a pinned project it runs the installed build when the installed build's record schema equals the record's. When they differ, or either cannot be read, it runs the pinned build, and its first line names that build and why: `tmb-dev dashboard serves tmb-dev 0.1.0-dev.448, not the installed 0.1.0-dev.450: the installed build's record schema 41 differs from the record's 42.`
- **Edge case 1.** The move fails. The session keeps its build and says how to reconnect the tool server in Claude Code.
- **Edge case 2.** tmb cannot read the project's record to see whether a run is live. The project stays on the session's build, as with a live run. A project with no record has no task, and runs the new build.
- **Edge case 3.** Several sessions run in one project and one of them moves. The project runs the new build from then on, since the moved session may have upgraded the record; with another session's live run it moved only to a build with the record's schema, so it upgraded nothing. Each other session moves at its own next tool call, by the same rule.
- **Edge case 4.** The record's schema is already newer than a session's build reads, as when a newer build upgraded it. That build can serve nothing there, so it holds nothing back. Every tmb call in the project runs the installed build, even with a live run, once tmb reads both versions: the record's from its file, without upgrading it, and the kept build's from that build. The session's tool server moves at its next tool call, whatever run is live, unless a call of its own is still running. When either version cannot be read, the project stays on the session's build.
- **Edge case 5.** A session whose lease records no host session id (Codex's tool server today, and old builds) cannot be matched to its runs. While one such session lives in the project, an unended run that matches no live session with a host session id counts as that unknown session's own: it keeps its build, and the project's pin names it. With no live session in the project at all, those runs still hold nothing; with only known live sessions, unmatched runs hold nothing either.

### The record follows the program

**A newer tmb that opens a record upgrades it by itself.** It runs every pending step in one transaction, so the record is never left between versions.

- **Example.** tmb takes no backup before an upgrade.
- **Edge case.** An older tmb refuses a record that a newer one reshaped. It names the program that wrote it and the command that moves on, never a version number. Such a project never holds this tmb's update back.

### The host files follow at a session start

**When another version of the same program last wired the project, a session start redoes init's wiring:** Claude Code's project files and git's push hook. The wiring names the program; the record keeps the version that last wired it.

- **Example 1.** The refresh changes only what tmb wrote. It asks nothing and changes no setting.
- **Example 2.** An older version refreshes as a newer one does, so the files match the program that runs.
- **Example 3.** The record keeps each refresh as a change of the program tie: the program, from which version to which, and what changed.
- **Edge case 1.** A task has a live run. The refresh waits; it never runs while one does (see "A running session keeps its build"). A task in progress whose run is over or whose session is gone does not hold it.
- **Edge case 2.** The project's wiring calls another channel's program. The refresh does not run: moving a project stays the Human's `init`.
- **Edge case 3.** A refresh fails. It never stops the session: the line says what failed and names `init`.

### Switch channels

**To switch, install the other channel's program and run its `init` in the project.**

- **Example.** The record is per project, so the data carries over.

## Uninstall

**`tmb remove <project-name>` undoes what init added and leaves the Human's own settings alone.** It runs inside the project, takes the name of the project's home folder, and runs only on a terminal, after a typed yes. `tmb purge <project-name>` does the same, then deletes the record for good ([reference](../reference/README.md#remove)).

After `tmb remove`, three things stay:

- the record, which is the Human's data;
- the lines init added to `.gitignore`;
- the repo from `git init` in a folder that had none.

**`tmb uninstall` removes the program itself from the machine:** the program it runs as, from `~/.local/bin` (Windows: `%USERPROFILE%\.local\bin`), and that program's state folder with its kept builds. It runs only on a terminal, after a typed yes, and lists each path it deletes before it asks ([reference](../reference/README.md#remove-tmb-from-the-machine)).

- **Example.** tmb keeps no list of the projects wired to the program. Each keeps its wiring and its record, so run `tmb remove <project-name>` in each before you uninstall.
- **Edge case 1.** Run from source, there is no installed program: it refuses and deletes nothing.
- **Edge case 2.** Windows cannot delete a running program. It is renamed aside, and a hidden PowerShell deletes it once tmb exits.

## Bug reports

**No report is sent without the Human's yes, on any channel.** While drafting, the search for a matching issue sends only the cleaned first line of the error to GitHub's issue search. This is flow 5.1. How to use it is in the [reference](../reference/README.md#report-a-bug-in-tmb).

```mermaid
flowchart TD
    A["tmb itself breaks, or the Human runs the feedback command"] --> B{"Feedback program on?"}
    B -- "no, and the planner would offer" --> Z["No report offered"]
    B -- "yes, or the Human's own command" --> C["Draft from the repo's bug form, cleaned of paths and secrets"]
    C --> S["Search the record's earlier reports and the repo's open issues for the same failure"]
    S --> D["Human reads the whole report and any matches"]
    D --> M{"Add to a match?"}
    M -- yes --> J{"GitHub's CLI signed in?"}
    J -- yes --> K["tmb comments on the match from the Human's account"]
    J -- no --> L["The match opens; the Human adds to it"]
    K --> I3["The record keeps the choice and the match's link"]
    L --> I3
    M -- "no, a new report" --> E{"Yes?"}
    E -- no --> Z2["Nothing is sent"]
    E -- yes --> F{"GitHub's CLI signed in?"}
    F -- yes --> G["tmb files the issue from the Human's account"]
    F -- no --> H["The bug form opens filled in; the Human submits"]
    G --> I["The record keeps the report and its link"]
    H --> I2["The record keeps that a form was opened"]
```

| Rule | Detail |
|---|---|
| Who is offered a report | The feedback program is on by default on dev and rc. On stable tmb asks at the first run, and the question is settled only when the person answers. The setting belongs to the person: it is kept with the machine-wide state of each channel's program. |
| Where a report goes | A public issue on the source repo, from the user's own GitHub account. |
| What a report follows | The repo's bug form as it stands on the default branch, so the version, the labels and the questions are always current ([contributing](../contributing/README.md#issues)). |
| What a report never holds | Source code, file contents, prompts, agent messages or environment variables. |
| Earlier or matching reports | Before a report is offered, tmb looks for the same failure: the same tool or command and the same first line of the error, ignoring case and whitespace. It looks in the record's earlier reports, and, with GitHub's CLI signed in, in up to 5 open issues on the repo that GitHub's search finds for that line. The search sends only that line, cleaned like the report. The Human can add the report to a match instead of sending a new one, and the record keeps that choice so the next search finds it. |

- **Example 1.** GitHub's CLI is signed in. tmb files the issue, and the record keeps the report and its link.
- **Example 2.** A link to a filled-in form is kept under 7,500 characters. A longer report is saved to a file to attach.
- **Example 3.** With no network, the draft uses a built-in copy of the form. The build takes that copy from the same form file.
- **Edge case 1.** GitHub drops the labels and the issue type of an issue filed through its API by someone who cannot write to the repo. So a report filed through the CLI carries one hidden line, `<!-- tmb-feedback form=bug.yml -->`, and a workflow on the repo adds that form's labels. Labels come from the form on both routes. The type `Bug` the CLI sends lands only when the sender can write to the repo; an outsider's report arrives with no type.
- **Edge case 2.** For an opened form, the record cannot know whether the user pressed submit.
- **Example 4.** `task_close` crashes with the same first line of the error as a report filed last week. The draft lists that issue as a match. The Human adds to it, and tmb comments the report's details on it instead of filing a second issue. Without GitHub's CLI, the issue opens for the Human to add to.
- **Edge case 3.** A search that fails or cannot run never blocks a new report. With GitHub's CLI missing, signed out or refused, or a report that names no error, the draft says which search was skipped and why. The Human can still send a new report.

## Debugging

**`tmb doctor` checks the machine and the project and names the fix for each finding.** It only reads; `--fix` asks before each change.

- **Example 1.** The record is broken. Every check that does not need the record still runs, and the others say why they were skipped.
- **Example 2.** Leftovers. Doctor lists what tmb left on disk: old builds no session uses, entries of ended sessions, and the worktrees of done and abandoned tasks, with their branches on a feature branch; a task's own branch stays. `--fix` removes each on the Human's yes.
- **Edge case 1.** Doctor never touches a file tmb did not write, and deletes nothing without the Human's yes. A worktree holding work nobody committed stays. A tracked repo file is deleted through a task, like any other change.
- **Edge case 2.** A check that fails by itself looks like tmb's own bug. Its line says so and names the bug report command.

| Symptom | Cause | Fix |
|---|---|---|
| `tmb: command not found` after install | The install folder is not on PATH in this terminal | Open a new terminal, or add the line the installer printed |
| `tmb init` stops and says it needs Claude Code | Claude Code is not installed | Install it |
| No role, tools or events in a session | Init has not run here, the session started before init, or the worktree is one the host files do not wire | `tmb init`, then start a new session; `tmb doctor` lists unwired worktrees |
| Writes and agent starts denied: `tmb cannot read the project's record, so it allows nothing` | The record is damaged, empty, or not a tmb database | `tmb doctor --fix` repairs it on a yes and keeps the damaged file beside it |
| `has schema version N, made by a newer tmb` | Another program, or a newer build, reshaped the record | Run the program the message names, or `tmb update` |
| `task_start` is refused: no branching strategy | None is set yet | Ask the planner to set the one it recommends, or set `branching_strategy` in `.tmb/config.toml` |
| Session start says the push gate is off in a repo | The repo's pre-push hook is another tool's, or the record names none of the folder's repos | `tmb init --add-push-gate`; or `tmb init` again in the project folder |
| Host files are still an older version's | A task is open, so the refresh waits | Close or abandon the task; the next session start refreshes |
| A session stays on an old build | A task is open in its project, or the move failed | `tmb update` says which and why; reconnect the tool server as the session says (`/mcp`, then Reconnect on tmb) |
| A Homebrew install on macOS does not run | The build is not notarized | Use the installer script |
| A tmb check fails by itself | It looks like tmb's own bug | `tmb feedback` drafts a report |
