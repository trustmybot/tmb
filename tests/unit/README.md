# Unit tests

One engine rule at a time, called directly. A review and the merge queue run those of the modules a change touches, and a version tag all of them ([when each runs](../README.md#when-each-layer-runs)). A test not listed here says what it proves in its header comment.

## Record and setup

| Test | What it proves |
|---|---|
| [engine/record/store-ids-actors.test.ts](engine/record/store-ids-actors.test.ts), [engine/record/store-open.test.ts](engine/record/store-open.test.ts) | A new or upgraded record is signed with the version and program that wrote its shape; an older tmb refuses a newer record and names them. |
| [cli/setup-init.test.ts](cli/setup-init.test.ts), [cli/setup-program.test.ts](cli/setup-program.test.ts), [cli/terminal-prompt.test.ts](cli/terminal-prompt.test.ts) | init picks the host and asks nothing, on a terminal or not: it stores only the host and its role, keeps the settings already in .tmb/config.toml, refuses an unknown role, names no onboard command; `--add-push-gate` adds tmb's line to another tool's pre-push hook. init ties the project to the program running it, records the tie once, and says when another program's init moves it. The terminal prompt answers null once input has ended. |
| [engine/tools/handlers/settings-tools.test.ts](engine/tools/handlers/settings-tools.test.ts) | settings_get shows the settings, the empty ones and what tmb found; settings_set is the planner's, changes only what it is given and refuses an empty request or a bad value. |
| [engine/session/onboard-push-gate.test.ts](engine/session/onboard-push-gate.test.ts) | Setup's one question on another tool's pre-push hooks: a yes adds tmb's line to the hooks it named and says where the gate is on, a no changes nothing, and no unattended run, recommended value or settings_set adds the line. |
| [engine/hooks/session-start-settings.test.ts](engine/hooks/session-start-settings.test.ts) | With the settings empty the planner's session start states the facts, with what tmb found, and says the planner changes the settings when the user asks or the user edits .tmb/config.toml; what the planner does with them is the tmb-onboarding skill's; only the empty ones are named, and once all are set the section is gone. |
| [cli/refresh.test.ts](cli/refresh.test.ts) | A project wired by one version and opened by another is rewired for its hosts, tied to the new version, with one refresh in the record; a second session start changes nothing; an open task and live run allow refresh; a project of another program, or with no wiring or record, is left alone; an older program refreshes too; a kept edited file counts as no change and is logged; a pre-push hook left alone counts as no change and is said, and a push gate it wrote counts; a failed refresh names `tmb init` and records nothing. |

## Tasks, feature branches and review

| Test | What it proves |
|---|---|
| [engine/tools/handlers/feature-branch-start.test.ts](engine/tools/handlers/feature-branch-start.test.ts), [engine/tools/handlers/feature-branch-fold.test.ts](engine/tools/handlers/feature-branch-fold.test.ts), [engine/tools/handlers/feature-branch-push.test.ts](engine/tools/handlers/feature-branch-push.test.ts) | feature_start, the fold on close, the refusal of a task whose work is already on the feature branch, the close of a task whose earlier fold stopped before it recorded the close, and the backup push. |
| [engine/tools/handlers/feature-base.test.ts](engine/tools/handlers/feature-base.test.ts) | feature_start cuts from origin's base, fetched first, unless the local base is ahead or origin is out of reach; after a base merge made with plain git, the brief says the tip holds the base and groups no base change under a task. |
| [engine/tools/handlers/old-tasks.test.ts](engine/tools/handlers/old-tasks.test.ts) | An older record's task with a branch of its own finishes on a feature branch, is settled by its pull request's merge or is dropped, and its reviews and waivers still count. |
| [engine/tools/handlers/pull-request-state.test.ts](engine/tools/handlers/pull-request-state.test.ts) | A feature branch in pr_open moves to merged or closed from the pull request's state; a failed read leaves it; the planner's session start names the ones that ended. |

## Guards and hosts

| Test | What it proves |
|---|---|
| [engine/hooks/decide.test.ts](engine/hooks/decide.test.ts), [engine/hooks/decide-worker-gate.test.ts](engine/hooks/decide-worker-gate.test.ts) | The gate records each decision and judges no file write. A run ends finished or stopped. tmb reads no shell command: [adapters/claude-code/hook.test.ts](adapters/claude-code/hook.test.ts) shows a push that skips git's hook, or a user-only step, in a Bash call is neither refused nor recorded. |
| [engine/gates/push-gate-nothing-written.test.ts](engine/gates/push-gate-nothing-written.test.ts) | Which push gate lines say that nothing was written, a hook left alone or no hook to write, whether the gate is on there and whether the hook is another tool's; a line on a hook tmb wrote, deleted, took its line out of or could not write is none of them. |
| [engine/gates/human-only.test.ts](engine/gates/human-only.test.ts) | The user's steps on the command line are a waiver, a role's grant or revoke, uninstall, `tmb remove`, `tmb purge`, freeze, and extension install and remove, each after a typed yes on a terminal. |
| [engine/team/host-roles.test.ts](engine/team/host-roles.test.ts) | Init gives each host a role, planner by default. A host set up as the reviewer has its main agent briefed and recorded as the reviewer, is told which feature branches wait for a review at their tip, and has a run that opens at its session start, ends with its verdict or with no verdict at its session end, and opens again at its next brief. A review of a feature branch links its run to that branch. |
| [adapters/claude-code/role-files.test.ts](adapters/claude-code/role-files.test.ts) | The worker's Claude Code agent file asks for worktree isolation where the project is a git work tree; the reviewer's never does. |
| [engine/gates/permissions.test.ts](engine/gates/permissions.test.ts) | The permission table: what every role may read, each shipped role's defaults, the user's fixed steps, the record commands the command line keeps, a role tmb does not ship, and the refusal's words; a project's grants and revokes, who made each, the list that marks them, and the changes refused: a fixed step, reading, the user's own permissions, an unknown permission. |
| [adapters/claude-code/skill-files.test.ts](adapters/claude-code/skill-files.test.ts) | init writes each of tmb's skills to the project's `.claude/skills/<name>/SKILL.md`, marked as tmb's; it never touches a skill file tmb did not write, removes its own for a skill this version no longer has, doctor names each one that differs, and `tmb remove` deletes only tmb's. |
| [engine/team/skills.test.ts](engine/team/skills.test.ts) | Every listed skill is named `tmb-…` with a one-line description and its prompt from its `SKILL.md`, and every skill the planner's role or a skill names exists. |
| [adapters/claude-code/usage.test.ts](adapters/claude-code/usage.test.ts) | A Claude Code transcript gives tokens per model, each message counted once; an unreadable one gives no cost. |

## Code graph

| Test | What it proves |
|---|---|
| [engine/graph/graph.test.ts](engine/graph/graph.test.ts) | tmb's use of the code graph: it lives in tmb's folder; a read brings it forward to tmb's base branch; a task's and a feature branch's layer follow tmb's record; tmb's tools and the session start word its refusals and map; a graph an older tmb wrote is upgraded. |
| [engine/graph/overloads.test.ts](engine/graph/overloads.test.ts) | An overloaded function or method is one symbol in the graph, at its implementation. |

The code graph's own tests, the ones that read public repos at a fixed commit among them, are in the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package; the tests here cover tmb's use of it.

## Command line

| Test | What it proves |
|---|---|
| [cli/help.test.ts](cli/help.test.ts) | A command at most two typing mistakes away, or one that starts with what was typed, is named; a swap of two neighbouring letters counts as one mistake; every match is named and none when none is close; a hidden command is never named; `upgrade` reaches `update` only through the table of other names. Colour is on for a terminal, off for a pipe, a file, `TERM=dumb` and `NO_COLOR`, on with `FORCE_COLOR`, and `NO_COLOR` wins over it. The short help groups the commands in one column. |
| [engine/feedback/feedback.test.ts](engine/feedback/feedback.test.ts), [engine/feedback/report.test.ts](engine/feedback/report.test.ts), [engine/tools/handlers/feedback-planner-tools.test.ts](engine/tools/handlers/feedback-planner-tools.test.ts), [engine/tools/handlers/feedback-send-question.test.ts](engine/tools/handlers/feedback-send-question.test.ts) | The setting, on by default on every channel, the two off switches, the first run's notice and what init says; a report's fields, cleaned paths and removed secrets; the body for the CLI route and the link for the form route, with a long report shortened; the form read from the repo and the built-in copy; `tmb feedback` and its `on`, `off` and `status`; the planner's two tools and their refusals; the question on what to do with a report and each form of its answer. Not tested: the two routes against GitHub itself, and the labelling workflow. |
| [scripts/package-managers.test.ts](scripts/package-managers.test.ts) | From a release's `SHA256SUMS`, each channel gets a Homebrew cask, a Scoop manifest and three winget manifests under its own program name, with every platform's file and checksum, no placeholder left, and updates left to tmb. A missing checksum, a version that is not a release's, or a `SHA256SUMS` from another release is refused. Only the newest build on a channel counts as current. Publishing skips when the token or the repo is missing, pushes one commit, pushes nothing when the manifests are already there, and keeps the other channels' manifests. Install through a package manager is not supported yet (trustmybot/tmb#91). |
