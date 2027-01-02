# Configuration

tmb's settings: where each one lives, who may set it and what it does. The user's guide to each is in the [reference](../reference/README.md#set-up-a-project).

```mermaid
flowchart LR
    subgraph P["Per project, in the workspace"]
        S["The twenty-one keys"]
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

- **Project settings** are the twenty-one [keys](#keys). They belong to the workspace and are the same for every session in it.
- **Machine settings** belong to the person, not the project ([Kept per machine](#kept-per-machine-not-in-the-record)).
- **Environment variables** hold for one run ([Environment variables](#environment-variables)).
- **A session's areas** are no key of the file: they live in the record, on the row of the session's conversation ([`conversations`](TRAJECTORY.md#conversations)), though `settings_set` takes them as `session_areas`.

## Project settings live in a config file

**The twenty-one project keys live in one TOML file, `.tmb/config.toml`, in the workspace, beside the record. tmb reads a setting from that file and never from the record. The record holds only the history of the work.**

```mermaid
flowchart LR
    I["tmb init"] --> W["A write, through tmb"]
    P["planner: settings_set, settings_answer"] --> W
    D["The user, on the dashboard"] --> W
    H["The user, by hand"] --> F
    W --> F["The config file: the value in force"]
    W -.-> A["The record: who changed what, as history"]
    F --> R["settings_get, tmb config, session start, hooks"]
```

The planner reads them with `settings_get`. Hooks only read them. Every key is set by a write through tmb, or by the user editing the file; [`wake_from`](#wake_from) only by the user editing the file.

- **Example 1.** The record cannot be read. tmb still reads the base branch and the checks from the file: `readProjectSettings` takes the project folder alone. Planned: a caller that falls back to it when the record cannot be opened, such as the session start or a hook.
- **Example 2.** The planner sets `base_branch` to the value already in force. Nothing is written or recorded.
- **Example 3.** A write names an unknown key, a blank text or a value of the wrong shape. tmb refuses it.
- **Example 4.** Every write goes through tmb, which also records it as a setting change. That history says who changed what. No reader takes a setting's value from it. When `tmb init` adds the settings an older file does not show, or removes [retired keys](#retired-keys), no value changes, so it records nothing. The dashboard's pins are not a setting in this file: they are kept as setting changes in the record, and read from there ([TRAJECTORY.md](TRAJECTORY.md)).
- **Example 5.** The file is local. git ignores tmb's folder, so the file is never committed.
- **Example 6.** The file's first line is a comment that says who may edit it: the user, or an agent with the user's approval. That line is the whole fence. No guard watches the file.
- **Example 7.** A project made before the file holds its settings in the record. The first read writes the file once from the newest setting changes, and records nothing, since no value changes. After that no read takes a value from the record.
- **Example 8.** The file does not parse. tmb refuses to read it, naming the file and the line. It does not fall back to the record.
- **Example 9.** Every read checks each key by the rules a write is checked by: a known key, the right shape, no blank text, an allowed value. A key that breaks one is refused with the file's full path, the key's line and the rule, in the words a write's refusal uses, such as `/home/ana/shop/.tmb/config.toml:4: checks must be a list of commands, got "bun test"`. A key with no line of its own, inside an inline table, is named by its dotted key instead. Nothing reads past it, and nothing falls back to the record.
- **Edge case 1.** The user edits the file by hand. tmb reads the new value. That edit has no history, and no check compares the file with the record.
- **Edge case 2.** `labels` keeps its own rule: a hand-edited list that breaks the list's rules reads as the default list, and `tmb doctor` names it ([The labels list](#the-labels-list)), unless it [holds a key](#no-setting-holds-a-key), which refuses the read.

tmb writes the file whole, through a temp file it renames over the old one, for a person to read and search. The first line says who may edit it, two comment lines say where to ask for help and which page explains every key (a page name, not a path: [the docs never ship](../README.md)), then each setting stands under a comment heading for its group, in this order: Workflow, Remote, Hosts, Dashboard, Repo defaults, Repos. Every setting is shown, [even when unset](#how-the-file-shows-an-unset-setting), except an unset `quota_balancer`. Scalar keys come first, a nested value as dotted keys, one line each, such as `labels.groups.area.labels = {}`. The Remote group ends with the [`sync`](#sync) setting as dotted keys, [in up to three parts](#the-parts-of-sync-in-the-file). In TOML a table takes every key after it, so a `[sync]` table there would take the keys of the Hosts group. The Hosts group ends with one `[role_models.<host>]` table per host, in host id order, each role one inline table, so no key that follows lands inside a table. Then the `[dashboard]` table, then the `[repo_defaults]` table, then one `[repos.<name>]` table per repo, in name order, whose own `sync` comes last in it, in the same parts.

**Every key has a comment that names its values, behind the value when the whole line is at most 80 characters, else on the line above.**

- **A fixed set** is named whole, joined by ` | `, such as `# open | closed | all`, also when it has one value or is `true | false`. A key that takes several of them, as the `[]` shows, has the same comment. The lists come from the code's own constants, so they cannot drift.
- **Any other key** says in a few words what it takes, such as `# a branch name`: the words of its Type line under [Keys](#keys).
- **A setting that is a map**, such as `labels` or `host_roles`, has one comment for all its lines, above the first. When it is one line, the comment stands as any other key's does. `role_models` has its comment above its first table.
- **Lines above** stand over `attribution` as well, saying its risk, and over each of the two groups of `sync` keys, saying whether the preset sets them.
- **Your own comments** do not survive a write: tmb drops each one you add by hand.

```toml
# Only the user edits this file, or an agent with the user's approval.
# For what a setting does and which value to pick, ask your planner: "explain my config.toml"
# Every key: CONFIG.md, in tmb's repository

# Workflow
pr_merger = "human" # human | planner
base_branch = "main" # a branch name
# checks = [] # not set: commands run at each task's close
# shared_folders = [] # not set: folders inside the repo

# Remote
account = ["octo"] # your logins on the remote
wake_from = ["ann"] # logins whose comments may wake a session
# Ends each issue, comment and pull request body posted to the remote
# with a line saying whose decision it was.
# RISK when false: the user and the planner share one remote account,
# so a reader cannot tell which of them a post speaks for.
attribution = true # true | false

sync.enabled = true # true | false

# The preset sets the keys in this group.
# Change one of them and the preset becomes custom.
# ignore still brings in your own pull requests and the issues tmb works on.
sync.preset = "participating" # all-activity | participating | ignore | custom
# sync.issues.enabled = true # not set: true | false
# not set: assigned | authored | commented | mentioned | team-mentioned
# sync.issues.filter = ["assigned", "authored", "commented", "mentioned", "team-mentioned"]
# sync.pull_requests.enabled = true # not set: true | false
# not set: assigned | authored | commented | mentioned | review-requested | team-mentioned
# sync.pull_requests.filter = ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"]
# sync.labels.enabled = true # not set: true | false
# sync.milestones.enabled = true # not set: true | false

# The preset never changes the keys in this group.
sync.mentions_from = "members" # anyone | members
sync.issues.state = "all" # open | closed | all
# sync.issues.direction = "pull" # not set: pull | bidirectional
# fields: your change to a remote issue's labels, type, assignees or priority.
# issues, notes, decisions: each one written in tmb from then on, by you or
# by an agent in its own words, is posted under the account gh is signed
# in as. An issue not queued, as an older one, only when you edit it, whole.
# RISK: a public repo shows them to anyone at once, and an @name in one
# notifies that person.
# sync.issues.push = [] # not set: fields | issues | notes | decisions
# sync.pull_requests.state = "all" # not set: open | closed | all
# sync.pull_requests.direction = "pull" # not set: pull
# sync.labels.direction = "pull" # not set: pull
# sync.milestones.direction = "pull" # not set: pull
# sync.releases.enabled = false # not set: true | false
# sync.releases.direction = "pull" # not set: pull

# Hosts
tmb_files = "private" # private | shared
# each host: planner | reviewer
host_roles.claude-code = "planner"
host_roles.codex = "planner"
role_hosts.worker = "codex" # each role: the id of the host that runs it

# each role: model, effort, range, server or billing
[role_models.claude-code]
worker = { model = "claude-sonnet-5-5", effort = "medium" }

[role_models.codex]
worker = { model = "sol", effort = "medium" }

# Dashboard: its Theme settings
[dashboard]
color_mode = "dark" # auto | light | dark
background = "static" # static | rain | aurora | stars
font = "jetbrains-mono" # jetbrains-mono | geist | system
docks = "shown" # hide | shown
identity = "shown" # shown | hidden

# Repo defaults: what a repo follows when it sets none
[repo_defaults]
graph_resolution = "type-based" # name-based | type-based
# issue_remote = "" # not set: a git remote's name, or an owner/name
# pr_tests needs command and report; its parts deep and panel take the same keys.
# not set: the command that runs the tests of every review
# pr_tests.command = ""
# pr_tests.report = "" # not set: the path of the JUnit XML report it writes
# not set: the command that runs only the failed tests' files again
# pr_tests.retry = ""
# groups of labels, each label with a description, or "remote"
labels.groups.theme.labels."theme/regression" = "Something that worked before is broken."
# each issue type with what it means, or "remote"
types.Bug = "Something is broken."
# each issue field with the values it allows, or "remote"
fields.Priority = ["High", "Low"]
required.type = true # true | false; labels and fields also take names

# Repos
[repos.tmb]
base_branch = "main" # a branch name
```

### How the file shows an unset setting

**Every write shows every setting except an unset `quota_balancer`. An unset one is written with its default where unset and the default behave alike everywhere, else it is a commented-out line marked "not set", which still reads as unset.**

- **Written with the default:** `pr_merger`, `wake_from`, `attribution`, `tmb_files`, `role_hosts`, `graph_resolution` and each key of `dashboard`. A default written into the file stays when a later version of tmb changes that default. While code-graph is not loaded, tmb does not know the default of `graph_resolution` and comments it out.
- **Omitted:** `quota_balancer` stays out of existing files until explicitly set.
- **Commented out:** every other one, such as `# base_branch = "" # not set: a branch name`. Unset says more than an empty value there: not answered yet, follow the remote, or no list. To set one, take the `#` away and give it a value; `pr_tests` needs its command and report together, and a repo its `base_branch`.
- **A key of `sync` left out** is commented out with the value in force, because nobody set it. Beside a named preset in the file, writing a key that the preset sets would also make it `custom`; writing any other key leaves the preset as it is.
- **A repo's own table** shows only what the repo sets.

### No setting holds a key

**Text with the shape of a key is refused in every setting, as a value or as a name, at any depth. A key belongs in the operating system's credential store, such as the macOS Keychain, or in an environment variable, never in a file of the project.**

- **On every way in:** `settings_set`, onboarding's cards, the dashboard, the command line and a read of `config.toml`, whose [retired keys](#retired-keys) count too. Nothing is stored, in the file or the record.
- **The refusal** names the setting, and the line for the file, says where a key belongs and never repeats it: `/home/ana/shop/.tmb/config.toml:4: checks has the shape of a key`. A card's refusal names its question.
- **The shape** is a vendor's prefix, such as `sk-`, `AIza`, `gsk_`, `xai-`, `ghp_`, `github_pat_` or `AKIA`, followed by enough characters, never a length alone, so a commit hash or a long branch name is taken. Names such as `sk-llama-3-8b-instruct` start with `sk-` too, so it counts only before a vendor's word, as in `sk-ant-`, or before one run of 32 characters or more that holds a digit and no hyphen: the branch `users/sk-add_retry_to_uploader` is taken. After a vendor's word, two or more plain words joined by `-` or `_` are a name and are taken, each of 1 to 15 small letters or a number of 1 or 2 digits: `sk-admin-dashboard-redesign` is. Any other 16 characters or more there are refused: with a capital or with letters and digits in one word, as in `sk-admin-dashboard-a1b2c3d4`, or with a longer run of letters or digits, a single run of small letters included, as in `sk-admin-internationalization`. `sk-` and a commit's whole hash, 40 or 64 characters of `0-9a-f`, is a name and is taken. **Limit:** where a name and a key cannot be told apart, the key wins: `sk-` and any other such run is refused, 32 characters of `0-9a-f` included, as some vendors' keys have that form.
- **A private key** counts once the key itself follows its header line. The header alone is taken, so a check may scan for it: `! git grep -e '-----BEGIN RSA PRIVATE KEY-----'`.
- **Example.** A check that needs a key reads it from the environment: `test -n "$API_KEY" && bun test` is taken, and `API_KEY=<the key itself> bun test` is refused.
- **If `config.toml` already holds a key**, stored before tmb refused it, every read of the settings is refused, and so every write through tmb. Take the key out of that line by hand, then revoke it with its vendor, as it stood in a plain file.
- **A key in a comment** of `config.toml` stops no read, since a comment is no setting. `tmb doctor` warns and names its line, never the key.
- **An address loses its credentials in messages and in the record.** Where the text before a `?`, `#`, `"`, `<` or `>` can be a host, with or without a port, it is one; everything else before the last `@` is credentials and goes. **Limit:** three forms cannot be told from an address with a host, so what follows the mark stays: a password that starts with a port's digits and then a mark, as in `https://ana:123?rest@host`; a login with no colon and a mark in it, as in `https://ana?rest@host`; and a password with an `@` and then a mark after text that can be a host, as in `https://ana:pa@part#rest@host`. Write such a character as its percent code, such as `%3F` for `?`.
- **In messages** tmb is stricter, as a word lost costs less than a key shown: `sk-` and 16 characters or more is taken out, unless it is a commit's whole hash or plain words in small letters, such as `sk-add-retry-to-uploader`. Each shape reads the text as it came, and all that any of them finds is taken out.
- **Known limit: a key with no known prefix is not caught.** Nor is an `sk-` key with hyphens in it and no vendor's word, since it looks like a name.
- **Known limit: a key stored before stays in the setting history**, in the record. tmb takes no old row out, which is one more reason to revoke it.

## Keys

**Every key in `SETTING_NAMES`, in `src/engine/workspace/setting-types.ts`, has one heading below, named by the key, in the order `config.toml` writes them: search the file for a key's name to find its heading.** [settings-table.test.ts](../../tests/lint/settings-table.test.ts) checks the headings against the code. Each heading lists the key's type, default, who sets it and what it does.

The groups are the comment headings `config.toml` writes: [Workflow](#workflow), [Remote](#remote), [Hosts](#hosts), [Dashboard](#dashboard), [Repo defaults](#repo-defaults) and [Repos](#repos).

## Workflow

### `pr_merger`

- **Type:** string: `human` | `planner`
- **Default:** unset, read as `human`; tmb writes that default into the file
- **Set by:** the planner via `settings_set` on the user's word
- **Effect:** Who merges a pull request (trustmybot/tmb#570). `human`: the user merges it on GitHub. `planner`: the planner merges it, once every check passed, at the commit a pass or a waiver covers. A rule in the planner's prompt; tmb runs no merge.

### `base_branch`

- **Type:** string: a branch name
- **Default:** unset. Onboarding offers the branch origin names as its default, else the current branch, else `main`
- **Set by:** the planner via `settings_set`, or the user's answer when the planner [picks its question](../flows/2_ONBOARD.md#what-setup-may-ask)
- **Effect:** The branch pull requests merge into. A name git does not allow for a branch (`git check-ref-format --branch`), such as `main, dev`, is refused when it is set, in `repos` too; one already stored is left as it is. Not used in a multi-repo workspace, where each repo has its own in `repos`.

### `checks`

- **Type:** string[]: commands run at each task's close, in a shell
- **Default:** unset. Onboarding offers the commands it finds in the project
- **Set by:** the planner via `settings_set`, or the user's answer when the planner [picks its question](../flows/2_ONBOARD.md#what-setup-may-ask)
- **Effect:** The commands that must pass before a task closes. The list given replaces the old one; `[]` means none. Each command gets 10 minutes. Not used in a multi-repo workspace.

### `shared_folders`

- **Type:** string[]: folders inside the repo
- **Default:** unset, read as none. tmb detects none
- **Set by:** the planner via `settings_set`, named from the repo's toolchain, or the user's answer when the planner [picks its question](../flows/2_ONBOARD.md#what-setup-may-ask)
- **Effect:** The folders every task worktree links from the main folder ([Shared folders are linked](#shared-folders-are-linked-not-installed)). The list given replaces the old one. Not used in a multi-repo workspace.

## Remote

### `account`

- **Type:** string[]: your logins on the remote, at least one, each a GitHub login, `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`. A single login as a string is read as a list of one, in the file and in `settings_set`; tmb always writes the list
- **Default:** unset: every issue is the user's
- **Set by:** the planner via `settings_set`: at [onboarding](../flows/2_ONBOARD.md#the-account-is-ghs-login), while it is unset, to the one login `gh` is signed in as, with no question, or to the user's answer when it asks, as with several; later on the user's word
- **Effect:** The user's login on the remote, for a repo shared with others (trustmybot/tmb#411). Case is ignored. Issues assigned only to others are marked at session start and in `issue_list` (`assignedTo`), not hidden. Whom the planner assigns and asks for a review, and how a list counts: [ISSUES.md](ISSUES.md#who-is-assigned-and-who-is-asked-to-review).
- **The login the sync signs in as.** `settings_get` gives it as `detected.account`, null until a poll's batched ask or a backfill has read it. When `account` does not include it, `tmb doctor` warns and names both.
- **Example.** `account = ["ann", "ann-work"]`: an issue assigned to either login is the user's.
- **Edge case.** `account` is `ana` and `gh` is signed in as `ana-bot`, an agent's own login. The warning is right and, while `ana-bot` is an OWNER, MEMBER or COLLABORATOR of the repo, nothing needs a change, so a session start does not count it. With any other role the text of the pull requests it opens is [withheld from agents](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it): add it after your own login, `["ana", "ana-bot"]`, as the first one is assigned and asked for the review. Its posts then count as yours.
- **Older builds:** a tmb from before lists refuses a config file whose `account` is one, and tmb's next write of any setting turns a single login into a list, so update every tmb on the project first.

### `wake_from`

- **Type:** string[]: logins whose comments may wake a session, each a GitHub login of the form [`account`](#account) takes. A single login as a string is refused: write a list
- **Default:** unset, read as nobody, as `[]` is; tmb writes that default into the file
- **Set by:** the user alone, by hand in `config.toml`. `settings_set` refuses it, so text an agent read cannot add a login through a tool; `settings_get` shows it. No onboarding card asks for it. No guard watches the file ([Example 6](#project-settings-live-in-a-config-file))
- **Effect:** Whose comments on the remote may start a turn in an idle planner session (trustmybot/tmb#1198). A role on the repository, an owner's included, is not enough: only a listed login counts. Case is ignored. One value holds for the workspace, so a repo's policy does not take it. It takes effect only once the owner has [authorized BoToB for the project](../flows/1_INSTALL.md#authorize-botob-for-a-project), as BoToB is the only way tmb wakes a session. Which comments wake, and whom: [COMMUNICATION.md](COMMUNICATION.md#a-comment-wakes-a-session). While it names somebody, tmb keeps [reading comments as long as a planner session is open](COMMUNICATION.md#the-listener-stays-while-a-comment-may-wake-a-session)
- **Example.** `wake_from = ["ann"]`, in a project the owner authorized: a comment written in the last 24 hours by `ann` or `Ann` that mentions the project's account or names a session wakes an idle planner session, and one by `bob`, a maintainer of the repo, wakes none.
- **Edge case 1.** `wake_from = []`, or no such line: nothing on the remote wakes a session.
- **Edge case 2.** The project's own [`account`](#account) is in the list. It still wakes nobody, and `tmb doctor` names it. With `account` unset tmb cannot tell which login is the project's, so what agents post through a listed login wakes, but for the posts that end with [tmb's attribution line](#attribution), which wake nobody through any login.
- **Edge case 3.** A wildcard such as `"*"`, a team such as `"octo/core"` or an empty string is no login. Every read of the file is refused, naming the key and its line, until the user fixes it.
- **Edge case 4.** Someone else with write access to the repository edits a listed login's comment. tmb does not ask GitHub who edited it, so list a login only where you trust those who can edit its comments. What it wakes with is [data all the same](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it), never an approval.
- **Older builds:** a tmb from before this key refuses a config file that holds it, as an unknown setting, so update every tmb on the project first.

### `attribution`

- **Type:** boolean: `true` | `false`
- **Default:** unset, read as `true`; tmb writes that default into the file
- **Set by:** the planner via `settings_set` on the user's word, or the user by hand in `config.toml`
- **Effect:** Whether a post on the remote ends with a line saying whose decision it carries ([ISSUES.md](ISSUES.md#whose-decision-a-post-carries)). `false`: the session start tells the planner that posts take none, and no text tmb sends carries one, also when the record holds whose decision it is; a line on a post is still read and its author stored. An issue, a note or a decision recorded in tmb stores its author either way, so the session start always gives both lines. The user and the planner share one remote account, so with no line a reader there cannot tell which of them a post speaks for. A value that is not `true` or `false` is refused.

### `sync`

- **Type:** object: `enabled`, `preset` and `mentions_from`, and one table per kind, `issues`, `pull_requests`, `labels`, `milestones` and `releases`; in the file [dotted keys](#dotted-keys-or-tables), such as `sync.issues.state`
- **Default:** unset: every key reads as its default in the table below, and a key left out of a set table does too
- **Set by:** the planner via `settings_set`: at onboarding, while they are unset, the default of [issue sync](../flows/2_ONBOARD.md#issue-sync-starts-at-all-activity) and of [whose mentions count](../flows/2_ONBOARD.md#whose-mentions-count), with no question; later on the user's word. It replaces the keys and the tables of the kinds it gives and keeps the others; the user, on the Sync card of the dashboard's Manage drawer, which writes `sync.issues.push`, with the `sync.issues.direction` it needs, for the project and no repo's own, and keeps every other key; a preset and the keys it covers [change each other](#choosing-a-preset-then-changing-one-setting)
- **Effect:** What comes in from the remote ([TRAJECTORY.md](TRAJECTORY.md#how-much-of-the-remote-comes-in)). `enabled = false`, or every kind disabled, is called sync off below; otherwise the syncer runs. The user's change to a mirrored issue's title, body, milestone, state or status is written to the remote first whatever these say; a change to its labels, type, assignees or priority is too only while `sync.enabled` is not `false`, with `sync.issues.direction = "bidirectional"` and `fields` in `sync.issues.push`. What is written in tmb is posted only while `sync.issues.push` names its kind.

| Key | Values | Default |
|---|---|---|
| `sync.enabled` | `true`, `false` | `true` |
| `sync.preset` | `all-activity`, `participating`, `ignore`, `custom` | `all-activity` |
| `sync.mentions_from` | `anyone`, `members` | `anyone` |
| `sync.issues.enabled` | `true`, `false` | `true` |
| `sync.issues.filter` | a list of `assigned`, `authored`, `commented`, `mentioned`, `team-mentioned` | `[]` |
| `sync.issues.state` | `open`, `closed`, `all` | `open` |
| `sync.issues.direction` | `pull`, `bidirectional` | `pull` |
| `sync.issues.push` | a list of `fields`, `issues`, `notes`, `decisions` | `[]` |
| `sync.pull_requests.enabled` | `true`, `false` | `true` |
| `sync.pull_requests.filter` | a list of `assigned`, `authored`, `commented`, `mentioned`, `review-requested`, `team-mentioned` | `[]` |
| `sync.pull_requests.state` | `open`, `closed`, `all` | `all` |
| `sync.pull_requests.direction` | `pull` | `pull` |
| `sync.labels.enabled` | `true`, `false` | `true` |
| `sync.labels.direction` | `pull` | `pull` |
| `sync.milestones.enabled` | `true`, `false` | `true` |
| `sync.milestones.direction` | `pull` | `pull` |
| `sync.releases.enabled` | `true`, `false` | `false` |
| `sync.releases.direction` | `pull` | `pull` |

- **Refused:** an unknown kind or key, or a value outside its list, both in `settings_set` and when the file is read, naming the valid ones. Only issues take `bidirectional`; the other kinds take `pull` alone. A filter that is not empty says whose items come in, so it needs `account`, and so does `preset = "participating"`. One filter does not: `authored` alone on pull requests, as `ignore` has it, which with no `account` takes tmb's own pull requests alone.
- **`sync.enabled`** (trustmybot/tmb#1040) turns all of sync off with one key and keeps every other setting.
    - **`false`:** nothing comes in, releases included, whatever the other keys say; the syncer does not run and `sync.issues.push` sends nothing. The keys keep their values and the preset keeps its name.
    - **Turned on again,** the same choice is in force, and what was skipped comes in ([Widening the setting](TRAJECTORY.md#widening-the-setting)).
    - **Who changes it.** Only a change to the key itself, or an answer to an older session's issue sync card, which drops a `false`. A preset given to `settings_set` leaves it as it is.
    - **Example.** `sync.enabled = false` stands beside `sync.preset = "participating"`. Nothing comes in. The user deletes the line, and participating is in force again.
    - **Edge case.** `sync.enabled = true` beside every kind disabled turns nothing on: the other keys still decide.
    - **Not the same as `ignore`.** `sync.preset = "ignore"` still brings in [the least](#the-presets); only `sync.enabled = false` brings in nothing with one key.
- **`sync.issues.push`** (trustmybot/tmb#948) says which changes and new posts `sync.issues.direction = "bidirectional"` sends to the remote: `fields`, `issues`, `notes` and `decisions`, alone or together. `fields` lets the user change a mirrored issue's labels, type, assignees or priority from tmb ([TRAJECTORY.md](TRAJECTORY.md#a-change-to-a-mirrored-issue-goes-to-the-remote-first)). Without it such a change is refused, the record is unchanged, and the refusal names what to set: both keys under `pull`, `push` alone under `bidirectional`, and `sync.enabled` first while it is `false`.
    - **It needs `bidirectional`.** A `push` that is not empty is refused, in `settings_set` and when the file is read, unless `sync.issues.direction` is `bidirectional`; a direction left out is `pull`. The refusal names both keys. An empty `push` is valid under either direction.
    - **Example.** The keys below let the user relabel a mirrored issue from tmb.

      ```toml
      sync.issues.direction = "bidirectional" # pull | bidirectional
      # fields: your change to a remote issue's labels, type, assignees or priority.
      # issues, notes, decisions: each one written in tmb from then on, by you or
      # by an agent in its own words, is posted under the account gh is signed
      # in as. An issue not queued, as an older one, only when you edit it, whole.
      # RISK: a public repo shows them to anyone at once, and an @name in one
      # notifies that person.
      sync.issues.push = ["fields"] # fields | issues | notes | decisions
      ```

    - **What the direction sends by itself.** Under `bidirectional`, whatever `push` names, tmb puts [a text of the user's back](TRAJECTORY.md#a-text-the-user-kept-is-put-back-on-the-remote) that somebody else edited on the remote and the user chose to keep. For example, `push` is empty, Ann rewrites the user's comment and the user keeps their own: the next sync replaces Ann's text. Under `pull` the user's text stays in tmb alone.
    - **Edge case.** `direction = "bidirectional"` with `push` empty or left out sends no other change than `pull` does, so a change to the labels, type, assignees or priority is refused. A project that set `bidirectional` before `push` existed adds `push = ["fields"]`.
    - **An empty list reads the opposite way in `filter`.** An empty `push` names nothing to send; an empty `filter` leaves nothing out.
    - **What `fields` allows.** The change is written to the remote first, each list whole, the type by its name and the priority as the value of [GitHub's issue field `Priority`](TRAJECTORY.md#the-priority-is-a-write-of-its-own), and the record then holds what the remote answered. New labels are checked against the label list in force before anything is sent.
    - **What `fields` does not send.** Anything else: no local issue, note or decision, and no issue field but `Priority`. An agent's change to a mirrored issue stays refused. What comes in from the remote is the same as under `pull`, and the remote stays the truth. A field changed on both sides is [merged or asked about](TRAJECTORY.md#both-sides-changes-are-merged) by the same rule for every edit.
    - **What `issues`, `notes` and `decisions` post.** Each issue, note or decision the user or an agent writes in tmb while the setting names its kind is queued with the write, for the next sync to post under the account `gh` is signed in as, agents' words included. An issue that is not queued, such as an older one, is posted only when the user edits it, with its whole text. A public repo shows a post to anyone at once, and an `@name` in it notifies that person. The write also starts a sync in the background, at most one every two minutes, and waits for none.
        - **`issues`:** a new local issue whose repo has a GitHub remote, and an open local issue whose title, body, type, priority, milestone, labels, assignees or state the user changes, on the dashboard. An agent's change goes up only while the issue is still queued, waiting or refused; of any other, also one queued before and dropped, the answer says that it stays in tmb, as its whole text would become public. One closed before it is posted is not posted, nor are the notes and decisions that waited with it.
        - **`notes`, `decisions`:** one written on an issue that is on GitHub, or that is itself still to be posted. On any other issue it stays in tmb, and the answer says so.
        - **An exempt repo posts nothing,** whatever the workspace's setting says. What was queued before the repo was exempt waits, and says why.
        - **A kind taken out of the setting,** or `direction` set to `pull` again, drops what waits of it or was refused at the next sync, so naming the kind again does not post it. A write to such an issue, or a note on it, drops it at once, so no text written while `issues` is out of the setting is posted later. [A save on the dashboard's Sync card](TRAJECTORY.md#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) drops at once too. An issue's notes and decisions are dropped with it. A post being sent is settled first; when that issue is on GitHub, an edit of it that is not there yet waits for the user's answer, and its waiting notes and decisions go up while their own kind is named. So [no text of a new issue goes up without that answer](TRAJECTORY.md#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) once `issues` left the setting. A dropped issue is queued again only by the user's edit.
        - **Sync switched off** (`sync.enabled = false`, or `sync.issues.enabled = false`) drops nothing: what was queued waits, and says why. So it does while the repo is exempt, or while only another repo on the same remote does not name the kind. Once that is lifted it goes up, with what was written to a queued issue meanwhile. A new issue, note or decision written meanwhile is not queued.
        - **The notes and decisions of one issue go up in the order they were written,** also after a send that failed: the later ones wait until it goes up, however often it fails. One GitHub refused for its own text does not hold them back.
        - **One refused post holds back no other issue for good.** Where GitHub refuses access, no other post is tried in that sync, and each says why; the next sync tries the issue of the refused one last. Where only opening issues is refused, notes and decisions still go up.
        - **What waits or was refused is told.** `tmb sync` counts it, `tmb sync pending` lists it with why, `tmb doctor` warns of what was refused or waited more than a day, and the session start names what was refused and what waits as GitHub refuses access.
        - **It needs the remote's issues.** With `sync.issues.enabled = false` no issue is read, so tmb could not tell what it posted already: nothing is queued, and what waits says why.
        - **What GitHub leaves out of a new issue**, such as a label it does not take, a priority or a milestone it does not have, waits as a change to that issue, in the name of whoever wrote it. `fields` still decides whether it is sent.
        - **Never posted:** what was written before the setting named its kind, unless it is an issue the user edited since; what an agent wrote on an issue while the setting did not name `issues`, unless the user edited the issue since; a note tmb writes itself; a status that moves with a task; anything on a pull request.
        - **Example.** `push = ["issues", "decisions"]`: an agent files an issue, then a note and a decision on it. The issue and the decision are posted; the note stays in tmb.
        - **Two repos on one remote** must both allow it, as for [`fields`](#sync).
    - **Risk.** A change made here is public on the remote at once, under the account `gh` is signed in to, and tmb cannot take it back; a watcher of the issue may be notified.
- **Releases are off until switched on.** `sync.releases.enabled = true` brings in the repo's releases and tags ([TRAJECTORY.md](TRAJECTORY.md#a-merged-pull-request-is-traced-to-its-first-release)). Setup leaves them off: every preset, `ignore` included, leaves the table as it is.
- **`authored`** matches an item one of the logins in `account` opened.
- **`commented`** matches an item one of the logins in `account` commented on or, for a pull request, reviewed, a review with only a verdict included ([TRAJECTORY.md](TRAJECTORY.md#a-comment-or-a-review-by-the-projects-account)).
- **`review-requested`** matches a review asked of a login in `account`, or of [a team it is in](TRAJECTORY.md#a-team-of-the-projects-account).
- **`mentioned`** matches an item whose text, or a comment on it, mentions a login in `account` ([TRAJECTORY.md](TRAJECTORY.md#a-mention-of-the-projects-account)). A team it is in has a value of its own.
- **`team-mentioned`** matches an item whose text, or a comment on it, mentions a team the account is in, as `@owner/team` ([TRAJECTORY.md](TRAJECTORY.md#a-team-of-the-projects-account)).
- **Teams need a scope.** `review-requested` and `team-mentioned` count the teams of the repo's own organization that the account is in, which `gh`'s sign-in reads with the scope `read:org`. While they cannot be read, the sync goes on with those last read; the planner's session start says so once and `tmb doctor` each time, with the command that grants the scope, `gh auth refresh -s read:org`.
- **GitHub Projects need a scope.** While `gh`'s sign-in lacks `read:project`, the sync leaves the issues' Projects out, and `tmb doctor` warns and names the command that grants it ([GITHUB_FIELDS.md](GITHUB_FIELDS.md#github-projects)). A session start does not count that warning.
- **Set a filter before the first sync.** A filter set or narrowed later removes nothing the record already holds.
- **Older builds:** a tmb from before `sync` refuses a config file that has it, and one from before `enabled`, `preset` and `mentions_from` a file that has any of them, so update every tmb on the project before setting it.
- **A file from before:** `issue_sync` is read when `sync` is not set: `open` as `sync.issues.state = "open"`, `all` and the older `on` as `sync.issues.state = "all"`, and `off` as `enabled = false` on the four kinds that are on by default. `issue_sync` is a [retired key](#retired-keys): what removes it stores `sync` in its place.

#### Dotted keys or tables

**tmb writes `sync` as dotted keys. When you add a key by hand, write a dotted key too, above the first `[table]` of the file.**

- **A file with tables stays valid.** One with `[sync]` and `[sync.<kind>]` tables, as tmb wrote before, reads the same, and tmb's next write turns the tables into dotted keys with the same values. Until that write, add a key inside its table, since a dotted key for the same table is refused too.
- **An empty value** is written as `sync = {}`, or `sync.labels = {}` for one kind, and reads back as set and empty.
- **Edge case.** The file holds `sync.issues.state = "all"` and you add a `[sync.issues]` table below it. TOML allows a table to be defined once, so tmb refuses the file, naming the table's line, such as `config.toml does not parse as TOML at line 12: Cannot redefine a table the file already sets`. Write `sync.issues.enabled = true` beside the other dotted keys instead.

#### The parts of `sync` in the file

**tmb writes the `sync` keys in up to three parts, each after a blank line, so the keys a preset sets stand apart from those it never changes.** A key left out is a commented-out line with the value in force. In a repo's own table it is not shown, and neither is a part with no key set, its comment included. An empty kind, such as `sync.labels = {}`, shows no keys, as TOML takes none beside it.

| Part | Comment above it | Keys, in order |
|---|---|---|
| The switch | none | `sync.enabled` |
| What the preset sets | `# The preset sets the keys in this group.`, `# Change one of them and the preset becomes custom.` and `# ignore still brings in your own pull requests and the issues tmb works on.` | `sync.preset`, then `enabled` and `filter` of issues, pull requests, labels and milestones |
| What it never changes | `# The preset never changes the keys in this group.` | `sync.mentions_from`, then every other key, kind by kind, and all of releases |

- **Example.** From `custom`, with issues narrowed:

  ```toml
  sync.enabled = false # true | false

  # The preset sets the keys in this group.
  # Change one of them and the preset becomes custom.
  # ignore still brings in your own pull requests and the issues tmb works on.
  sync.preset = "custom" # all-activity | participating | ignore | custom
  sync.issues.enabled = true # true | false
  # assigned | authored | commented | mentioned | team-mentioned
  sync.issues.filter = ["assigned"]

  # The preset never changes the keys in this group.
  sync.mentions_from = "anyone" # anyone | members
  sync.issues.state = "open" # open | closed | all
  sync.releases.enabled = false # true | false
  ```

- **Edge case.** An empty kind, such as `sync.labels = {}`, stands in the group its `enabled` belongs to: releases in the last, the others with the preset. An empty `sync = {}` stands alone.

#### The presets

**`preset` says in one word how much of the remote comes in, named as GitHub names a repository's watch options (trustmybot/tmb#1040).** It covers `enabled` and `filter` of the four kinds that are on by default: issues, pull requests, labels and milestones.

| `preset` | GitHub's option | What comes in |
|---|---|---|
| `all-activity`, the default | All Activity | Every issue and pull request, by anyone: the four kinds on, no filter |
| `participating` | Participating and @mentions | What involves the `account`: the four kinds on, issues by `assigned`, `authored`, `commented`, `mentioned` and `team-mentioned`, pull requests by those and `review-requested` |
| `ignore` | Ignore | The least: the pull requests the `account` or tmb's own work opened, with their failed checks, reviews and comments, and the issues tmb is asked to work on, with their open parents and blockers. Labels and milestones are off |
| `custom` | Custom | What each kind's own `enabled` and `filter` say |

- **Each takes all that the next one does.** `all-activity` brings in all that `participating` does, and `participating` all that `ignore` does. GitHub's Ignore never notifies; here nothing at all comes in only under [`sync.enabled = false`](#sync).
- **`ignore` needs no `account`.** With none set it takes tmb's own pull requests alone. An issue comes in when a tool names it, never by itself, and what the record already holds keeps following the remote.
- **Separate keys.** `state`, `direction`, `push`, `mentions_from` and the releases table hold under every preset, and changing one leaves the preset as it is. So `participating` still takes only open issues until `sync.issues.state` says otherwise.
- **No preset in the file** reads as `custom` when one of the four kinds is off or a filter is not empty, else as `all-activity`: what comes in is what the tables say.
- **`mentions_from`** says whose mentions count when a mention of the account, or of a team it is in, brings an item in: `anyone`, or `members`, the `account` itself and the repo's owners, members and collaborators, by the role the remote gives the writer. A role the remote does not name is no member's. The writer is the author of the issue or pull request for its own text, and the comment's author for a comment. It limits only a mention, since anyone can write one, while assigning or asking for a review needs rights on the repo, and a comment that `commented` counts is the account's own.

#### What brings an item in, in order

An issue or a pull request the record does not hold yet is judged by these rules, and the first that matches decides:

1. Sync is off, or its kind is: it stays out.
2. It is tmb's own pull request, an issue a tool names, or an open parent or blocker of a held issue: it comes in ([State and filter](TRAJECTORY.md#state-and-filter)).
3. `state` does not take it: it stays out.
4. The preset is `ignore`: a pull request the account opened comes in, anything else stays out.
5. No filter applies, as under `all-activity` or an empty filter: it comes in.
6. The filter has `authored`, `assigned` or `review-requested`, and the item matches one, a review asked of a team the account is in included: it comes in, whoever wrote it.
7. The filter has `commented`, and the account commented on the item or reviewed it: it comes in, whatever `mentions_from` says.
8. The filter has `mentioned` and the item mentions the account, or it has `team-mentioned` and the item mentions a team the account is in: it comes in, unless `mentions_from` is `members` and someone else wrote the mention.
9. Anything else stays out.

Every comment comes in with its item, whoever wrote it, and what the record holds stays whatever is set later.

- **Example.** `account` is `ann`, with `preset = "participating"` and `mentions_from = "members"`. A stranger's bug report that a maintainer assigned to ann comes in, with every comment. A stranger's issue that says "@ann" and is assigned to no one stays out; it comes in once a collaborator mentions ann in a comment on it.
- **Example of a comment.** With the same settings, ann writes "I can take this" on a stranger's open issue. The next poll brings the issue in with its earlier comments, and the stranger's answer reaches the record though it does not mention her.
- **Example of a team.** `ann` is in the team `core` of `octo`, with `preset = "participating"`. A pull request in `octo/shop` whose review a CODEOWNERS file asks of `core` comes in, and so does an issue that says "@octo/core". One that asks `docs`, or says "@acme/core", does not.
- **Edge case 1.** The same stranger's issue is already held when `members` is set. It stays, and its new comments come in.
- **Edge case 2.** `account` is `ann`, with `preset = "ignore"`. A stranger's issue assigned to ann that says "@ann" stays out, and so does a pull request that asks her review. The user asks the planner to work on the issue: naming it to a tool brings it in, and the next poll its open parent and blockers.
- **Edge case 3.** `mentions_from` changes from `members` to `anyone`, or the preset to one that takes more. The next poll reads whole once and brings in what was skipped ([Widening the setting](TRAJECTORY.md#widening-the-setting)).

#### Choosing a preset, then changing one setting

**Choosing a named preset, any but `custom`, sets every key it covers; changing one of those keys makes the preset `custom`, from the values it had.** Under a named preset the file holds the name and none of the values, so a value the preset gains in a later tmb reaches everyone who chose it.

- **Through `settings_set`,** a named preset drops the covered keys written before and keeps the separate ones. A covered key given under a named preset, or in the same call as one, writes `custom` with every value that was in force and the change on top; choosing `custom` writes those values alone.
- **By hand in the file,** a covered key beside a named preset wins for that key and the rest comes from the preset. tmb reads and names the result `custom`, and its next write of any setting writes the file so.
- **Example.** From `participating`, the user asks to leave mentions out of the issues, so the planner sets `sync.issues.filter = ["assigned", "authored", "commented"]`. The preset is now `custom`, and pull requests keep their six values.
- **Edge case 1.** The covered key says what the preset says already, such as `sync.labels.enabled = true` beside `all-activity`. It was set by itself, so the preset is `custom` all the same.
- **Edge case 2.** `ignore` becomes `custom`. The keys have no word for the issues tmb is asked to work on, so it starts from the nearest: issues off, pull requests by `authored`, labels and milestones off. With `sync.issues.enabled = true` written beside `ignore`, every issue `state` takes comes in, and the other kinds stay so.
- **Edge case 3.** Onboarding sets the default preset with `settings_set`, and only where no preset, `sync.enabled`, `issues` table or covered key is set. `sync.issues.state` keeps its value, `open` by default. An answer to an older session's issue sync card is stored the same way, and `custom` there changes no value but a `sync.enabled = false`, which it drops.

## Hosts

### `tmb_files`

- **Type:** string: `private` | `shared`
- **Default:** unset, read as `private`; tmb writes that default into the file
- **Set by:** the planner via `settings_set` on the user's word, or the user by hand in `config.toml`; one value per project, with no per-repo override
- **Effect:** Whether git sees the agent files and skill folders tmb writes for every host set up. `private`: they stay out of git, through lines in the repo's `.git/info/exclude`, kept in a section of tmb's own between two comment lines (tmb adds and removes lines only there, so a line of yours that reads the same stays), so `git status` shows nothing of tmb's. `shared`: those lines are not added, and the ones tmb added earlier are taken out, so git shows the files as untracked and you commit them if you want your team to have them; tmb never adds, stages or commits a file. Lines an earlier tmb wrote into a repo's `.gitignore` keep those files hidden from git even under `shared`, since tmb never changes `.gitignore`: remove those lines yourself. Under both values `.tmb/` and the config and hooks files tmb created (`.mcp.json`, `.claude/settings.local.json`, `.agents/mcp_config.json`, `.agents/hooks.json`, and `.codex/config.toml` and `.codex/hooks.json` in a project an earlier tmb set up) stay out of git, since they hold paths of one machine. A published skill installed from git stays out of git under both. A change through `settings_set` takes effect at once; one made by hand takes effect at the next `tmb init` or session start, in both directions. A session start where the file still says what tmb last applied reads two small files and runs no git command.
- **Going back to `private` with files git already tracks:** tmb leaves them tracked, because a tracked file ignores `.git/info/exclude`, and says once, in one line, which ones, with the command that stops tracking them while keeping them on disk: `git rm -r --cached -- <paths>`. tmb never runs it. A wrong value is refused, as `pr_merger`'s is: `tmb_files must be private or shared, got "public"`.

### `host_roles`

- **Type:** object: `{"<host id>": "planner" | "reviewer"}`, each host: `planner` | `reviewer`
- **Default:** unset: a host not in it is the `planner`
- **Set by:** `tmb init`, which keeps a host's stored role unless `--role` names another
- **Effect:** Every host set up in the project, each with the role its main agent takes, by host id. The [retired](#retired-keys) `host` key still loads, as a set-up host in the `planner` role when `host_roles` lacks it.

### `role_hosts`

- **Type:** object: `{"<role>": "<host id>"}`, each role: the id of the host that runs it; the role is `worker`, `reviewer` or one the project created
- **Default:** unset: each role is the planner's own subagent, as is a role left out, unless it [starts by command there too](ADAPTERS.md#a-role-that-starts-by-command-on-the-planners-own-host). tmb writes `{}` into the file
- **Set by:** the planner via `settings_set` only when the user asks for a role on another host, or the user by hand in `config.toml`. The map given replaces the old one; `{}` names no host
- **Effect:** The host that runs each role ([ADAPTERS.md](ADAPTERS.md#a-worker-or-reviewer-on-another-host)). When it is not the calling session's host, or the role [starts by command there too](ADAPTERS.md#a-role-that-starts-by-command-on-the-planners-own-host), the briefs of `task_start` and `task_brief` (worker) and of `feature_brief` (reviewer) carry `startOn`: the `host`, the `command` that starts it, which is `tmb role start` with the role, its start line and, for the reviewer, the review picked, the same command as a list in `argv`, and the `folder` to run it in. tmb then runs the host's own command, on the role's model and effort on that host, from [`role_models`](#role_models), and records what the host reports. A docs task has no worker, so its brief carries none. No brief starts a created role: `team_role_list` carries its `startOn` under the same rule, with the project's main folder as the `folder`. A host must be set up in the project, a key of [`host_roles`](#host_roles): `settings_set` refuses another, such as `the role worker's host must be a host set up in the project, claude-code or codex, got "cursor"`, and a start refuses one named by hand. To run one start on another host without changing `role_hosts`, pass `--host <id>` to `tmb role start`, only on the user's word: it wins over `role_hosts` for that start alone, writes no setting, and refuses any host not set up in the project.

### `quota_balancer`

- **Type:** An object for Quota Balancer with a required boolean `enabled` and optional `limits`. Only `codex` and `claude-code` can have limits.
- **Default** — Unset leaves existing launch behavior unchanged. Set `enabled` to `false` to explicitly disable balancing.
- **Set by** — Edit the file or ask the planner to replace the whole setting through `settings_set`. Role hosts and model preferences stay unchanged.

Older files can still use `work_balancer`. The `settings_set` handler accepts that key if an MCP client sends it. Clients that validate calls against the published schema should use `quota_balancer`. Use only one name. Reading a file leaves it untouched. The next write uses `quota_balancer` and keeps the enabled flag and limits.

Each threshold measures the percentage **used** in the five-hour or weekly window. Both endpoints, 0 and 100, are valid. A window left out has no configured cap. An unknown host, window or invalid percentage causes the whole setting to be refused.

```toml
# Quota Balancer
quota_balancer.enabled = true
quota_balancer.limits.codex.five_hour = 80
quota_balancer.limits.codex.weekly = 90
quota_balancer.limits.claude-code.weekly = 85
```

With Quota Balancer enabled, worker and reviewer briefs give a `tmb role start` command even on the planner’s host. The `auto` host in a brief means the command chooses at launch. It considers the hosts in `host_roles` and uses each host’s own role model, effort and range. The planner stays where it is. Existing `role_hosts` preferences for those two roles stay on disk and resume when you remove the setting. Explicit `false` restricts workers and reviewers to the planner’s host. A command that cannot identify that host among multiple planners refuses to start. With balancing off and no limits, an ordinary same-host brief can still offer a native start.

Either way, a role whose [`role_models`](#role_models) pair names a local server, API billing or a paid provider never starts, with a `range` or without. Its brief, or `team_role_list` for a created role, then carries `startRefused` in place of `startOn`, with the reason and the choices, and offers no subagent instead. With balancing off, the pair on the planner’s host decides for a worker or reviewer. A created role goes by its own host’s pair. With balancing on, `auto` stays until the pair on every configured host is ruled out. In a panel, each host’s own pair decides its start, and with balancing off only the planner’s host gets one. In a planner session on a [local model](ADAPTERS.md#a-role-on-a-local-model), every role without a `range` is refused, as it runs on that session’s server. `tmb role start` gives the same reason, whatever the quota or sign-in. The choices are a subscription pair for the role on that host, or removing `quota_balancer`, which also ends the enforcement of its limits. An agent asks the user before changing either.

At each dispatch and retry, Quota Balancer compares the percentage points left below each cap (100% by default) per hour until the host’s reported reset. The lowest window rate limits each host. For example, at noon UTC, 15 points left until 14:00 give 7.5 percentage points/hour, beating 95 points over 168 hours (about 0.57). If the first host also has just one point left for the next five hours, its rate falls to 0.2 and the second host wins.

A configured limit blocks launches **at or above** that percentage, even with balancing off. A pinned host, panel reviewer or resumed conversation must pass the same checks and cannot move to another account to escape a cap. Created roles keep their assigned host. See [subscription launches](ADAPTERS.md#subscription-launches) for sign-in, usage sources and the limits of this check.

### `role_models`

- **Type:** One `[role_models.<host>]` table per host, each role: model, effort, range, server or billing. The `model` string is required. API billing can also set `max_usd`, and with `provider`, `served_by` and `quantization`.
- **Default** — `tmb init` writes [each host's default pair](#the-default-models) for the worker and reviewer. A role without a stored model uses its header's default pair or the host's counterpart. A role with no header model uses the session's pair. An entry for the curator, a role earlier versions had, still loads and runs nothing: it is a [retired key](#retired-keys).
- **Set by** — The user can edit the file or ask the planner to use `settings_set`, which replaces the role maps of the hosts it names. `tmb init` fills unset role preferences.

A family keyword such as `opus` stands for the latest available model of that family, which tmb resolves at launch where the host does not ([how](ADAPTERS.md#each-role-runs-on-its-own-model)). A full model ID runs as stored.

`model` and optional `effort` are the preferred pair, which a start runs on when it names no other. An optional `range` of exactly two pairs, the minimum and then the maximum, bounds what one start may name, and every model between the two is allowed without being listed. Each end is a family keyword and may leave its effort out. The example below allows `opus` at `high`.

- **Order.** tmb holds each vendor's families from the least to the most capable: `haiku`, `sonnet`, `opus`, `fable`; `luna`, `sol`, `astra`; `hydrogen`, `helium`, `neon`, `carbon`. Efforts go `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. A family is found by its name, so a Claude range also works through another provider. A new version of a family needs no change.
- **Effort.** A model between the ends takes any effort its host does. The minimum's own model takes the minimum's effort or a higher one, and the maximum's own model the maximum's effort or a lower one. An end without an effort leaves that side open. With one family at both ends, both efforts bound it. A model that an end's effort bounds needs an effort: without one, the host would pick it. On Antigravity every family needs one, since each variant's ID carries its effort.
- **Refused when started.** A pair outside the range, and on a subagent's start one whose agent file would put another model in its place ([the native hook](ADAPTERS.md#each-role-runs-on-its-own-model)).
- **Refused when saved.** A list of any other length, an end that is no family or one in no order above, an end's effort that is none of those above, ends of two vendors, a minimum above the maximum, a preferred pair outside the range, and a range beside a `server`, whose models have no order.

```toml
[role_models.claude-code]
worker = { model = "opus", effort = "medium", range = [{ model = "haiku", effort = "medium" }, { model = "fable", effort = "high" }] }
reviewer = { model = "opus", effort = "high" }
```

`session` uses the session's model, effort and billing. It stands alone as the model preference. Older files with flat role entries read as Claude Code's map and move under `[role_models.claude-code]` on the next write.

`server` gives the base `http` or `https` address of a local model server. The address cannot include a username, password, query or fragment. The host must support local servers. A role with a server runs through `tmb role start`. See [local model roles](ADAPTERS.md#a-role-on-a-local-model).

`billing = "api"` runs the role through `tmb role start` using the user's API key, up to `max_usd` US dollars per run or $5 when that field is omitted. API billing requires a host that supports it and a hosted model, and a start refuses [a stored model the API does not serve](ADAPTERS.md#a-role-on-the-users-own-api-key). With billing omitted, the run uses the host's billing. See [API-billed roles](ADAPTERS.md#a-role-on-the-users-own-api-key).

`provider = "openrouter"` runs the role on OpenRouter, paid by the user's OpenRouter key, and implies `billing = "api"`. The `model` is then OpenRouter's own full ID, `maker/model`, passed on as written. It goes beside no `server`, `range` or `session`. `served_by` names the one company that may serve the model and `quantization` the weights it may use, each by OpenRouter's own word; both need `provider` and are refused on Codex, which cannot send them. `max_usd` counts [what OpenRouter reports that each request really cost](ADAPTERS.md#on-openrouter).

With a local server on a host whose adapter takes one:

```toml
# each role: model, effort, range, server or billing
[role_models.claude-code]
worker = { model = "qwen3:8b", server = "http://127.0.0.1:11434" }
```

With the user's own API key paying for the worker, up to $2.50 a run:

```toml
# each role: model, effort, range, server or billing
[role_models.claude-code]
worker = { model = "opus", effort = "medium", billing = "api", max_usd = 2.5 }

[role_models.codex]
worker = { model = "sol", effort = "medium", billing = "api", max_usd = 2.5 }
```

On OpenRouter, with the worker's model served by one company at one quantization:

```toml
# each role: model, effort, range, server or billing
[role_models.claude-code]
worker = { model = "z-ai/glm-5", provider = "openrouter", served_by = "coreweave", quantization = "fp8" }
```

#### The default models

**`tmb init` picks defaults for the worker and reviewer of each host where the role has no stored preference.** It prefers the user's own default: Codex's `model` and `model_reasoning_effort` in the user `config.toml` under `CODEX_HOME` or `~/.codex`, and Claude Code's `model` and `effortLevel` in the user `settings.json` under `CLAUDE_CONFIG_DIR` or `~/.claude`. Antigravity's settings hold none tmb can read. Init stores that model's family, such as `astra` or `opus`, when the family resolves to a model no older and the name says nothing more than a provider, version or date. Otherwise it stores the model as written, such as `opusplan` or `opus[1m]`. An effort that is missing, or that tmb does not know for the host, is left unset.

A model that is known not to start, which here includes one the user's own catalog leaves out, gives way to its family when that resolves, even to an older model. Without one, or for a word that names no model, such as Claude Code's `default`, init stores the first recommendation that can start, by its full ID while no Codex catalog resolves its family. When none can, the preference stays unset. Init's log says what it stored and why, unless that is the user's default as written or by its family, with its effort and on no older model.

| Host | First recommendation for the worker and reviewer |
|---|---|
| Claude Code | `opus` at `medium` effort |
| Codex | `sol` at `medium` effort |
| Antigravity | `neon` at `medium` effort |

Later init runs keep each stored preference, including its range, billing and spending limit. To change a preference, ask the planner or edit `role_models` in `.tmb/config.toml`.

## Dashboard

### `dashboard`

- **Type:** object: `{"color_mode"?: "auto" | "light" | "dark", "background"?: "static" | "rain" | "aurora" | "stars", "font"?: "jetbrains-mono" | "geist" | "system", "docks"?: "hide" | "shown", "identity"?: "shown" | "hidden"}`, in the file one `[dashboard]` table
- **Default:** unset. A key left out reads as its own default: `auto`, `static`, `jetbrains-mono`, `shown` and `shown`; tmb writes each into the file
- **Set by:** the user, in the dashboard's Theme menu or by hand; the planner via `settings_set` on the user's word, which changes the keys it names and leaves the others
- **Effect:** How the dashboard looks in this project, in every browser and on every port. `color_mode` is the menu's Appearance: `light` is Light, `dark` is Dark, and `auto` is System, which follows the operating system. `docks` says whether the floating docks hide while not in use (`hide`, Automatically hide) or stay (`shown`, Always shown). `identity` is the menu's Account and machine: whether the header shows the project's remote account and the machine's name (`shown`) or not (`hidden`). The keys and their values are defined once, in `src/theme-settings.ts`, for the engine and the page.

### The project's Theme settings win

**The page shows the project's `dashboard` values, whatever a browser kept.** The server writes them into the page at each load, so the first paint already shows them. A browser keeps the last values it saw in its `localStorage`, and paints them first only when the page came without the project's.

- **Example 1.** The user picks Digital rain in one browser. The page changes at once and saves `background = "rain"`, recorded as the user's change. Another browser, on another port, shows Digital rain at its next load.
- **Example 2.** A browser kept Aurora and the project says Digital rain. The first paint shows Digital rain, and the browser keeps that in place of Aurora.
- **Example 3.** The save fails, because the server refuses it or does not answer. The Theme menu says so in words, and the page returns to the project's value.
- **Edge case 1.** Another tab is open when a setting changes. It shows the change at its next load.
- **Edge case 2.** A browser opens the dashboard on a port it has not seen. It kept nothing for that address, and the first paint shows the project's values all the same.
- **Edge case 3.** The project's values cannot be read, as when `config.toml` holds a value `dashboard` does not take. The page shows the values the browser kept, or else the defaults, and the Theme menu says in words that the read failed and why.
- **Refused.** The dashboard's `/api/theme` route takes one Theme setting's key and value. It writes the `dashboard` table and no other setting.

## Repo defaults

**These eight keys are what a repo follows when it sets none of its own. `config.toml` holds them under a `[repo_defaults]` table; the Settings type and `settings_set` call them by their plain names.** A file from before these keys joined the table, such as one with `labels` at the top level, still reads as before, and the next write moves them under `[repo_defaults]`. A key under `[repo_defaults]` other than these eight is refused.

### `graph_resolution`

- **Type:** string: `name-based` | `type-based`
- **Default:** `type-based`; tmb writes that default into the file
- **Set by:** the planner via `settings_set`
- **Effect:** Which resolution makes the code graph's edges ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#name-based-and-type-based-resolution)). A language with no type-based tool uses `name-based`, and the answer says so. A settings record from before the rename is read under the new names.

### `issue_remote`

- **Type:** string: a git remote's name, or an `owner/name`, such as `upstream` or `octo/shop`
- **Default:** unset: issues come from origin
- **Set by:** the planner via `settings_set` on the user's word
- **Effect:** Where issues come from, such as the upstream of a fork (trustmybot/tmb#411). A remote's name reads that remote's URL; an `owner/name` is that repository on origin's host. A repo of a workspace may name its own in `repos`. When it names a repository other than origin's, as on a fork, pull requests go to it, with the head on origin. A branch's base is then that repository's too ([3_GIT.md](../flows/3_GIT.md#keeping-the-base-fresh)).

### `pr_tests`

- **Type:** object: `{"command"?: string, "report"?: string, "retry"?: string, "deep"?: {"command": string, "report": string, "retry"?: string}, "panel"?: {"command": string, "report": string, "retry"?: string}}`: the command that runs the tests of every review, the path of the JUnit XML report it writes, and the command that runs only the failed tests' files again; in `deep`, the command that runs the tests a deep review adds; in `panel`, the command that runs the tests a panel adds. `command` and `report` go together, and may be left out when `deep` or `panel` is there; `retry` is optional and holds `{files}`
- **Default:** unset: no tests run. `retry` has no default: without it, a run that is not clean is compared with the whole run at the base
- **Set by:** the planner via `settings_set` on the user's word
- **Effect:** The tests of a review, which tmb runs once when the planner opens it, before any verdict: on the feature tip, and on the base commit the tip holds only when the tip's own run is not clean ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#feature-branch-review)). A standard review runs `command`; a deep one runs that and `deep`; a panel runs those and `panel`; a branch that changes only docs runs none ([Tests by review strategy](../flows/3_WORKFLOW.md#tests-by-review-strategy)). A pass checks those suites again under the same reuse rules. A waiver checks `command` alone. Unset, the brief says that none ran; with a part unset, it names that strategy in `tests.noTestsSet`. `command` writes a JUnit XML report at `report`, a path relative to the checkout, such as `bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml` with `.tmb-pr-tests.xml`. The command must exit non-zero when a test file does not load, since the report leaves that file out and a run that exits 0 with a test passed and none failed is clean without the base. A clean run at the tip also hides a test file that stopped running tests there. Each run of `command`, at the tip and at the base alike, gets 30 minutes, apart from the 10 a close check gets; a run past that is stopped and, with no report, refuses the opening, pass or waiver. A test that fails on the tip and passed on the base, or is new, refuses it; one failing on both does not. Each run is in a throwaway worktree, which gets no link to the [shared folders](#shared-folders-are-linked-not-installed) when its lockfile differs from the main folder's. The command must then install the dependencies itself: a run that ends with such a folder still missing refuses the call, whatever its tests gave. `{base}` and `{tip}` in a command become the two commits compared, in the run at either, so a command can pick the tests the change reaches, such as `make test-changed FROM={base} TO={tip}`; the shell's own `${base}` stays. When the command names both and the reuse conditions hold, the branch's newest earlier commit whose run was clean on its own takes the place of `{base}`, so a later tip runs only what changed since then reaches; when that run is not clean on its own, it can refuse the tip, and only a run from the base can make the tip clean ([Each suite, compared](../flows/3_WORKFLOW.md#feature-branch-review)). Outcomes are kept under `.tmb/pr-tests/`. Reuse requires matching commits, command as run, `report`, `retry` and known local inputs, such as the check environment, the programs the suite starts and shared dependency metadata; a tmb update keeps the results unless it changes what counts. One command may write a separate report for each part, and one that names the commits is kept for that pair. When tmb cannot name the programs a command or retry starts, such as with a shell wrapper script, it runs the suite fresh; [3_WORKFLOW.md](../flows/3_WORKFLOW.md#feature-branch-review) says which commands allow reuse. What a program starts in turn is not followed. With matching inputs, [an overlapping call waits for the running suite](../flows/3_WORKFLOW.md#feature-branch-review). `settings_set` replaces the setting whole, so a call passes each part that stays. In a workspace, a repo's own `pr_tests` in `repos` wins whole for that repo's feature branches; a repo with none uses this one.
- **Example:** a deep review adds the tests the change reaches, and a panel the full suite:

```toml
[repo_defaults]
# the command that runs the tests a deep review adds
pr_tests.deep.command = "make test-changed FROM={base} TO={tip}"
pr_tests.deep.report = "deep.xml" # the path of the JUnit XML report it writes
# the command that runs the tests a panel adds
pr_tests.panel.command = "make test"
pr_tests.panel.report = "all.xml" # the path of the JUnit XML report it writes
```

  The first deep review, at tip `T1` on base `B`, runs `make test-changed FROM=B TO=T1`, and it is clean. After a fix, the review of `T2` runs `make test-changed FROM=T1 TO=T2`. Edge case: that run reports a failed test, so the same command, `FROM=T1 TO=T2`, runs at `B`, and the review is refused if the test passed there or did not exist. If it failed there too, the command runs again as `FROM=B TO=T2`, at `T2` and, unless clean there, at `B`, and that result decides. When refused, `T2` has no clean result, and the next tip starts from `T1` again. `make test` names neither commit, so a panel runs it whole at each tip.

- **`retry`:** when the run at the tip reports a failed test, tmb first runs `retry` there with the failed tests' files in place of `{files}`. When every failed test passes this time, the tip is clean. Tests still failing run by `retry` at the base too, and one that passes or does not exist there refuses the review. Everything a retry cannot settle gets the base's whole run, as without one, and so does a run that was stopped, which an exit code above 128 counts as ([Failed tests run again by file](../flows/3_WORKFLOW.md#feature-branch-review)). `retry` writes its report at the same `report`, may name `{base}` and `{tip}` as `command` does, and gets the same 30 minutes at each run. tmb quotes each file for a POSIX shell, so `{files}` stands without quotes, and on Windows no retry runs; the shell's own `${files}` stays. A `retry` without `{files}` is refused. **Set it only when all three hold**, since otherwise a retry can clear a broken branch or never settles anything:
  - **The report names a test file that does not load as a failed test.** With a runner that leaves such a file out, a run with that file and one failed test beside it would be cleared by the retry of the failed test alone, and nobody would see the file that does not load.
  - **`command` runs every test, whatever fails.** `pytest -x` or `--maxfail` stops early, and the tests it never reached would go unseen once the failed one passes.
  - **`retry` does the same setup as `command`**, such as a build. Without it the retry tests something else, such as an old build, or fails at the tip and the base alike.
- **Example:** a review runs the failed test files again before it blames the branch:

```toml
[repo_defaults]
# the command that runs the tests of every review
pr_tests.command = "pytest --junitxml=out.xml"
pr_tests.report = "out.xml" # the path of the JUnit XML report it writes
# the command that runs only the failed tests' files again
pr_tests.retry = "pytest --junitxml=out.xml {files}"
```

  `test_a.py` and `test_b.py` each have a failed test at the tip, so tmb runs `pytest --junitxml=out.xml 'test_a.py' 'test_b.py'` there. The test in `test_a.py` passes now, so it is flaky. The one in `test_b.py` fails again, so the command runs at the base with `'test_b.py'` alone: when the test passes there or does not exist, the review is refused. When it fails there too, `pytest --junitxml=out.xml` runs whole at the base, and that comparison decides. The three conditions hold: pytest reports a file that does not load as an error, which counts as a failed test; the command has no `-x`; and neither command needs a setup step.

- **Example:** the command installs the dependencies only when the folder is missing:

```toml
[repo_defaults]
# the command that runs the tests of every review
pr_tests.command = "[ -d node_modules ] || bun install --frozen-lockfile; bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml"
# the path of the JUnit XML report it writes
pr_tests.report = ".tmb-pr-tests.xml"
```

### `labels`

- **Type:** object: groups of labels, each label with a description, or `"remote"`: `{"groups": {"<group>": {"at_most"?: integer, "labels": {"<group>/<value>": description}}}, "other"?: {"<label>": description}, "mapping"?: {"<project's label>": "<label in the list>"}}`; `"remote"` is the list [last read from the repo's issue remote](TRAJECTORY.md#the-read-of-a-remotes-lists), its triage label mapped
- **Default:** unset: tmb's default list, defined in code and never in the record ([The labels list](#the-labels-list))
- **Set by:** the user, by hand or on the dashboard's Labels page, which edits this list and no repo's own, and whose Back to tmb's defaults takes the key out of the file; it shows a followed list, or a chosen repo's own, read only; the planner via `settings_set`: at onboarding, while it is unset, [the project's own lists or tmb's](../flows/2_ONBOARD.md#the-issue-lists-follow-the-project), with no question, and `types` and `fields` with it; later on the user's word. The syncer writes none of the three
- **Effect:** The project's issue labels ([ISSUES.md](ISSUES.md#the-list-is-a-setting)). A repo of a workspace may name its own in `repos`, which replaces this one whole. Each write is checked against the rules; a hand-edited list that fails them reads as the default, and `tmb doctor` names it.

### The labels list

**The `labels` key is the project's whole label vocabulary: its groups, each label with a description, how many of a group one issue may carry, the project's own labels that are in no group, and a mapping from labels the project already has** ([ISSUES.md](ISSUES.md#the-list-is-a-setting); trustmybot/tmb#417).

```toml
# groups of labels, each label with a description, or "remote"
labels.groups.status.at_most = 1
labels.groups.status.labels."status/triage" = "Not triaged yet: the issue lacks a type, a priority or an area."
labels.groups.area.labels."area/billing" = "The billing pages and their API."
labels.other."needs design" = "Waiting for a design."
labels.mapping."Billing Bug" = "area/billing"
```

- **The rules on a write.** A group's name and a label's value are lower case with no spaces, and a label is written `<group>/<value>` in its own group. Every label has a description. `at_most` is a positive integer, or left out for any number. `other` holds the labels with no group, each by the name the remote spells it with and a description, neither blank; such a label has no limit, and a name sits in a group or in `other`, never both. Every mapping target is a label in the list, in a group or in `other`; the mapping's keys, and the names in `other`, are the project's own, so the naming rule spares them. A refusal names the entry and the rule it breaks.
- **Unset.** tmb's default list is in force: `status` (at most one: `status/triage`), `decision` (at most one: `decision/needs-human`, `decision/reviewed`), `theme` (any number: `theme/design-gap`, `theme/docs-drift`, `theme/regression`, `theme/tech-debt`) and `area`, which names no label of its own and is filled with `area/<name>` for each of the code graph's areas. It lives in code, `src/engine/workspace/label-list.ts`; the record keeps none of it.
- **Shown.** `settings_get` returns the list in force beside the settings, marked as the default when unset; `tmb config` prints it on its `labels` line; the dashboard's Labels page lists it, and says whether it is the default. The page shows the labels in `other` and keeps them on a save, without editing them.
- **Edge case.** The user edits the list by hand and breaks a rule. Readers take the default list instead of failing, and `tmb doctor` names the entry and the rule.
- **Applied.** issue_create and issue_update check an issue's labels against the list in force, and refuse the call with every reason when a label is off the list or a group is over its limit ([ISSUES.md](ISSUES.md#how-fields-and-labels-are-applied)).

### `types`

- **Type:** object: `{"<issue type>": "<meaning>"}`, each issue type with what it means, or `"remote"`, as for `labels`; each name as GitHub has it, capitals and spaces allowed
- **Default:** unset: tmb has no list of types and checks nothing
- **Set by:** the user, by hand or on the dashboard's Types page, which works as the Labels page does for `labels`; the planner via `settings_set` on the user's word
- **Effect:** The issue types the project uses. A blank name or meaning is refused. A repo's own `types` in `repos` replaces this list whole.

### `fields`

- **Type:** object: `{"<issue field>": ["<allowed value>"]}`, each issue field with the values it allows, or `"remote"`, as for `labels`; each name as GitHub has it, and an empty list allows any value
- **Default:** unset: tmb has no list of fields and checks nothing
- **Set by:** the planner via `settings_set` on the user's word
- **Effect:** The issue fields the project uses, such as `Priority`. A blank name is refused. A repo's own `fields` in `repos` replaces this list whole.

### `required`

- **Type:** object with the keys `assignees`, `labels`, `type`, `fields`, `projects`, `milestone`, `relationships`, `development`, any of them left out. Each takes `true` | `false`; `labels` and `fields` also take names, a non-empty list of label groups or of field names
- **Default:** unset: nothing is required
- **Set by:** the planner via `settings_set` on the user's word
- **Effect:** What a new issue and pull request must carry: the sections of GitHub's sidebar. The names in the lists are not checked against `labels` or `fields`, which may be unset. A repo's own `required` in `repos` is read key by key over this one. tmb names what an issue or a pull request lacks of them, leaving out what its repo's remote does not have, and refuses nothing ([ISSUES.md](ISSUES.md#what-the-repo-requires)).

```toml
[repo_defaults]
# each issue type with what it means, or "remote"
types.Bug = "Something is broken."
# each issue field with the values it allows, or "remote"
fields.Priority = ["High", "Low"]
# true | false; labels and fields also take names
required.labels = ["theme"]
required.type = true
```

## Repos

### `repos`

- **Type:** object: `{"<repo path>": policy}`
- **Default:** unset in a single-repo project. In a multi-repo workspace `tmb init` fills it with the repos it finds
- **Set by:** `tmb init`; the planner via `settings_set`
- **Effect:** One policy per folder of a workspace, by its path from the workspace folder.

### The `repos` policy

A repo is named by its path inside the workspace, relative and with forward slashes, such as `tmb` or `apps/web`. Any field not in this table is refused.

| Field | Type | Effect |
|---|---|---|
| `base_branch` | string | The branch the repo's pull requests merge into. Required unless the repo is exempt. |
| `checks` | string[] | The checks the repo's tasks run. |
| `shared_folders` | string[] | The folders the repo's task worktrees link from its main folder. |
| `graph_resolution` | `name-based` \| `type-based` | The repo's own resolution for the code graph's edges. A repo that names none follows the workspace's. |
| `issue_remote` | a git remote's name or an `owner/name` | Where the repo's own issues come from, as the workspace key `issue_remote`. A repo that names none follows the workspace's. |
| `pr_tests` | `{"command"?: string, "report"?: string, "retry"?: string, "deep"?: {…}, "panel"?: {…}}` | The tests run for the repo's feature branches when a review opens, and when a pass or a waiver is recorded with no result kept, checked as the workspace key `pr_tests` is. It wins over the workspace's, whole; a repo that names none follows the workspace's. Set only on the user's word. |
| `labels` | object, as the workspace key `labels` | The repo's own label list, which replaces the default whole; a repo that names none uses the default. One that breaks the rules reads as tmb's default list, and `tmb doctor` names it. |
| `types` | object, as the workspace key `types` | The repo's own issue types, replacing the default whole. |
| `fields` | object, as the workspace key `fields` | The repo's own issue fields, replacing the default whole. |
| `required` | object, as the workspace key `required` | What the repo's issues and pull requests must carry, read key by key: the repo's own, else the default's, else `false`. |
| `account` | string[], as the workspace key `account` | The user's logins for the repo, replacing the workspace's whole. |
| `attribution` | `true` \| `false` | Whether posts on the repo's remote end with an attribution line, as the workspace key [`attribution`](#attribution). |
| `pr_merger` | `human` \| `planner` | Who merges the repo's pull requests, as the workspace key [`pr_merger`](#pr_merger). |
| `sync` | object, as the workspace key `sync` | What comes in from the repo's remote, [over the workspace's key by key](#a-repos-own-sync). |
| `exempt` | `true` | tmb does no work in the repo and wires nothing in it. Its own `account`, `attribution`, `pr_merger` and `sync` stay in the file with no effect, as its `checks` do: the workspace's are in force there. A change to one of its issues still needs [the repo that decides for the issue's remote](#a-repos-own-sync) to allow it, or every repo whose sync is on when tmb cannot tell which one decides. |
| `git` | `false` only | The folder is not a repo: tmb records it and leaves it alone. It takes no other field. |

### Which value wins

**The repo's value wins, then the workspace's, which is only the default, then tmb's own default** (trustmybot/tmb#1048). It holds for every setting both levels take. `labels`, `types`, `fields`, `account`, `attribution`, `pr_merger` and the other single values are replaced whole; `required` and `sync` are read key by key.

- **Example.** The workspace has `account = ["ann"]` and `pr_merger = "planner"`, and `[repos.shop]` has `account = ["ann-work"]`. In `shop` the user is `ann-work` alone and the planner merges; in every other repo the user is `ann`.
- **Where it holds.** Every reader takes the value in force for the repo it acts on: a poll, a backfill, the listener, a change to a mirrored issue, whose post an issue, a comment or a pull request is, what the planner is told, and `tmb doctor`. A login of one repo's `account` is a stranger in a repo whose `account` does not hold it.
- **An item with no repo in the record,** or whose repo is not in `repos`, as after a rename, goes by the workspace's values. What is sent to its remote needs [the repo that decides for that remote](#a-repos-own-sync) to allow it too, or every repo whose sync is on when tmb cannot tell which one decides.
- **What the planner is told.** Its session start names the repos where `attribution` differs, and the news names who merges in each repo where `pr_merger` differs. A workspace whose repos do not differ reads the same text as a project of one repo.
- **What a repo cannot set.** `host_roles`, `role_hosts`, `quota_balancer`, `role_models`, `tmb_files` and `dashboard` are the workspace's alone, because one session works across its repos: it runs on one host, with one set of role models and one dashboard.

### A repo's own `sync`

**A repo that sets one key of `sync` keeps the workspace's others, by four rules.** Under each, a key neither level sets reads as its [default](#sync).

1. **A preset of the repo's own** takes none of the workspace's keys that [a preset covers](#the-presets), each kind's `enabled` and `filter`. The other keys still come from the workspace.
    - **Example.** The workspace has `sync.preset = "participating"` and `sync.issues.state = "all"`, and the repo `sync.preset = "all-activity"`. Every issue of the repo comes in, by anyone, open or closed.
2. **A covered key with no preset** makes the preset `custom` for that repo alone, from the values in force for the workspace.
    - **Example.** Under the same workspace, the repo has `sync.issues.filter = ["assigned"]`. Its issues come in by `assigned` alone, and its pull requests by the six values of `participating`.
3. **`sync.issues.direction = "pull"` with no `push`** leaves the repo's `push` empty, whatever the workspace's.
    - **Example.** The workspace has `sync.issues.direction = "bidirectional"` and `sync.issues.push = ["fields"]`, and the repo `sync.issues.direction = "pull"`. A change to the labels of the repo's mirrored issue is refused.
4. **`sync.enabled`** of the repo wins both ways.
    - **Example.** The workspace has `sync.enabled = false` and the repo `sync.enabled = true`. Only that repo syncs.

What is in force for the repo is checked as the workspace's `sync` is: `push` needs `bidirectional`, and a filter or a preset that needs `account` needs one in force for the repo, its own or the workspace's. A write at either level that breaks this is refused, naming the repo, and nothing is stored.

- **Example.** `[repos.shop]` has `sync.issues.push = ["fields"]`, and the workspace `sync.issues.direction = "bidirectional"`. Setting the workspace's direction to `pull` is refused: `in the repo shop, sync.issues.push needs sync.issues.direction = "bidirectional": set the direction, or leave push empty`.
- **Edge case.** The workspace's own `sync` is checked against the workspace's `account` alone. `participating` there needs an `account` there, though each repo has one.
- **`sync` and `repos` in one `settings_set` call** are checked as the whole the call leaves behind. Setting the workspace's direction to `pull` and taking `shop`'s `push` out in one call is stored; a call whose result breaks a rule stores nothing.

**Repos on one remote are read by the settings of one of them, the deciding repo: the first by path whose sync is on. Sending needs both that repo and the issue's own.** What the `sync` of the others says of reading has no effect, and `tmb doctor` and `tmb sync` say so in one line. Their `sync.issues.direction` and `sync.issues.push` still count: a change to an issue's labels, type, assignees or priority is sent only when the settings in force for its own repo and for the deciding repo both allow it ([the rule](TRAJECTORY.md#repos-on-one-remote)). The deciding repo goes by the remote the issue is on, so it is asked for an issue of an exempt repo, of one not in `repos` and of one that now takes its issues from another remote as well. A repo is matched by the remote its issues come from: the one [`issue_remote`](#issue_remote) names, and origin only when it is unset. So a fork whose origin is `ann/shop`, with `issue_remote = "acme/shop"`, is on `acme/shop`. When no repo whose sync is on takes its issues from that remote, tmb cannot tell which one decides, so every repo whose sync is on must allow the change, and the issue's own repo too. When no repo's sync is on, and in a single-repo project, the issue's own settings decide alone.

- **Example of a rename.** `api` and `web` are clones of `acme/shop`, which was renamed to `acme/store` on GitHub. New issues carry `acme/store`, from their page address, while both origins still say `acme/shop`, and neither has an `issue_remote`. `api` has `sync.issues.direction = "pull"`, so a change to the labels of `web`'s issue is refused. Point both origins at the new name with `git remote set-url origin <address>`, and `api` decides, as before the rename; or set `api` to send fields, and the change goes through. Were they forks with `issue_remote = "acme/shop"`, their origins would stay as they are, and `issue_remote` would be set to `acme/store` where it is set, for the repo or the workspace. With `issue_remote = "upstream"`, it is `git remote set-url upstream <address>`.
- **Two names count as two remotes.** While one repo takes its issues from the old name and another from the new one, by origin or `issue_remote`, tmb takes them for two remotes, until the names agree.
- **Example of reading.** `api` and `web` have the same origin, and only `web` sets `sync.issues.state = "all"`. The default in force for `api` decides, so no closed issue comes in. Set it for `api`, or for the workspace.
- **Example of sending.** `api` has `sync.issues.direction = "bidirectional"` and `sync.issues.push = ["fields"]`, and `web` has `sync.issues.direction = "pull"`. A change to the labels of an issue of `web` is refused, naming `web`'s direction; one of `api` is sent.
- **Example of an exempt repo.** `api` is `exempt`, `web` has `sync.issues.direction = "pull"`, and the workspace is `bidirectional` with `push = ["fields"]`. A change to the labels of an issue of `api` is refused, naming `web`'s direction.

```toml
[repos.shop]
base_branch = "main" # a branch name
account = ["ann-work"] # your logins on the remote

# The preset never changes the keys in this group.
sync.issues.direction = "pull" # pull | bidirectional
```

## Retired keys

**A retired key is one tmb removed from the file. `RETIRED_KEYS`, in `src/engine/workspace/retired-keys.ts`, is the one list of them, and the table below repeats it.** An old file keeps loading: a replaced key is read under its new name, and one with no replacement loads with any value but [text with the shape of a key](#no-setting-holds-a-key) and does nothing.

| Key | Where | Replaced by | Why |
|---|---|---|---|
| `host` | top level | `host_roles` | `host_roles` names every host set up, where `host` named one. |
| `graph_links` | top level, `repo_defaults`, `repos` | `graph_resolution` | the setting took the field's own term, and its values did too. |
| `work_balancer` | top level | `quota_balancer` | Quota Balancer selects subscriptions by remaining quota. |
| `issue_sync` | top level | `sync` | `sync` says what comes in for each kind, where `issue_sync` covered issues alone. |
| `branching_strategy` | top level, `repo_defaults`, `repos` | nothing | the planner groups the tasks into pull requests. <!-- doc-review-ignore: retired_name --> |
| `review_mode` | top level, `repo_defaults`, `repos` | nothing | every task is reviewed with its feature branch. |
| `host_billing` | top level, `repo_defaults`, `repos` | nothing | tmb works out [how a run was billed](TRAJECTORY.md#how-a-run-was-billed-and-by-whom-its-model-was-served) by itself. <!-- doc-review-ignore: retired_name --> |
| `botob` | top level | nothing | BoToB is a required part of tmb, so it has no switch. <!-- doc-review-ignore: retired_name --> |
| `curator` | `role_models`, `role_hosts` | nothing | tmb no longer has this role; what a role the project created under this name has stays. |

What removes them keeps the value of a replaced key under its new name, and records no setting change, as no value in force changes:

- **`tmb doctor`** names them all in one warning, each with its path, such as `repos.web.review_mode`, and never with its value. `tmb doctor --fix` removes them without asking. Every other line and comment stays; a comment on a removed line goes with it.
- **`tmb init`** removes them the same way, and its screen and its log say which.
- **Every other write of the file** leaves them out.

An update by itself changes no config file. A planner's session start names each retired and each unknown key in one line, with the command, until it is fixed ([1_INSTALL.md](../flows/1_INSTALL.md#session-start)).

- **Edge case 1.** A key tmb never had is reported apart, as unknown, and is never removed: it may be a typo the user wants to fix.
- **Edge case 2.** The record cannot be read, so tmb cannot tell whether the project created a role named `curator`. Doctor leaves that role's pair and host alone and does not name them.
- **Edge case 3.** A project that had BoToB off in an old `[botob]` table has it on. Once the table is gone, an older tmb goes by its own defaults: BoToB on, and no wakes for comments. <!-- doc-review-ignore: retired_name -->

## Unset means not set

**A key the file comments out is null until someone sets it. A key tmb writes with its default reads as that default from tmb's first write of the file on ([which keys are which](#how-the-file-shows-an-unset-setting)). A null key reads as its Default column says; a key with no default, `base_branch` or `checks`, blocks the work that needs it, and tmb never picks a value for it.**

- **Example.** A session starts as the planner and `base_branch` or `checks` is empty. The session start says so, and the planner applies the base branch and the checks ([`2_ONBOARD.md`](../flows/2_ONBOARD.md)).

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
- **Example 5.** The main folder sits on an old branch and a task is cut from a newer base whose `bun.lock` differs. The main folder's `node_modules` was built for the old lockfile, so tmb links no shared folder into that worktree; `task_start`, `check_dry_run` and `feature_brief` name the folders left unlinked and the lockfile that differs, and say to install the dependencies in the worktree with the project's own install command. A parallel worktree whose lockfile matches the main folder is still linked. tmb installs nothing and never changes the main folder. A review's test run has nobody to install by hand, so there [the `pr_tests` command installs them](#pr_tests).
- **Edge case.** Before linking, tmb compares the lockfiles in the project's folder (`bun.lock`, `bun.lockb`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `uv.lock`, `poetry.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock`) in the main folder and the worktree, by content; one that differs, or that only one side has, withholds the links. With no lockfile on either side, it links as above. A monorepo's nested lockfiles are not compared.
- **Edge case.** The project sits in a subfolder of its repo, such as `app/`. Its shared folders are linked in the same subfolder of the worktree, `app/node_modules`, and the lockfiles compared are the ones there.
- **Edge case.** The list is empty, or the main folder lacks a folder it names. The worktree has no link there: `task_start` names the missing folder, and a worker that finds a shared folder not linked reports it to the planner.

## Kept per machine, not in the record

**Three settings belong to the person, not the project.** They are kept in each channel's program state folder, such as `~/.local/state/tmb-dev`.

| Setting | Values | Default | Set by | Effect |
|---|---|---|---|---|
| feedback program | `on` \| `off` | `on` | `tmb feedback on` and `off` | Whether the planner may offer to draft a bug report. `tmb feedback` works either way. |
| explanation style | `adaptive` \| `plain` \| `technical` | `adaptive` | `tmb explain <style>`; `tmb explain` shows it | How the planner explains technical work in its replies to the user: `adaptive` matches the user's own wording, `plain` leads with the outcome in everyday words and defines each term on first use, `technical` uses precise field terms with no glossing. Only the planner's session start carries it; docs, specs, issues, decisions and messages to workers and reviewers keep precise field terms in every style. |
| update mode | `auto` \| `notify` \| `off` | `auto` | `tmb update mode <mode>`; `tmb update mode` shows it | What tmb does by itself about a newer build while a session is open: `auto` installs it, `notify` keeps it and has the planner tell the user once, `off` never looks ([1_INSTALL.md](../flows/1_INSTALL.md#an-open-session-looks-for-updates)). `tmb update` works in every mode. |

## Environment variables

| Variable | Effect |
|---|---|
| `TMB_START_LINE`, `TMB_START_ID`, `TMB_START_PROJECT` | Set by `tmb role start` on the host it starts, never by hand: the start line of the role the session is for, an id of that one start, and the project folder it was started from ([ADAPTERS.md](ADAPTERS.md#a-worker-or-reviewer-on-another-host)). |
| `TMB_START_MODEL`, `TMB_START_EFFORT`, `TMB_START_LOCAL=1` | Set beside them, never by hand: the model and the effort the start runs on, when it names a model of its own or runs on a local one, and the mark of a start on a local model. Only `1` counts. |
| `TMB_START_PARENT` | Set beside them, never by hand: the record's id of the host session the start was made from, when there is one. |
| `TMB_START_BILLING`, `TMB_START_OPTIONS`, `TMB_START_RESUMES` | Set beside them, never by hand, and read by tmb's hooks in the started host: `api` when the user's API key pays for the start, the options its command was built from, as JSON, and the id of the question whose answer it goes on with. Each is set only when it applies. |
| `TMB_ANTHROPIC_API_KEY` | Set by the user: the Claude API key that pays for a role on Claude Code with `billing = "api"`. Read by `tmb`, which takes it out of its own environment as it starts, and handed to the started Claude Code alone ([ADAPTERS.md](ADAPTERS.md#a-role-on-the-users-own-api-key)). |
| `TMB_OPENAI_API_KEY` | Set by the user: the OpenAI API key that pays for a role on Codex with `billing = "api"`. Read by `tmb`, which takes it out of its own environment as it starts, and handed to the started Codex alone, under the same name ([ADAPTERS.md](ADAPTERS.md#a-role-on-the-users-own-api-key)). |
| `TMB_LOCAL_SERVER`, `TMB_LOCAL_MODEL`, `TMB_LOCAL_EFFORT` | Set by `tmb role start planner --server`, never by hand, and read by that session's tool server, hooks and `tmb` commands: the local server, the model and, when one was named, the effort that every role it starts runs on, except one with a server or a `range` of its own ([ADAPTERS.md](ADAPTERS.md#a-role-on-a-local-model)). |
| `TMB_UNATTENDED=1` | Marks the run as one where no one can answer. Only `1` counts. |
| `TMB_NO_UPDATE=1` | Turns self-update, whatever the update mode, the installs and updates of BoToB and the [daily price copy](TRAJECTORY.md#prices-are-copied-once-a-day) off. |
| `TMB_NO_BOTOB_INSTALL=1` | Stops tmb from [installing and updating BoToB](../flows/1_INSTALL.md#botob-one-program-for-every-project), `tmb-dev botob install` included. A BoToB that is there stays in use. |
| `TMB_NO_FEEDBACK=1` | Turns the feedback program off, whatever the setting says. |
| `DO_NOT_TRACK=1` | The same as `TMB_NO_FEEDBACK=1`. |
| `TMB_FEEDBACK_REPO=owner/name` | Sends reports to another repo. |
| `TMB_STATE_DIR` | Names the program's machine-wide state folder. |
| `BTB_HOME` | Names the BoToB data folder, as an absolute path. tmb keeps to [one folder for each state folder](../flows/1_INSTALL.md#one-botob-folder-for-each-state-folder). |
| `TMB_TEST=1` | Marks a test run: the record is looked for only in the folder given, never in its parents. Only `1` counts. Set by the test preload. |
| `TMB_RELEASES_URL`, `TMB_RELEASES_API` | Name another release repo for the installer and the updater. |
| `TMB_CODE_GRAPH_RELEASES_URL` | Names another code-graph release repo to download code-graph from. |
| `TMB_CHANNEL`, `TMB_INSTALL_VERSION` | Read by the installer: the channel to install, or one exact release. |
| `TMB_NO_MODIFY_PATH` | Read by the installer: leave the shell's PATH setup alone. |
