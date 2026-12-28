# Integration tests

The real engine process through a real entry point: the tool server, the command line, a host event passed through the adapter. They use no model and run with `bun test` on every rc or stable tag ([all layers](../README.md)). A test not listed here says what it proves in its header comment.

## Setup and the record's entry points

| Test | What it proves |
|---|---|
| [cli/entry-points-init-remove.test.ts](cli/entry-points-init-remove.test.ts), [cli/entry-points-tool-server.test.ts](cli/entry-points-tool-server.test.ts), [cli/entry-points-command-line.test.ts](cli/entry-points-command-line.test.ts), [cli/entry-points-session-start.test.ts](cli/entry-points-session-start.test.ts) | Both ways into the record, as separate processes: init and remove, the tool server over stdio, the record commands, and session start. They share [cli/entry-points-harness.ts](cli/entry-points-harness.ts). |
| [cli/doctor.test.ts](cli/doctor.test.ts) | `tmb doctor` on a project set up with the real Claude Code adapter, push gate and code graph finds every check fine, with a file over the parse size limit in it. |
| [cli/init-remove.test.ts](cli/init-remove.test.ts) | init writes the three registrations (the tool server, the role files, the event hooks) and the record; remove takes back only what init added and leaves every file the user wrote as it was. Remove and purge take the project's home folder name and refuse any other name, a path, or a folder in no project; purge deletes the record. |
| [cli/init-processes.test.ts](cli/init-processes.test.ts) | `tmb init` refuses any flag but the host, the role and `--add-push-gate`, runs git init in a folder with no repo, and writes a reviewer agent file with no editing tools; `tmb remove` undoes `tmb init`, keeping the record and the `.gitignore` lines; `tmb setup` and `tmb onboard` are refused as unknown commands and write nothing. Init's ideal case and the first session are flows 1.1 and 2.1 ([workflow](../workflow/README.md#flows)). |
| [cli/settings.test.ts](cli/settings.test.ts) | `tmb init` and `tmb config` as the user runs them: init finds the host on PATH, the settings written in .tmb/config.toml are what `tmb config` shows, and a re-run of init keeps them and changes no file. |
| [adapters/role-agent-files.test.ts](adapters/role-agent-files.test.ts) | A grant or revoke through the tool server rewrites Claude Code's agent files at once, and an agent file the user edited is kept; the shipped roles' files deny exactly the tools each role may not call; on agy the shipped roles' files end with the note on the sandbox. |
| [adapters/shipped-files.test.ts](adapters/shipped-files.test.ts) | A fresh Claude Code setup writes each of tmb's roles and skills from its folder in prompts/, the reference files included and never its evals/. |
| [adapters/feedback-card.test.ts](adapters/feedback-card.test.ts) | The question on a drafted bug report as Claude Code's card, split over two parts when it has many matches, and the card's answers read back by `feedback_send`. |
| [adapters/push-gate-card.test.ts](adapters/push-gate-card.test.ts) | Setup's question on other tools' pre-push hooks as Claude Code's and Antigravity's card: a yes adds tmb's line only in the repos the card named, whatever changed since. |
| [adapters/recommended-models.test.ts](adapters/recommended-models.test.ts) | Onboarding on Claude Code: the engine's questions over the adapter's model offers fit AskUserQuestion, and the user's picks reach each shipped role's agent file. |
| [adapters/host-refresh.test.ts](adapters/host-refresh.test.ts) | A project wired by one version and opened by another ends with the Claude Code files a fresh init of that version writes. |
| [adapters/shared-entry-programs.test.ts](adapters/shared-entry-programs.test.ts) | Two tmb programs and Codex's one entry for all projects, through init, the session start's refresh and doctor with the real adapters. |
| [adapters/codex-shared-hooks.test.ts](adapters/codex-shared-hooks.test.ts) | Codex's shared hook lines and a project's own, each a process of its own, give one answer and one run per event. |
| [syncer/session-start-poll.test.ts](syncer/session-start-poll.test.ts) | The session start hook with the real brief poll on recorded answers: a merged pull request is folded in, and a failed or slow poll still briefs. |
| [adapters/contract.test.ts](adapters/contract.test.ts) | One shared set of tests every host adapter must pass: init with the settings in .tmb/config.toml, removal, session start, guarded tool calls, agent start and stop, and a host set up as the reviewer. Claude Code raises a worker's folder when the worker names its task with task_brief or task_close. |
| [gh-guard.test.ts](gh-guard.test.ts) | A `bun test` run in which a test calls `gh` with no stand-in fails and names the call; the same test with its own stand-in passes. |

