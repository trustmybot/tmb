# Configuration

tmb's settings: where each one lives, who may set it and what it does. The user's guide to each is in the [reference](../reference/README.md#set-up-a-project).

```mermaid
flowchart LR
    subgraph P["Per project, in the workspace"]
        S["The thirteen keys"]
    end
    subgraph M["Per machine, in the home folder"]
        F["The feedback program"]
    end
    E["Environment variables: one run"]
    S --> T["tmb"]
    F --> T
    E --> T
```

## Settings live in three places

**A setting lives where its owner is: the project, the person's machine, or one run.**

- **Project settings** are the thirteen [keys](#keys). They belong to the workspace and are the same for every session in it.
- **Machine settings** belong to the person, not the project ([Kept per machine](#kept-per-machine-not-in-the-record)).
- **Environment variables** hold for one run ([Environment variables](#environment-variables)).

## Project settings live in a config file

**The thirteen project keys live in one TOML file, `.tmb/config.toml`, in the workspace, beside the record. tmb reads a setting from that file and never from the record. The record holds only the history of the work.**

```mermaid
flowchart LR
    I["tmb init"] --> W["A write, through tmb"]
    P["planner: settings_set, settings_answer"] --> W
    H["The Human, by hand"] --> F
    W --> F["The config file: the value in force"]
    W -.-> A["The record: who changed what, as history"]
    F --> R["settings_get, tmb config, session start, hooks"]
```

The planner reads them with `settings_get`. Hooks only read them. Every key is set by a write through tmb, or by the Human editing the file.

- **Example 1.** The record cannot be read. tmb still reads the base branch and the checks from the file: `readProjectSettings` takes the project folder alone. Planned: a caller that falls back to it when the record cannot be opened, such as the session start or a hook.
- **Example 2.** The planner sets `base_branch` to the value already in force. Nothing is written or recorded.
- **Example 3.** A write names an unknown key, a blank text or a value of the wrong shape. tmb refuses it.
- **Example 4.** Every write goes through tmb, which also records it as a setting change. That history says who changed what. No reader takes a value from it.
- **Example 5.** The file is local. git ignores tmb's folder, so the file is never committed.
- **Example 6.** The file's first line is a comment that says who may edit it: the Human, or an agent with the Human's approval. That line is the whole fence. No guard watches the file.
- **Example 7.** A project made before the file holds its settings in the record. The first read writes the file once from the newest setting changes, and records nothing, since no value changes. After that no read takes a value from the record.
- **Example 8.** The file does not parse. tmb refuses to read it, naming the file and the line. It does not fall back to the record.
- **Example 9.** Every read checks each key by the rules a write is checked by: a known key, the right shape, no blank text, an allowed value. A key that breaks one is refused with the file's full path, the key's line and the rule, in the words a write's refusal uses, such as `/home/ana/shop/.tmb/config.toml:4: branching strategy must be feature-branch, github-flow, trunk-based, got "feature"`. A key with no line of its own, inside an inline table, is named by its dotted key instead. Nothing reads past it, and nothing falls back to the record.
- **Edge case 1.** The Human edits the file by hand. tmb reads the new value. That edit has no history, and no check compares the file with the record.
- **Edge case 2.** `labels` keeps its own rule: a hand-edited list that breaks the list's rules reads as the default list, and `tmb doctor` names it ([The labels list](#the-labels-list)).

tmb writes the file whole, through a temp file it renames over the old one: the comment line, then each set key in `SETTING_NAMES` order, an unset key left out. A nested value is written as dotted keys, one line each, such as `repos."apps/web".checks = ["bun test"]`.

## Keys

**This table lists every key in `SETTING_NAMES`, in `src/engine/workspace/setting-types.ts`.** [settings-table.test.ts](../../tests/lint/settings-table.test.ts) checks it against the code.

| Key | Type | Default | Set by | Effect |
|---|---|---|---|---|
| `host_roles` | object: `{"<host id>": "planner" \| "reviewer"}` | unset: a host not in it is the `planner` | `tmb init`, which keeps a host's stored role unless `--role` names another | Every host set up in the project, each with the role its main agent takes, by host id. A config file that still holds the retired `host` setting, `host = "claude-code"`, still loads: its value is read as a set-up host, in the `planner` role when `host_roles` lacks it. tmb does not rewrite the file to drop that line; a write it makes for another reason does, once the host is in `host_roles`. |
| `base_branch` | string | unset. Onboarding offers the branch origin names as its default, else the current branch, else `main` | the planner via `settings_set` | The branch pull requests merge into. Not used in a multi-repo workspace, where each repo has its own in `repos`. |
| `branching_strategy` | string: a built preset, `feature-branch` \| `github-flow` \| `trunk-based` | unset, with no default | the planner, once, to the [preset it recommends](../flows/2_ONBOARD.md#the-planner-recommends-the-branching-strategy); after that the Human, or the planner on the Human's ask ([who may change it](PERMISSIONS.md)) | The preset whose axes the engine follows ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#branching-strategies)). No task starts while it is unset. An older config file or record that names `review_mode` reads as the branching strategy: `agile` as `feature-branch`, `truest` as `github-flow`. |
| `checks` | string[]: shell commands | unset. Onboarding offers the commands it finds in the project | the planner via `settings_set` | The commands that must pass before a task closes. The list given replaces the old one; `[]` means none. Each command gets 10 minutes. Not used in a multi-repo workspace. |
| `shared_folders` | string[]: folders inside the repo | unset, read as none. tmb detects none | the planner via `settings_set`, named from the repo's toolchain | The folders every task worktree links from the main folder ([Shared folders are linked](#shared-folders-are-linked-not-installed)). The list given replaces the old one. Not used in a multi-repo workspace. |
| `graph_resolution` | string: `name-based` \| `type-based` | `type-based` | the planner via `settings_set` | Which resolution makes the code graph's edges ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#name-based-and-type-based-resolution)). A language with no type-based tool uses `name-based`, and the answer says so. A settings record from before the rename is read under the new names. |
| `issue_sync` | string: `open` \| `all` \| `off` | unset, read as `open`. A record that says `on` reads as `all` | the Human, by the planner's card; the planner via `settings_set` on the Human's word | How much of the remote's issues comes in ([TRAJECTORY.md](TRAJECTORY.md#how-much-of-the-remote-comes-in)). `open`: the issues open on the remote, and their later closes. `all`: open and closed. `off`: the syncer reads nothing from the remote, and a change to a mirrored issue is still written to the remote first. |
| `role_models` | object: `{"<role>": {"model": string, "effort"?: string}}` | unset: each role runs on its header's default pair. Onboarding offers the pair the host's adapter recommends | the Human, by the planner's card; the planner via `settings_set` on the Human's word | The model and effort each role's subagents run on ([ADAPTERS.md](ADAPTERS.md#each-role-runs-on-its-own-model)). The names are the host's and are stored as given. `effort` is optional: a pair without it sets only the model, and the host picks the effort. The model `session` runs the role on the session's model and effort. A role left out runs on its header's pair, or the session's when it has no header. |
| `labels` | object: `{"groups": {"<group>": {"at_most"?: integer, "labels": {"<group>/<value>": description}}}, "mapping"?: {"<project's label>": "<group>/<value>"}}` | unset: tmb's default list, defined in code and never in the record ([The labels list](#the-labels-list)) | the Human; the planner via `settings_set` on the Human's word | The project's issue labels ([ISSUES.md](ISSUES.md#the-list-is-a-setting)). Each write is checked against the rules; a hand-edited list that fails them reads as the default, and `tmb doctor` names it. |
| `account` | string: a GitHub login, `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$` | unset: every issue is the user's | the planner via `settings_set` on the Human's word | The user's login on the remote, for a repo shared with others (trustmybot/tmb#411). Issues assigned only to others are marked at session start and in `issue_list` (`assignedTo`), not hidden. |
| `issue_remote` | string: a git remote's name, such as `upstream`, or an `owner/name` | unset: issues come from origin | the planner via `settings_set` on the Human's word | Where issues come from, such as the upstream of a fork (trustmybot/tmb#411). A remote's name reads that remote's URL; an `owner/name` is that repository on origin's host. A repo of a workspace may name its own in `repos`. When it names a repository other than origin's, as on a fork, `feature_pr` and `task_pr` open the pull request on it, with the head on origin. |
| `pr_merger` | string: `human` \| `planner` | unset, read as `human` | the planner via `settings_set` on the Human's word | Who merges a feature branch's pull request (trustmybot/tmb#570). `human`: the Human merges it on GitHub. `planner`: the planner may merge it with `feature_merge`, which squash-merges only an open pull request whose head a pass or a waiver covers, whose checks all passed and that GitHub reports clean. |
| `pr_tests` | object: `{"command": string, "report": string}` | unset: `feature_pr` runs no tests | the planner via `settings_set` on the Human's word | The project's full test suite, which `feature_pr` runs on the feature tip and on the base commit the tip holds before it pushes ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#merge-gate)). `command` writes a JUnit XML report at `report`, a path relative to the checkout, such as `bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml` with `.tmb-pr-tests.xml`. Each run of `command`, at the tip and at the base alike, gets 30 minutes, apart from the 10 a close check gets; a run past that is stopped and, with no report, refuses the pull request. A test that fails on the tip and passed on the base, or is new, refuses the pull request; one failing on both does not. The base's outcomes are kept under `.tmb/pr-tests/` per base commit and command. In a workspace, a repo's own `pr_tests` in `repos` wins for that repo's feature branches; a repo with none uses this one. |
| `repos` | object: `{"<repo path>": policy}` | unset in a single-repo project. In a multi-repo workspace `tmb init` fills it with the repos it finds | `tmb init`; the planner via `settings_set` | One policy per folder of a workspace, by its path from the workspace folder. |

### The `repos` policy

A repo is named by its path inside the workspace, relative and with forward slashes, such as `tmb` or `apps/web`. Any field not in this table is refused.

| Field | Type | Effect |
|---|---|---|
| `base_branch` | string | The branch the repo's pull requests merge into. Required unless the repo is exempt. |
| `checks` | string[] | The checks the repo's tasks run. |
| `shared_folders` | string[] | The folders the repo's task worktrees link from its main folder. |
| `branching_strategy` | a built preset | The repo's own branching strategy. A repo that names none follows the workspace's `branching_strategy`. Set and changed as the workspace's is; an older `review_mode` reads as the workspace key does. |
| `graph_resolution` | `name-based` \| `type-based` | The repo's own resolution for the code graph's edges. A repo that names none follows the workspace's. |
| `issue_remote` | a git remote's name or an `owner/name` | Where the repo's own issues come from, as the workspace key `issue_remote`. A repo that names none follows the workspace's. |
| `pr_tests` | `{"command": string, "report": string}` | The full test suite `feature_pr` runs for the repo's feature branches, checked as the workspace key `pr_tests` is. It wins over the workspace's; a repo that names none follows the workspace's. Set only on the Human's word. |
| `exempt` | `true` | tmb does no work in the repo and wires nothing in it. |
| `git` | `false` only | The folder is not a repo: tmb records it and leaves it alone. It takes no other field. |

### The labels list

**The `labels` key is the project's whole label vocabulary: its groups, each label with a description, how many of a group one issue may carry, and a mapping from labels the project already has** ([ISSUES.md](ISSUES.md#the-list-is-a-setting); trustmybot/tmb#417).

```toml
labels.groups.status.at_most = 1
labels.groups.status.labels."status/triage" = "Not triaged yet: the issue lacks a type, a priority or an area."
labels.groups.area.labels."area/billing" = "The billing pages and their API."
labels.mapping."Billing Bug" = "area/billing"
```

- **The rules on a write.** A group's name and a label's value are lower case with no spaces, and a label is written `<group>/<value>` in its own group. Every label has a description. `at_most` is a positive integer, or left out for any number. Every mapping target is a label in the list; the mapping's keys are the project's own names, so the naming rule spares them. A refusal names the entry and the rule it breaks.
- **Unset.** tmb's default list is in force: `status` (at most one: `status/triage`), `decision` (at most one: `decision/needs-human`, `decision/reviewed`), `theme` (any number: `theme/design-gap`, `theme/docs-drift`, `theme/regression`, `theme/tech-debt`) and `area`, which names no label of its own and is filled with `area/<name>` for each of the code graph's areas. It lives in code, `src/engine/workspace/label-list.ts`; the record keeps none of it.
- **Shown.** `settings_get` returns the list in force beside the settings, marked as the default when unset; `tmb config` prints it on its `labels` line.
- **Edge case.** The Human edits the list by hand and breaks a rule. Readers take the default list instead of failing, and `tmb doctor` names the entry and the rule.
- **Applied.** issue_create and issue_update check an issue's labels against the list in force, and refuse the call with every reason when a label is off the list or a group is over its limit ([ISSUES.md](ISSUES.md#how-fields-and-labels-are-applied)).

## Unset means not set

**Every key is null until it is first set. A null key reads as its Default column says; a key with no default, `branching_strategy`, `base_branch` or `checks`, blocks the work that needs it, and tmb never picks a value for it.**

- **Example 1.** `branching_strategy` is null. No task starts, and tmb's engine does not fall back to a preset.
- **Example 2.** A session starts as the planner and `base_branch`, `branching_strategy` or `checks` is empty. The session start says so, and the planner applies the base branch, the checks and the branching strategy it recommends ([`2_ONBOARD.md`](../flows/2_ONBOARD.md)).

## The way a branching strategy was chosen is recorded

**The setting change that sets a branching strategy also holds the way it was chosen.** This holds for the workspace's and for one repo's own.

- **Example 1.** The planner applies the preset it recommends at the first session, or changes it on the Human's ask. The change says `planner`.
- **Example 2.** The Human writes it in the config file by hand. No change is recorded, as for any hand edit.
- **Edge case.** An old record holds `init` or `onboard`, from before onboarding was the planner's alone. It is kept as it is.

## Branch policy is per repo in a multi-repo workspace

**A single-repo project keeps its branch policy in the project keys `base_branch`, `checks` and `shared_folders`. A multi-repo workspace keeps each repo's in `repos`.**

- **Example 1.** A workspace holds `api` and `web`. Each has its own base branch and checks under `repos`.
- **Example 2.** In that workspace the planner sets the project key `base_branch`. tmb refuses the write.
- **Edge case.** There is no key for a second long-lived branch, such as GitFlow's `develop`. A repo has one base branch, and every branch tmb makes is cut from it ([`3_GIT.md`](../flows/3_GIT.md)).

## Shared folders are linked, not installed

**Every task worktree links the shared folders from its repo's main folder, so a worker starts ready to build and test without an install per task.** The planner names them, and keeps the main folder's dependencies installed ([ROLES.md](ROLES.md#each-role-hands-the-next-a-ready-environment)).

- **Example 1.** A Node project sets `shared_folders` to `["node_modules"]`. Each task worktree holds a link named `node_modules` to the main folder's, and the tests import as they do there.
- **Example 2.** Three workers run at once. Their worktrees link the same folder, which none of them writes.
- **Example 3.** git does not see the links: tmb hides each shared folder in the repository's own exclude list, so a worktree with links still reads as clean.
- **Example 4.** A task changes the dependencies. Its worker replaces the link with a real install inside its worktree, so the shared folder never changes under the other workers.
- **Edge case.** The list is empty, or the main folder lacks a folder it names. The worktree has no link there: `task_start` names the missing folder, and a worker that finds a shared folder not linked reports it to the planner.

## Kept per machine, not in the record

**Two settings belong to the person, not the project.** They are kept in each channel's program state folder, such as `~/.local/state/tmb-dev`.

| Setting | Values | Default | Set by | Effect |
|---|---|---|---|---|
| feedback program | `on` \| `off` | `on` on dev and rc, `off` on stable | `tmb feedback on` and `off`; on stable, the first run's question | Whether the planner may offer to draft a bug report. `tmb feedback` works either way. |
| explanation style | `adaptive` \| `plain` \| `technical` | `adaptive` | `tmb explain <style>`; `tmb explain` shows it | How the planner explains technical work in its replies to the Human: `adaptive` matches the Human's own wording, `plain` leads with the outcome in everyday words and defines each term on first use, `technical` uses precise field terms with no glossing. Only the planner's session start carries it; docs, specs, issues, decisions and messages to workers and reviewers keep precise field terms in every style. |

## Environment variables

| Variable | Effect |
|---|---|
| `TMB_UNATTENDED=1` | Marks the run as one where no one can answer. Only `1` counts. |
| `TMB_NO_UPDATE=1` | Turns self-update off. |
| `TMB_NO_FEEDBACK=1` | Turns the feedback program off, whatever the setting says. |
| `DO_NOT_TRACK=1` | The same as `TMB_NO_FEEDBACK=1`. |
| `TMB_FEEDBACK_REPO=owner/name` | Sends reports to another repo. |
| `TMB_STATE_DIR` | Names the program's machine-wide state folder. |
| `TMB_CODE_GRAPH_DIR` | Names the code-graph copy to load in place of the one in the state folder, such as a dev build's test copy. |
| `TMB_TEST=1` | Marks a test run: the record is looked for only in the folder given, never in its parents. Only `1` counts. Set by the test preload. |
| `TMB_RELEASES_URL`, `TMB_RELEASES_API` | Name another release repo for the installer and the updater. |
| `TMB_CHANNEL`, `TMB_INSTALL_VERSION` | Read by the installer: the channel to install, or one exact release. |
| `TMB_NO_MODIFY_PATH` | Read by the installer: leave the shell's PATH setup alone. |
