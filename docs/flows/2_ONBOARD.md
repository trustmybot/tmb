# First contact

Flow 2.1 in [FLOWS.md](FLOWS.md): how tmb learns a project's shape, its policy and [its checks](#the-repos-checks). Init comes first and asks nothing. The planner's onboarding follows at the first session.

```mermaid
flowchart TD
    A[User runs init in the project] --> B{In a git work tree?}
    B -- yes --> P1[A project of one repo]
    B -- "no, repos below" --> P2[A workspace: its repos share one record]
    B -- "no, none below" --> P3[init runs git init: one repo]
    P1 --> C[Record created, host wired, push hook added, code graph indexed]
    P2 --> C
    P3 --> C
    C --> D[Default models stored, the other settings left empty; init shows how to start each host]
    D --> E[First session: the engine tells the planner what is empty and what it found]
    E --> F[Planner works out the base branch, the checks and the shared folders, applies them and shows them]
    F --> I{Someone can answer?}
    I -- yes --> Q["Planner asks the account, issue sync, whose mentions count, the issue lists, each role's model and how each host is billed on cards"]
    I -- "no, unattended run" --> J
    Q --> J[Planner names the project's areas]
    J --> K[Session starts say nothing more about settings]
```

**Onboarding is the planner's: its onboarding skill and tmb's settings tools, in one session.** tmb has no onboarding command. Outside a session the user sets a value by editing `.tmb/config.toml`, which tmb checks each time it reads it ([Settings live in the config file](#settings-live-in-the-config-file)).

## Steps

Each step, who takes it and what it leaves in the record.

| Step | What happens | Who | Leaves |
|---|---|---|---|
| The project | No question. The record is the nearest one in the folder or above it. `tmb doctor` shows other records above or below. Init refuses a second project in a repo whose push hook already names another. | init | nothing |
| The remote | No question. tmb reads each repo's remote when it needs it. With none, nothing is pushed and no pull request opens ([3_GIT.md](3_GIT.md)). | engine | nothing |
| The base branch | Per repo: origin's default branch, else the current branch, else `main`. | init in a multi-repo workspace, else the planner | each repo's base branch |
| Bug reports | The feedback program ([1_INSTALL.md](1_INSTALL.md#bug-reports)): on with a notice on dev and rc; on stable the planner asks at each session start until the person answers, once per machine. | init's last lines, or the planner | the person's setting, per machine and channel |
| The push gate | No switch. Init installs the hook. Where a repo's pre-push hook is another tool's, init leaves it alone unless it runs with `--add-push-gate`, which adds tmb's one line first in it. A repo marked exempt gets none ([3_GIT.md](3_GIT.md)). | init | git's pre-push hook per repo |
| The checks | Found in the project and stored as a setting, not as a file in the repo ([The repo's checks](#the-repos-checks)). | the planner | the checks, per repo in a multi-repo workspace |
| The shared folders | No detection. The planner names the folders the repo's install step fills, such as `node_modules`, then installs the dependencies in the main folder ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)). | the planner | the shared folders, per repo in a multi-repo workspace |
| The areas | Once the code graph is built, the planner names the parts of the project, one line each, and writes them. It asks nothing ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#when-the-areas-change)). | the planner | the areas |
| The design docs | Planned (trustmybot/tmb#302). Where the high-level design is, or in a project with none, where to keep it: a folder in the repo, a link outside it, or the record ([the three layers](../architecture/README.md#three-layers-of-knowledge)). | the planner's question | where the design is kept |
| The account | [Proposed from the login `gh` is signed in as](#the-account-is-proposed-from-ghs-login), while none is set and that login is known. Unset, every issue counts as the user's. | the planner's card | [`account`](../architecture/CONFIG.md#account) |
| Issue sync | [The user's choice](#issue-sync-is-the-users-choice): all activity, participating or ignore. All activity while unset. | the planner's card | `preset` in the [`sync`](../architecture/CONFIG.md#sync) setting |
| Whose mentions count | [Asked only under participating](#whose-mentions-count-is-a-second-question): anyone's or members'. Anyone's while unset. | the planner's card | `mentions_from` in the [`sync`](../architecture/CONFIG.md#sync) setting |
| The issue lists | [One question at most](#the-issue-lists-are-one-question): the labels, issue types and issue fields on the remote, or tmb's own. | the planner's card | each repo's `labels`, `types` and `fields` |
| The models | A model and an effort for the worker and the reviewer ([Local models at setup](#local-models-at-setup)). The host's adapter names the hosted choices and recommends one for each role ([ADAPTERS.md](../architecture/ADAPTERS.md#each-role-runs-on-its-own-model)); on a host that takes a local server, `settings_questions` also offers usable models found on this machine. "Same as this session" runs a role on the session's model and effort. Init has stored [each host's default](../architecture/CONFIG.md#the-default-models), which the card recommends first, and an unattended run keeps it. | init, then the planner's card | each role's model and effort (with its local server when picked) |
| The billing | [How each host is billed](#how-each-host-is-billed-is-asked-once): subscription, API key or not sure. While unset, unknown unless the host itself says it. | the planner's card | [`host_billing`](../architecture/CONFIG.md#host_billing) |

Any of these values the user can also set by editing `.tmb/config.toml`, or by asking the planner.

## Init asks nothing

**Init never waits for input, on a terminal or not. It sets up the installed hosts and preserves existing roles by default.** Use `--host <id>` to configure a single host. Two other flags affect setup. `--add-push-gate` adds tmb's line to a pre-push hook another tool owns, and `--role <planner|reviewer>` names the role this host's main agent takes ([the reference](../reference/README.md#init)).

- **Example 1.** The user runs init in a repo. Init creates the record, wires the host, adds the push hook and has [a background process build the code graph](#when-init-builds-the-code-graph). The build installs the pinned tool of each detected language the machine has no copy of, such as the TypeScript compiler, and asks nothing: a language's own toolchain is never installed. Init names no missing tool that this build installs; one it cannot install, such as with installs off in the machine's `tools.json`, gets a line naming the fix. Its [log](#init-shows-little-and-leaves-the-rest-to-the-planner) says how the empty settings get filled: ask the planner, or edit `.tmb/config.toml`.
- **Example 2.** The folder is not a git work tree and holds repos. It becomes a multi-repo workspace: init records every top-level folder, repo or not, and finds repos up to two folders down. Here init also sets each repo's base branch and the checks found in it. Later steps never scan or guess ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **Example 3.** The folder is not a git work tree and holds no repo. Init runs `git init`, and the folder is a project of one repo.
- **Example 4.** With Claude Code and Codex installed, init configures both. Choose one for your session and follow its [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session). Running init later adds newly installed hosts.
- **Edge case.** No supported host is installed. Init stops and changes nothing.
- **Edge case.** Installs are turned off in `tools.json`, or an install fails (offline, a bad checksum). The build still succeeds by name-based resolution. Init says that installs are off; a failed install in the background build is named by `tmb doctor` and the next session start.

## Init shows little and leaves the rest to the planner

**The least a successful init gives is that a planner can read its prompt. The screen shows only the steps to that; the planner settles everything else.**

The screen, on a terminal or not, holds which hosts tmb is set up for, the numbered [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session) of each host set up in the project, one line when some things are left, the feedback program's notice when it is due, and the log's path. Every detail and each problem is in `.tmb/init.log`, written anew at each run with the time and tmb's version at the top, and with no key in it.

| What goes wrong | What init does |
|---|---|
| No supported host, a record that cannot be opened or created, another project in the repo, or no chosen host that can be wired | Stops with the error |
| Anything else, such as one host of several, the default models, the role files, the push hook or the code graph | Logs it as a problem, goes on and exits 0 |

The planner's session start names what is left, each with its fix, from two places:

- **The problems of the last init**, kept whole in `.tmb/init-problems.json`. The next init writes the file anew, and one with no problem deletes it. An init with `--host` keeps the problems of the other hosts, except for agent files that could not be written: every init, one with `--host` too, tries those again for each host set up, and the problem goes only once they are written. A workspace whose repos are all exempt has no push gate to write, which is a line of the log and no problem.
- **What the session finds when it starts**, so a thing that is done is not named again: what its own host still needs, a repo with no commit, a pre-push hook that is another tool's, and a missing language tool.

At most three problems and host needs are named, fewer where the host's room is short, and always the first. A line counts the rest and has the planner read them in the log now and name them to the user. A problem over 600 bytes, or a long one on a host whose start is nearly full, as Codex's is, is shown shorter: the folders of its path go first, its file's name and the end of its reason stay, and it says where the whole line is, in init's log. The planner settles them with the user and never asks the user to debug.

- **Example 1.** Codex's config cannot be parsed and Claude Code is wired. Init exits 0 and shows Claude Code's steps. Its planner names Codex's file, settles it with the user and runs `tmb init --host codex`, which clears the problem.
- **Example 2.** In a new Antigravity project the user's settings do not allow tmb's tools. The planner offers to add the rule, and edits the file on the user's yes. The next session start says nothing of it.
- **Edge case.** `--host codex` names one host, and it cannot be wired. Init stops with the error, whatever other host the project has.
- **Edge case.** No one can answer in the run. What the host still needs takes the user's yes, so the session start leaves it out.
- **Edge case.** A tmb file the user edited is kept. Init exits 1, and the line on what is left says why and names the conflict log.

## When init builds the code graph

**Init waits for no code graph: one background process builds what is missing or behind, one repo after another.** Init decides per repo, by the test a lookup makes:

| The repo's code graph | What init does |
|---|---|
| Current with its base branch's newest commit | Builds nothing and names the commit |
| Written by a newer reader of the code | Leaves it as it is and says so |
| There, but behind | Leaves it to the background process. Lookups work meanwhile |
| Not there | Leaves it to the background process and says that a first graph can take minutes. [Until it is there, its lookups are refused](#until-the-first-graph-is-there) |
| Not readable as it is | Says why and the fix, and leaves the build to the background process, which keeps the file |

One line of the log names the repos the process builds, and `tmb doctor` shows each graph's state.

- **Example 1.** A new workspace of two repos: init names both, says a first graph can take minutes, and ends in seconds.
- **Example 2.** A workspace of three repos is set up, and one has new commits. Init run again names the two current graphs, says the third is updated in the background, and ends in seconds.
- **Edge case.** The background process cannot be started. Init builds those graphs while it waits.
- **Edge case.** Another process, such as an earlier init's, the dashboard's or a tool server, is already building this project's graphs. The new process waits for it, then builds only what is still missing or behind. Its repos count as being built from init's end on, unless it dies.
- **Edge case.** A graph that is there misses a language's tool. Init does not wait for the install: the background build of a graph that is behind installs it, and for a current graph the tool server does, in the background. With `TMB_NO_UPDATE=1` the tool server installs nothing, so for a current graph the user runs `tmb tools install`.

### Until the first graph is there

**A lookup never builds a repo's first graph: it answers at once that there is none, and agents read the files directly meanwhile.** The planner's session start has one line per such repo, with the same two cases:

| The first build | What a lookup and the session start say |
|---|---|
| Running, or queued in the running process or in one that waits for it | The graph is being built for the first time; look it up again later |
| Not under way | The repo has no code graph and nothing is building it. The planner asks the user whether to build it now; `tmb init`, run again, starts the build in the background |

- **Example.** A session opens in a repo that was never indexed. The planner says so in its first answer and asks. On the user's yes it runs `tmb init` and works on.
- **Edge case.** The first build failed. The second case, the session start and `tmb doctor` give the reason until a build succeeds. It never stops a build the user asks for.
- **Edge case.** A graph that is only behind is still brought forward by the lookup itself.
- **Edge case.** `task_start` and a review brief go on without a graph, also after a failed first build. A graph file that is there but cannot be used [refuses them](../architecture/ENGINE.md#a-code-graph-that-cannot-be-built).

## A repo with no commit

**Work needs a first commit to cut branches from. tmb makes it only in a repo it made itself that holds no file.**

| The folder at init | What tmb does |
|---|---|
| Not a git work tree, holds repos | A workspace. No `git init`. Each repo follows the last two rows |
| Empty, in no repo | `git init` and an empty first commit. Work can start |
| Holds files, in no repo | `git init` and no commit: the files are the user's |
| A repo the user made, with no commit yet | No commit |
| A repo with commits | Nothing more, with or without a remote |

A repo with no commit, one whose `HEAD` names none, takes no work until the user commits:

- feature_start and task_start refuse in it, before anything is recorded. The refusal names the repo, says it has no first commit to cut branches from, and that the user makes one, for example `git commit --allow-empty -m "first commit"` or a commit of the files there: tmb commits nothing itself.
- The session start's line for it says it has no commit yet and that work starts after its first commit, in place of the code graph's.
- Init names it, says it has no commit yet, and that work starts after its first commit, which the user makes. When the empty first commit init makes fails, as with no git identity set, init goes on and says why.
- A build from the dashboard skips it with the reason "no commit yet" and indexes the other repos. After its first commit, `tmb init` run again builds its graph.

An exempt repo, and a folder that is no repo, keep their own refusals and lines.

- **Example.** A repo has files and no commit. Each session start and a refused task start say it needs its first commit. Once it has one, `tmb init` run again builds its code graph.
- **Edge case.** One repo of a workspace has no commit. The other repos work, and that one says why it cannot.

## The planner onboards by itself

**When a planner's session starts and the base branch or the checks is empty, the engine says so, with what it found. The planner applies what it recommends before other work and shows it.** The engine's section states facts only; the steps are the planner's onboarding skill.

- **Example 1.** The base branch and the checks are empty. The planner works both out, names the shared folders from the repo's toolchain, applies them and shows them, then names the project's areas and writes them. It asks nothing.
- **Example 2.** The planner tells the user it changes any value when asked, and that `.tmb/config.toml` holds them all.
- **Example 3.** The base branch, the checks, issue sync and how each host is billed are stored. Later session starts say nothing more about settings.
- **Edge case.** The host's room for the text is too small, as at Codex's first session. One short line stands for the section, naming what is not set and not answered yet; the incomplete code graph and doctor's findings keep a short line too ([ADAPTERS.md](../architecture/ADAPTERS.md), "Session-start and turn text limits").
- **Edge case.** The run is unattended. The planner stores the base branch, the checks and the shared folders, and names each value in its answer. It asks no card, so the account, issue sync, the issue lists and the billing stay unset: every issue counts as the user's, and issue sync reads as all activity, until the user answers. A run's billing is what [the host's own session file](../architecture/ADAPTERS.md#how-a-run-was-billed) says, and unknown where it says nothing. Each role runs on the pair stored for it, [the default init wrote](../architecture/CONFIG.md#the-default-models) unless the user set another. Each later session start names issue sync in one line, with its presets, until the user answers.

## The account is proposed from `gh`'s login

**While [`account`](../architecture/CONFIG.md#account) is unset and tmb has read which login `gh` is signed in as, a card proposes that login.** The user takes it, types another or several with commas, or leaves it unset, which counts every issue as theirs. Only their answer stores it: `gh` may be signed in as an agent's own login.

- **No request of its own.** The login is the one a poll's batched ask or a backfill read, as `settings_get` gives it in `detected.account`. At a first session no poll has run yet, and it is the one the read of [the repo's lists](#the-issue-lists-are-one-question) names, which the same `settings_questions` makes. While neither names one, no card is asked and nothing is said of it: `gh` is signed out, or it is a first session whose repos all have their lists, so none is read. A later `settings_questions` asks once it is known, as after the first poll.
- **Unset is not stored**, so a later `settings_questions` proposes it again. A stored account is never asked about.
- **In a workspace** the card stores the workspace's account. A repo's own [stands](../architecture/CONFIG.md#which-value-wins), and only the logins of the repos without one are proposed; with several, none is recommended.
- **With participating** picked in the same answers, the account is stored first.
- **Refused.** An answer with a word that is no GitHub login is refused, saying what a login is and not repeating what was given. Nothing is stored.
- **Edge case.** An unattended run gets no card, and an answer to it there is refused, so the account stays unset.

## Issue sync is the user's choice

**How much of the remote comes into the record is the user's choice of a [preset](../architecture/CONFIG.md#the-presets), asked on a card. Unset, all activity is in force.**

| Answer | What comes in |
|---|---|
| All activity, the default and recommended | Every issue and pull request, by anyone |
| Participating | What involves the user's account: what it opened, commented on, reviewed, is assigned or is mentioned in, and the reviews asked of it. A review asked of a team it is in, and a mention of that team, count too |
| Ignore | The least: the pull requests the user's account or tmb opened, with their failed checks, reviews and comments, and the issues tmb is asked to work on, with their open parents and blockers |
| Custom, offered only while it is in force | What the file says, as it is: picking it changes no value but a `sync.enabled = false`, which it drops |

- **Closed issues.** The card does not ask about them. They stay out until the user asks the planner for them, or sets `sync.issues.state = "all"`: a big repo with thousands of closed issues takes longer to bring in and makes a bigger record. The card's clause on all activity says which issues come in now.
- **How it is stored.** The answer is written as `settings_set` writes a preset: the keys it covers go, and the separate ones stay ([CONFIG.md](../architecture/CONFIG.md#choosing-a-preset-then-changing-one-setting)). Any answer also turns sync on, by dropping a [`sync.enabled = false`](../architecture/CONFIG.md#sync); while that stands, the card marks none of them as stored.
- **To bring in nothing.** No answer on the card does. `settings_questions` tells the planner that ignore still brings in the least, and that `sync.enabled = false`, set by `settings_set` on the user's word, brings in nothing.
- **Participating needs the account.** With no [`account`](../architecture/CONFIG.md#account) set, the answer is refused, naming what to set, and nothing is stored. So `settings_questions` tells the planner to pass [the account card](#the-account-is-proposed-from-ghs-login)'s answer with it, or with no card to settle the login first: it offers the one `gh` is signed in as, which `settings_get` gives under `detected`, sets `account` on the user's word, then stores the answer.
- **What counts as answered.** A preset, `sync.enabled` either way, or the `issues` table, which the card before the presets wrote. A project that answered that card is not asked again.
- **Example 1.** The user picks participating, and `ann` as the login. The planner passes both cards' answers in one call, and `settings_answer` says to call `settings_questions` again, for [whose mentions count](#whose-mentions-count-is-a-second-question).
- **Example 2.** The user writes `sync.preset = "ignore"` in `.tmb/config.toml`. No session start names issue sync after that.
- **Edge case 1.** An unattended run leaves it unset, and all activity is in force. Each session start names it in one line, with the presets, until the user answers.
- **Edge case 2.** The user changes all activity to participating. Nothing already in the record is removed.

How the syncer reads the setting is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#how-much-of-the-remote-comes-in).

## Whose mentions count is a second question

**While participating is in force, a second card asks whose mention of the account, or of a team it is in, brings an item in: anyone's, or only members', which are the account itself, owners, members and collaborators.** It is stored as [`sync.mentions_from`](../architecture/CONFIG.md#the-presets). Under any other preset it is not asked.

| The account | Recommended |
|---|---|
| Belongs to the project, as its owner, a member or a collaborator | Members |
| Does not belong to it | Anyone |
| Its role is not known | Anyone, the default, saying that the role is not known |

- **Where the role comes from.** The role the record holds of the account, from the items the sync read. At a first setup there may be none yet: then what the read of [the issue lists](#the-issue-lists-are-one-question) says of the `gh` sign-in, only when that is one of the `account` logins.
- **In a workspace** the recommendation is members only when the account in force for each repo belongs to every repo where its role is known.
- **The reason.** A card gives none, so `settings_questions` gives it to the planner in one line beside the cards.
- **Edge case.** The user leaves the card unanswered. Anyone's mention counts, and a later `settings_questions` asks again.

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
- **What following is.** A followed list is written as `"remote"`, not as the list: the list in force is the one [last read from the repo's remote](../architecture/TRAJECTORY.md#the-read-of-a-remotes-lists). A list written in the file is the user's, and tmb never changes it.
- **A slow remote.** The reads share one short time limit, so the tool never hangs on them.
- **Unset.** Once lists were read and none is picked, each session start says so in one line. It reads the record only.
- **Edge case.** An unattended run reads nothing for a card and stores no lists.

## Local models at setup

**On a host whose adapter can run a role on a local server, an attended `settings_questions` searches this machine for running model servers and offers their usable chat models for the worker and the reviewer.** tmb neither starts nor installs a server or a model.

- **What is searched.** In parallel under one ~1-second time limit, tmb asks Ollama (`http://127.0.0.1:11434`), LM Studio (`http://127.0.0.1:1234`), llama.cpp (`http://127.0.0.1:8080`) and any loopback server (`localhost`, `127.0.0.1`, `[::1]`) already named in [`role_models`](../architecture/CONFIG.md#role_models) for `GET /v1/models` and, per listed model, `POST /api/show`. No other address is ever asked, no credential or custom header is sent, redirects are not followed, and proxy environment variables do not carry the call off the machine. Closed, slow or non-conforming servers are skipped with no message.
- **One server, one offer.** `localhost` and `127.0.0.1` at one port are one server: it is asked once and offered by the address `role_models` names, when it names one. `[::1]` is asked apart, as another program can hold it at the same port, and counts as the same server when both list the same models.
- **Which models are offered.** A model whose server reports capabilities without `completion` (an embedding model) is left out silently. One whose server reports capabilities without `tools` is left out and named on the question with that reason: the first 5, then how many more. One whose server reports nothing about tools is offered, with its detail saying tools were not reported. Local options are never the recommended option, and each label names its server. At most the first 8 local models are shown as options in server order, and any beyond that can be typed: the question names the first 5 and counts the rest. A question split over several parts names what was found in the first part alone.
- **What each host offers.** Whether a host takes a local server comes from its adapter ([ADAPTERS.md](../architecture/ADAPTERS.md#a-role-on-a-local-model)):

| Host | What `settings_questions` offers for the worker and the reviewer |
|---|---|
| Claude Code, Codex | Hosted pairs, "Same as this session", then any usable local models found |
| Antigravity | Hosted pairs and "Same as this session"; no local models and no search (its adapter takes no local server) |

The recommended pair, [the host's default](../architecture/CONFIG.md#the-default-models), comes first, and the stored one is marked and comes next when it is another. A stored pair that is not among the offers, such as an older model, is offered too, as the model set now. One the host runs as one of its offers counts as that offer: on Antigravity, `gemini-4-neon-medium` with `medium` effort is `gemini-4-neon-medium`, whose name already holds the effort. On a host whose adapter recommends no pair, the question comes only when usable local models are found, with "Use <host>'s default" recommended, and marked as stored while the role has no pair.

- **What each option stores.** The answer goes in [`role_models`](../architecture/CONFIG.md#role_models) under that host:

| Option picked | What is stored for the role |
|---|---|
| A hosted pair | Its model and effort |
| "Same as this session" | The word `session` |
| A local model | Its model and its server |
| "Use <host>'s default" | No pair: a stored one is removed, and with none stored nothing changes |
| A typed `<model>`, `<model>:<effort>`, `<model> at <server>` or `<model>, <effort> effort at <server>` | What was typed |

- **Reading the answer back.** A local option's label is its value, `<model> at <server>`, and a card shows it whole. `settings_answer` reads it with no memory of the search, so it stores the same pair after the server stopped or tmb's tool server restarted. An answer names the option whose value or label it matches exactly, and with none it matches in any case. A local model's option takes only the exact text, as another case may be another model of that server.
- **A local model's effort is written in words.** In a text that names a server, all before the effort is the model's name, tags included: `phi3:medium at <server>` is the model `phi3:medium`, and `phi3:medium, high effort at <server>` is that model at high effort. The question's hint for a typed answer gives this form on a host that takes a local server. A colon starts an effort only with no server, as in `opus:high`. When a start refuses a model that its server does not list and whose name ends in an effort word, the refusal says how to write the effort.
- **A typed name with no server.** It is a hosted model's. Codex refuses one it does not know. Claude Code lists no models, so tmb stores a name it did not offer and says in the answer how to name a local model's server.
- **Running.** The role's next start on a local model runs on its server through `tmb role start`.
- **Edge case.** An unattended run searches no local server and asks no question.

## How each host is billed is asked once

**For each host set up in the project with no answer, one card asks "How is <host> billed?": Subscription, API key or Not sure.** tmb recommends none, as it cannot tell before a run. Each run and session on that host starts with the answer from then on, and keeps it where [the host's own session file](../architecture/ADAPTERS.md#how-a-run-was-billed) does not say how it was billed.

- **No key is asked for.** The card asks how the host is billed, not for a key, and tmb stores none ([CONFIG.md](../architecture/CONFIG.md#host_billing)).
- **Not sure is an answer.** It is stored as `unknown` and is not asked again. The user changes any answer by asking the planner.
- **Example 1.** A project set up before this question has two hosts. The next session start says how they are billed is not answered yet, the planner shows both cards, and later session starts say nothing of it.
- **Example 2.** The user adds a third host with init. Only that one is asked about.
- **Edge case.** An unattended run asks nothing and stores nothing, and its runs say unknown unless the host's session file says. Each session start names the hosts in one line until the user answers.

## The repo's checks

**The checks are the commands that must pass before a task closes. tmb hardcodes no toolset: it finds a repo's checks at onboarding and stores them as a setting.**

```mermaid
flowchart TD
    A[Onboarding needs a repo's checks] --> B["Detect: read the manifests and lockfiles; run nothing"]
    B --> C{Who sets them?}
    C -- "the planner, at the first session" --> D[Planner reads what it needs, applies the checks it recommends, shows them]
    C -- "the user, in the config file" --> E["The user keeps, replaces or clears them in .tmb/config.toml"]
    C -- "init, in a multi-repo workspace" --> F[Each repo gets the checks found in it]
    D --> S[Stored as a setting, per repo in a multi-repo workspace]
    E --> S
    F --> S
    S --> T["A task closes: the stored checks run, then the task's own"]
    S -. the user or the planner changes them at any time .-> S
```

| Rule | Example |
|---|---|
| **Detect runs nothing.** It reads the files a stack leaves behind, in the repo's top folder only, and suggests commands. | A package manifest has lint, typecheck and test scripts. Detect suggests them, run with the tool the lockfile names. A Python, Rust or Go project gets its usual test command. The list is in the [reference](../reference/README.md#onboarding-by-itself). |
| **A suggestion, never the rule.** | The planner works out what it recommends from the suggestion and the project. The user confirms or replaces it. |
| **The repo is the source of truth.** tmb suggests only commands the repo already defines. | Teammates, CI and editors enforce the same rules without tmb. |
| **A new detection never overwrites a stored list.** The checks change only when the user or the planner changes them. | A repo's stack changed. It keeps its stored checks until someone changes them. |
| **One list per repo.** | A project of one repo has one list. In a multi-repo workspace each repo has its own, and the project-wide list is not read ([3_GIT.md](3_GIT.md#multi-repo-workspaces)). |
| **Rules against special-cased code are recommended, not run by tmb.** The planner reads the repo's lint config. Where it lacks rules for magic numbers and repeated literals, the planner recommends turning them on in that linter, and the user decides. tmb adds no lint tool of its own ([3_TASKS.md](3_TASKS.md#guarding-against-special-cased-code)). | An ESLint repo without `no-magic-numbers` gets a recommendation to turn that rule on. The user says yes, and a task adds it to the repo's ESLint config, so the existing lint check now runs it. A repo with no linter gets no recommendation. |
| **A task adds its own.** A task's spec can name more checks. | At close the stored checks run first, then the task's, each with a time limit, in the task's worktree. What a close refuses is in [3_TASKS.md](3_TASKS.md). |

## How a card is written

**The planner asks through the host's question UI, and only when the user must choose. A person who has never used tmb must be able to answer from the card alone.**

- **Example 1.** The account, issue sync, whose mentions count, the issue lists and each role's model get a card, with the recommended option first. How each host is billed gets a card with no recommended option, as tmb cannot tell before a run. The base branch, the checks and the areas get none.
- **Edge case 1.** A card that asks for consent, how a host is billed, or which of several known logins is the user's recommends nothing.

**tmb writes the card, not the planner.** Onboarding's questions are one set: `settings_questions` gives them, with tmb's recommendation for each but [how a host is billed](#how-each-host-is-billed-is-asked-once) and [the account](#the-account-is-proposed-from-ghs-login) when several logins are known, and `settings_answer` stores the answers, all or none ([the reference](../reference/README.md#onboarding-by-itself)). The questions also list the values tmb recommends for the settings that get no card; the planner applies and shows them ([The planner onboards by itself](#the-planner-onboards-by-itself)).

Every card follows these rules (trustmybot/tmb#441, shortened by the user's decision of 2026-12-18), each held by a unit test:

- **One-line question.** The card asks in one line, such as "Model and effort for the worker?", with no lead-in and no list of repos.
- **One short clause per option.** Each option's description is one short clause; the recommended option is marked in its label, with no "Recommended because…".
- **One card per decision.** The worker's model and the reviewer's model are two cards.
- **Plain words.** Setting names and file formats stay off the card.

`settings_answer` takes each answer under its question's text or its stable id, such as `issue_sync` or `role_model:worker`, so an answer still matches when a card's text changes.

**Claude Code and Antigravity have a question UI that tmb lays the cards out for ([ADAPTERS.md](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way)). On Codex tmb's tool server shows them in a form, and `settings_questions` answers with what the user picked. On a host with neither, the same questions come as one text the engine words, with each option numbered.** So does a form that is declined, cancelled or cannot be shown, and a call of `settings_questions` with `as_text`, for a session whose question tool is missing, refused or cancelled. The planner shows the text as it is, and the user answers with a number, a label or typed text.

- **Example.** The text reads "1. All activity", and the user answers 1. `settings_answer` stores what the card's first option stores.
- **Edge case.** The session restarted between the text and the answer. A number is then refused, as tmb no longer knows which option it stood for, and so is a number given to a card. The planner takes the option's label or asks again with `as_text` ([the rule](../architecture/COMMAND_PLAN.md#6-answers-come-back-together-applied-all-or-none)).

## Settings live in the config file

**Onboarding writes its settings to tmb's config file, `.tmb/config.toml`, in tmb's own folder. In the working tree it touches only the ignore lines, the shared-folder list in `.claude/settings.local.json` and the dependencies the planner installs.** The file is in [CONFIG.md](../architecture/CONFIG.md).

- **Example 1.** The checks are a setting, not a file in the repo, so there is no file for the user to commit.
- **Example 2.** The user edits the file by hand. tmb checks it each time it reads it, as it checks a write. A value it refuses is named with the file and the line, and nothing reads past it ([CONFIG.md](../architecture/CONFIG.md#project-settings-live-in-a-config-file)).

## Re-runs keep what stands

**Init and the planner's onboarding can both run again. A re-run fills only empty settings and never overwrites a stored one.**

- **Example 1.** The planner's re-run asks only for what is empty and overwrites no stored value.
- **Example 2.** Init run again keeps every stored setting and, in a multi-repo workspace, each repo's policy. It adds repos that appeared and drops those that are gone, one line each; a repo folder renamed or moved is known by its first commit and keeps its record ([One repo or a workspace of several](../reference/README.md#one-repo-or-a-workspace-of-several)).
- **Example 3.** The same answers change no file and record nothing.
- **Edge case.** Init run again keeps a host's stored role unless `--role` names another.