## Tasks, review and the push gate

| Test | What it proves |
|---|---|
| [engine/task-flow.test.ts](engine/task-flow.test.ts) | The task commands, the task tools over stdio, and the hooks init wired, which let a worker start only on an open task and record its run. |
| [adapters/guard-hooks.test.ts](adapters/guard-hooks.test.ts) | The PreToolUse hook init wired, run through a shell as Claude Code runs it: an allow prints nothing and a broken record denies, from the project folder or any subfolder of it. |
| [cli/human-only.test.ts](cli/human-only.test.ts) | Each user-only command run with no terminal is refused, changes no file and adds no entry by the user to the record; on a terminal, an answer other than yes refuses it and yes runs it. Tests take such a step as the user on a pseudo-terminal, through [tests/lib/human-terminal.ts](../lib/human-terminal.ts). |
| [engine/push-gate.test.ts](engine/push-gate.test.ts) | Init writes git's pre-push hook and remove deletes it. A push typed by hand that brings unreviewed commits onto the base branch is refused, and so is deleting it; a feature branch's backup push goes through; the base branch takes the branch once the reviewer passed its tip. A project below its repo's top is in [engine/push-gate-subfolder.test.ts](engine/push-gate-subfolder.test.ts), and a hook that is another tool's in [engine/push-gate-foreign-hook.test.ts](engine/push-gate-foreign-hook.test.ts). It needs a real origin, so it is an integration test. |
| [engine/review-mark.test.ts](engine/review-mark.test.ts) | Against a stand-in for GitHub: a pass, a fail and a waiver each set the commit status `tmb/review` on the reviewed commit; a mark that could not be sent is recorded and sent at the next occasion; a pull request says whether the base branch requires the mark. |
| [syncer/engine-tools.test.ts](syncer/engine-tools.test.ts) | The syncer and the engine's tools together, on made-up answers: the user's close of a mirrored issue goes to the remote first, a tool call brings in an issue the record lacks, and a pull request's finished checks are told to the planner once. |

## Code graph and dashboard

| Test | What it proves |
|---|---|
| [cli/workspace-commands.test.ts](cli/workspace-commands.test.ts) | The record commands, typed by hand, and the code graph's lookup tools in a workspace of several repos, from the workspace folder and from a repo folder below it. |
| [dashboard/reads.test.ts](dashboard/reads.test.ts), [dashboard/changes-and-pages.test.ts](dashboard/changes-and-pages.test.ts) | `tmb dashboard`, started from outside the repository over a [prepared record](dashboard/record.ts), serves the page with its bundled script and Tailwind styles. Every API read returns the record. The user's notes, decisions, edits, closes and reopens go through the engine's operations. A request to another host name, a change without the token and an edit from a stale page are refused. Every page (overview, issues, one issue, tasks, one task, runs and gate decisions, audit) is rendered against the running server and shows its data. They share [dashboard/server.ts](dashboard/server.ts). |
| [dashboard/pull-requests.test.ts](dashboard/pull-requests.test.ts) | The dashboard's reads move a feature branch whose pull request merged or closed, at most once a minute per branch. |
| [dashboard/workspace.test.ts](dashboard/workspace.test.ts) | The dashboard's Code page in a workspace of several repos lists the repos first, and each graph read names the repo whose graph it reads. |
| [dashboard/code-graph.test.ts](dashboard/code-graph.test.ts), [dashboard/graph-rebuild-answers.test.ts](dashboard/graph-rebuild-answers.test.ts) | The Code page's reads over a graph built from code: they reach every function, a function's view is the agents' lookup, the status answers while a real rebuild runs, and a built graph is current until the resolution strategy changes. |

## The command line

| Test | What it proves |
|---|---|
| [cli/help.test.ts](cli/help.test.ts) | `--help` and `help` print the grouped help on stdout and exit 0; `tmb` alone prints it on stderr and exits 2; the commands only a host, git or tmb itself calls appear only with `--all`; every command and sub-command answers `--help` with its own detail; an unknown command, also one level down, prints the tip and one usage line on stderr and exits 2; an unknown flag exits 2; piped output has no colour codes. |
| [cli/hot-update-front.test.ts](cli/hot-update-front.test.ts) | The front of a running session with tmb's own tool server as its engines: a call's `_meta` records it under the host's session, the session moves to another build with its subscription at its next tool call, and a call refused for a newer record runs once more. |
