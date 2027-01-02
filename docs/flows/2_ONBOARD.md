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
    I -- yes --> Q["Planner sets the defaults of the account, issue sync, whose mentions count and the issue lists, and names them"]
    I -- "no, unattended run" --> J
    Q --> A2{A value missing or doubtful?}
    A2 -- "yes, such as several logins" --> C2[Planner picks the questions and shows them on cards]
    A2 -- no --> J
    C2 --> J[Planner names the project's areas]
    J --> K[Session starts say nothing more about settings]
```

**Onboarding is the planner's: its onboarding skill and tmb's settings tools, in one session.** tmb has no onboarding command. Outside a session the user sets a value by editing `.tmb/config.toml`, which tmb checks each time it reads it ([Settings live in the config file](#settings-live-in-the-config-file)).

[What setup may ask](#what-setup-may-ask) says what is a default, what may be a question and how the planner picks.

## Steps

Each step, who takes it and what it leaves in the record.

| Step | What happens | Who | Leaves |
|---|---|---|---|
| The project | No question. The record is the nearest one in the folder or above it. `tmb doctor` shows other records above or below. Init refuses a second project in a repo whose push hook already names another. | init | nothing |
| The remote | No question. tmb reads each repo's remote when it needs it. With none, nothing is pushed and no pull request opens ([3_GIT.md](3_GIT.md)). | engine | nothing |
| The base branch | Per repo: origin's default branch, else the current branch, else `main`. | init in a multi-repo workspace, else the planner | each repo's base branch |
| Bug reports | The feedback program ([1_INSTALL.md](1_INSTALL.md#bug-reports)): on by default on every channel, with no question. Each init says so in one line; the notice on what a report holds comes once per program and machine. | init, and the planner where init ran on no terminal | the person's setting, per machine and channel |
| The push gate | No switch. Init installs the hook. Where a repo's pre-push hook is another tool's, init leaves it alone unless it runs with `--add-push-gate`, which adds tmb's one line first in it, or the user says yes to [setup's question](#the-push-hooks-question). A repo marked exempt gets none ([3_GIT.md](3_GIT.md)). | init, or the planner's card | git's pre-push hook per repo |
| The checks | Found in the project and stored as a setting, not as a file in the repo ([The repo's checks](#the-repos-checks)). | the planner | the checks, per repo in a multi-repo workspace |
| The shared folders | No detection. The planner names the folders the repo's install step fills, such as `node_modules`, then installs the dependencies in the main folder ([CONFIG.md](../architecture/CONFIG.md#shared-folders-are-linked-not-installed)). | the planner | the shared folders, per repo in a multi-repo workspace |
| The areas | Once the code graph is built, the planner names the parts of the project, one line each, and writes them. It asks nothing ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#when-the-areas-change)). | the planner | the areas |
| The design docs | Planned (trustmybot/tmb#302). Where the high-level design is, or in a project with none, where to keep it: a folder in the repo, a link outside it, or the record ([the three layers](../architecture/README.md#three-layers-of-knowledge)). | the planner's question | where the design is kept |
| The account | [The login `gh` is signed in as](#the-account-is-ghs-login), while none is set and one is known; with several, a question. Unset, every issue counts as the user's. | the planner, or its card | [`account`](../architecture/CONFIG.md#account) |
| Issue sync | [All activity](#issue-sync-starts-at-all-activity), unless the user asks for participating or ignore. | the planner | `preset` in the [`sync`](../architecture/CONFIG.md#sync) setting |
| Whose mentions count | [Set only under participating](#whose-mentions-count): anyone's or members'. Anyone's while unset. | the planner | `mentions_from` in the [`sync`](../architecture/CONFIG.md#sync) setting |
| The issue lists | [The project's own lists on the remote where it has them](#the-issue-lists-follow-the-project), else tmb's: labels, issue types and issue fields. | the planner | each repo's `labels`, `types` and `fields` |
| The models | A model and an effort for the worker and the reviewer. Init fills missing preferences from [the user’s host settings or the adapter’s recommendation](../architecture/CONFIG.md#the-default-models). | init | each role's model and effort |
| The billing | Nothing: it is no setting. tmb works out [how a run was billed](../architecture/TRAJECTORY.md#how-a-run-was-billed-and-by-whom-its-model-was-served) by itself. | nobody | nothing |

Any of these values the user can also set by editing `.tmb/config.toml`, or by asking the planner.

## Init asks nothing

**Init never waits for input, on a terminal or not. It sets up the installed hosts and preserves existing roles by default.** Use `--host <id>` to configure a single host. Two other flags affect setup. `--add-push-gate` adds tmb's line to a pre-push hook another tool owns, and `--role <planner|reviewer>` names the role this host's main agent takes ([the reference](../reference/README.md#init)).

- **Example 1.** The user runs init in a repo. Init creates the record, wires the host, adds the push hook and has [a background process build the code graph](#when-init-builds-the-code-graph). The build installs the pinned tool of each detected language the machine has no copy of, such as the TypeScript compiler, and asks nothing: a language's own toolchain is never installed. Init names no missing tool that this build installs; one it cannot install, such as with installs off in the machine's `tools.json`, gets a line naming the fix. Its [log](#init-shows-little-and-leaves-the-rest-to-the-planner) says how the empty settings get filled: ask the planner, or edit `.tmb/config.toml`.
- **Example 2.** The folder is not a git work tree and holds repos. It becomes a multi-repo workspace: init records every top-level folder, repo or not, and finds repos up to two folders down. Here init also sets each repo's base branch and [the checks it can store unasked](#the-repos-checks). Later steps never scan or guess ([3_GIT.md](3_GIT.md#multi-repo-workspaces)).
- **Example 3.** The folder is not a git work tree and holds no repo. Init runs `git init`, and the folder is a project of one repo.
- **Example 4.** With Claude Code and Codex installed, init configures both. Choose one for your session and follow its [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session). Running init later adds newly installed hosts.
- **Edge case.** No supported host is installed. Init stops and changes nothing.
- **Edge case.** Installs are turned off in `tools.json`, or an install fails (offline, a bad checksum). The build still succeeds by name-based resolution. Init says that installs are off; a failed install in the background build is named by `tmb doctor` and the next session start.

## Init shows little and leaves the rest to the planner

**The least a successful init gives is that a planner can read its prompt. The screen shows the steps to that and, in one line each, what needs a look; the planner settles everything else.**

The screen, on a terminal or not, holds which hosts tmb is set up for, the numbered [first-session steps](../architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session) of each host set up in the project, one line that names the [retired keys](../architecture/CONFIG.md#retired-keys) it removed, one line when some things are left, one line for each finding of [doctor's quick checks](1_INSTALL.md#debugging) except settings still empty, one line that says that the feedback program is on and how to turn it off, and the log's path. That line comes at each run while the program is on, and with it off init says nothing of it. The first run of a program on a terminal adds one more line, on [what a report holds](1_INSTALL.md#bug-reports). Every detail and each problem is in `.tmb/init.log`, written anew at each run with the time and tmb's version at the top, and with no key in it.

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
- **Edge case.** Lookups that come at once, from one session or several, wait for one build and then read it.
- **Edge case.** `task_start` and a review brief go on without a graph, also after a failed first build. A graph file that is there but cannot be used [refuses them](../architecture/ENGINE.md#a-code-graph-that-cannot-be-built).

## What setup may ask

**Whatever has a good default is set without a question, and the planner tells the user what was set and that they can change it by asking. tmb ranks the questions left; the planner judges, for this project, which of them are worth asking, and often asks none** (trustmybot/tmb#1318).

| Rule | Why |
|---|---|
| **A good default is set, not asked.** It comes from tmb, or from the planner once it has read the project. | A question the user would answer with the recommendation costs time and adds nothing. |
| **At most two groups**, the remote's and the workspace's, shown apart and the remote's first. A project with no remote has no remote group. | A new local project is not asked about something it does not have. |
| **At most four questions in each group.** A fifth is refused. | Four is the most one call of Claude Code's question tool takes ([its docs](https://code.claude.com/docs/en/agent-sdk/user-input)). |
| **The most harmful first.** Within a group, questions are ranked by the harm a wrong value does when nobody is asked. | When the user stops halfway, the answers that matter most are in. |
| **The planner asks only for a reason**: neither tmb nor what it read of the project gives a value, or what it read makes tmb's value doubtful and a wrong one would do harm. It never fills a group for its own sake. | The ranking says what matters most, not what must be asked. |
| **One choice is one question, never split.** A question has at most four options; what does not fit is named in it and typed. | Two questions on one choice can get two answers that contradict each other. Four is the most options one question of Claude Code's tool takes. |
| **An answer is not asked again: only the one that cannot be used is repeated.** The others are stored ([how](#answers-are-stored-one-by-one)). | The user answered the rest already. |
| **A notice is enough where nothing happens without a later yes**, as with the [feedback program](1_INSTALL.md#bug-reports). | Such a question protects nothing, and it takes the place of one that does. |

The ranking:

| Group | Rank | Question | What tmb sets with no question | Harm of a wrong value |
|---|---|---|---|---|
| Remote | 1 | Which branch do pull requests merge into? | The branch git points at | Work goes into the wrong branch, such as the release branch |
| Remote | 2 | Which GitHub login is yours? | The one login `gh` is signed in as; with several, none | Issues go to the wrong person |
| Remote | 3 | How much of the GitHub repo should tmb bring in? | All activity | The record misses work, or holds more than the user wants |
| Remote | 4 | Whose mentions of you should bring an item in? Only under participating | [By the account's role](#whose-mentions-count) | A stranger's mention brings work in, or a real one is missed |
| Remote | 5 | Which issue lists should tmb use? | [The project's own, else tmb's](#the-issue-lists-follow-the-project) | Issues get labels the project does not use |
| Workspace | 1 | Add tmb's one line to another tool's pre-push hook? Only [where there is one](#the-push-hooks-question) | Nothing: the hook stays as it is | Unreviewed work is pushed to the base branch |
| Workspace | 2 | Which commands must pass before work is accepted? | The commands the project's files name | Broken work passes as done |
| Workspace | 3 | Which folders should each copy of the code share? | None: the planner names them from the install step | Each piece of work installs its dependencies again |

The models are never listed. [The models are asked about when the user wants others](#models-on-request).

**`settings_questions` takes two calls.** Called plain, it lays out no card: it gives `recommended`, the values to apply with `settings_set`, and `may_ask`, each question with no stored answer, by group and in rank order, with its id, what tmb sets and what it found. Called with `ask`, the ids the planner picked, it lays those questions out for the host. An id that is neither in `may_ask` nor [a model's](#models-on-request) is refused.

- **Example 1.** A new project has one `gh` login, five local models and three hosts. The plain call lays out no card. The planner sets the branch, the login, all activity, the lists and the checks, and says so.
- **Example 2.** Origin's default is `main`, and the last pull requests merged into `dev`. The planner asks for the base branch alone.
- **Example 3.** A workspace's repos are signed in as two logins. The planner asks which login is the user's, and sets the rest.
- **Edge case 1.** The project's files name no check, and its CI runs `make verify`. The planner sets that and asks nothing.
- **Edge case 2.** Nobody can answer, as in an unattended run. Setup asks nothing, and the planner names each value it left open.
- **Edge case 3.** The setting is stored. It is not listed and gets no recommendation; the user changes it by asking.

### The push hook's question

**Another tool's pre-push hook, such as husky's or lefthook's, changes only on the user's yes. Setup may ask for it in one question, however many repos have such a hook.** `may_ask` lists it with each hook's file and what stays off without the line. `recommended` never holds it, and `settings_set` has no field for it.

| The answer | What `settings_answer` does |
|---|---|
| Yes | Adds [tmb's line](3_GIT.md#the-hook-file) to the hook of each repo the question named, as `tmb init --add-push-gate` does. `push_gate` in its answer says for each repo whether the gate is on now |
| No | Stores and changes nothing. The session start goes on saying that the gate is off |

- **Example.** In a workspace, `api` and `web` use husky. The planner asks once, the user says yes, and the gate is on in both.
- **Edge case 1.** The hook is in another language, such as a Node script. tmb cannot add a line, so there is no question; `tmb doctor` says how to call the gate by hand.
- **Edge case 2.** A hook changed after the question was shown. tmb reads it again before it writes. Where the line no longer fits, `push_gate` says that the gate is off there and why.
- **Edge case 3.** Another repo got such a hook after the question was shown. The yes does not cover it.
- **Edge case 4.** Nobody can answer in the run. The question is not asked, and an answer to it is refused.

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

- **Example 1.** The base branch and the checks are empty. The planner works both out, names the shared folders from the repo's toolchain, applies them and shows them, then sets [the defaults on the remote](#steps), names the project's areas and writes them.
- **Example 2.** The planner tells the user it changes any value when asked, and that `.tmb/config.toml` holds them all.
- **Example 3.** The base branch, the checks, issue sync and the issue lists are stored. Later session starts say nothing more about settings.
- **Edge case.** The host's room for the text is too small, as at Codex's first session. One short line stands for the section, naming what is not set yet; the incomplete code graph and doctor's findings keep a short line too ([ADAPTERS.md](../architecture/ADAPTERS.md), "Session-start and turn text limits").
- **Edge case.** The run is unattended. The planner stores the base branch, the checks and the shared folders, and names each value in its answer. It asks nothing and stores no account, issue sync or issue lists: every issue counts as the user's, and issue sync reads as all activity, until a session the user attends sets them. Each role runs on the pair stored for it, [the default init wrote](../architecture/CONFIG.md#the-default-models) unless the user set another. Each later session start names issue sync in one line, with its presets, until it is set.

## The account is `gh`'s login

**While [`account`](../architecture/CONFIG.md#account) is unset and tmb has read which one login `gh` is signed in as, the planner sets that login and tells the user. With several logins tmb has no value for it, as one may be an agent's own, so the planner asks.**

| Logins `gh` is signed in as | What setup does |
|---|---|
| None known | Nothing, and nothing is said of it. A later `settings_questions` recommends it once it is known, as after the first poll |
| One | Recommends it, with no question |
| Several, in a workspace whose repos are signed in differently | Recommends none and [lists the question](#what-setup-may-ask) with the logins found. The user picks one, types another or several with commas, or leaves it unset, which counts every issue as theirs |

- **No request of its own.** The login is the one a poll's batched ask or a backfill read, as `settings_get` gives it in `detected.account`. At a first session no poll has run yet, and it is the one the read of [the repo's lists](#the-issue-lists-follow-the-project) names, which the same `settings_questions` makes. While neither names one, `gh` is signed out, or it is a first session whose repos all have their lists, so none is read.
- **Unset is not stored**, so a later `settings_questions` lists it again. A stored account is never asked about or replaced.
- **In a workspace** the value is the workspace's account. A repo's own [stands](../architecture/CONFIG.md#which-value-wins), and only the logins of the repos without one count.
- **Refused.** An answer with a word that is no GitHub login is refused, saying what a login is and not repeating what was given. No account is stored, and participating picked beside it is refused too.
- **Edge case 1.** The one login is an agent's own. The planner has named it, so the user says which is theirs, and the planner sets it.
- **Edge case 2.** An unattended run recommends no account, and an answer there is refused, so the account stays unset.

## Issue sync starts at all activity

**How much of the remote comes into the record is a [preset](../architecture/CONFIG.md#the-presets). While nothing sets it, setup sets all activity and tells the user, who asks for another.**

| Preset | What comes in |
|---|---|
| All activity, the default | Every issue and pull request, by anyone |
| Participating | What involves the user's account: what it opened, commented on, reviewed, is assigned or is mentioned in, and the reviews asked of it. A review asked of a team it is in, and a mention of that team, count too |
| Ignore | The least: the pull requests the user's account or tmb opened, with their failed checks, reviews and comments, and the issues tmb is asked to work on, with their open parents and blockers |

- **Closed issues.** They stay out until the user asks the planner for them, or sets `sync.issues.state = "all"`: a big repo with thousands of closed issues takes longer to bring in and makes a bigger record.
- **How it is stored.** `settings_set` writes the preset: the keys it covers go, and the separate ones stay ([CONFIG.md](../architecture/CONFIG.md#choosing-a-preset-then-changing-one-setting)).
- **To bring in nothing.** No preset does. The user asks for it, and the planner sets [`sync.enabled = false`](../architecture/CONFIG.md#sync).
- **Participating needs the account.** With no [`account`](../architecture/CONFIG.md#account) set it is refused, naming what to set, and is not stored. The planner settles [the login](#the-account-is-ghs-login) first.
- **What counts as set.** A preset, `sync.enabled` either way, the `issues` table, or a key a preset covers, such as `sync.pull_requests.enabled = false`. Setup leaves each as it is.
- **Example 1.** The user says they want only what involves them. The planner sets participating, and the next `settings_questions` recommends [whose mentions count](#whose-mentions-count).
- **Example 2.** The user writes `sync.preset = "ignore"` in `.tmb/config.toml`. No session start names issue sync after that.
- **Edge case 1.** An unattended run leaves it unset, and all activity is in force. Each session start names it in one line, with the presets, until it is set.
- **Edge case 2.** The user changes all activity to participating. Nothing already in the record is removed.

How the syncer reads the setting is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#how-much-of-the-remote-comes-in).

## Whose mentions count

**While participating is in force, whose mention of the account, or of a team it is in, brings an item in is a setting of its own: anyone's, or only members', which are the account itself, owners, members and collaborators.** It is stored as [`sync.mentions_from`](../architecture/CONFIG.md#the-presets). While it is unset, `settings_questions` recommends one with no question, and the planner sets it. Under any other preset it is left unset.

| The account | Recommended |
|---|---|
| Belongs to the project, as its owner, a member or a collaborator | Members |
| Does not belong to it | Anyone |
| Its role is not known | Anyone, the default, saying that the role is not known |

- **Where the role comes from.** The role the record holds of the account, from the items the sync read. At a first setup there may be none yet: then what the read of [the issue lists](#the-issue-lists-follow-the-project) says of the `gh` sign-in, only when that is one of the `account` logins.
- **In a workspace** the recommendation is members only when the account in force for each repo belongs to every repo where its role is known.
- **The reason.** `no_question` gives it beside the value, for the planner to tell the user.

## The issue lists follow the project

**A project that already sorts its issues keeps its lists. `settings_questions` reads each repo's labels, issue types, issue fields and whether it has an open milestone from the remote its issues come from, for every repo whose `labels` are set neither for itself nor by default, and recommends lists for each with no question. Nothing on the remote is changed.**

| The repos read | What is recommended |
|---|---|
| Some repo has its own lists: a label or an issue type beyond the stock ones | Each such repo follows its remote's lists. A stock repo beside it gets tmb's default labels |
| Every repo has stock lists only, or none | tmb's default labels |
| A repo holds tmb's own labels | It follows its remote |
| A repo has no GitHub remote, or it cannot be read | Nothing: `unread_lists` names the repo and why, and a later `settings_questions` recommends its lists once they can be read |

- **Where they go.** The labels, and the types and fields not already set, go under `repos.<name>` in a workspace, else to the project's keys. tmb's own are written out, so they are not recommended again.
- **What following is.** A followed list is written as `"remote"`, not as the list: the list in force is the one [last read from the repo's remote](../architecture/TRAJECTORY.md#the-read-of-a-remotes-lists). A list written in the file is the user's, and tmb never changes it.
- **A slow remote.** The reads share one short time limit, so the tool never hangs on them.
- **Unset.** Once lists were read and none is set, each session start says so in one line. It reads the record only.
- **Edge case.** An unattended run reads no lists and stores none.

## Models at setup

Init fills missing preferences from the user’s host settings, with the adapter’s recommendation as a fallback. The user can change the preferred model by [asking the planner](#models-on-request) or editing `.tmb/config.toml`.

### Models on request

**When the user says "change the models", the planner calls `settings_questions` with `ask` set to `role_model:worker` and `role_model:reviewer`.** They are in no group of setup's. Such a call keeps to the limit of one group, whatever else it asks.

| Question | Its options, at most four |
|---|---|
| A role's model, `role_model:<role>` | The stored pair, the recommended one, the others the host offers, "Same as this session" while there is room, and last "A local model" when this machine has one a role can use. A role with a `range` shows only the pairs within it, and neither the session nor a local model. |
| Which local model, `local_model:<role>`, only after "A local model" was picked | The stored one, then those found, in the order of the search. The question names the others as text to type, and the models left out with why |

- **"A local model" stores nothing.** The `next` of `settings_answer` names the second question to ask, one a role. Its answer is stored with [its server](../architecture/ADAPTERS.md#a-role-on-a-local-model).
- **The search.** Only a call that asks one of these questions searches this machine for model servers, and only on a host that takes a local server.
- **Example.** The user wants a local model for the worker, and five are found. The first call asks about both roles, the user picks "A local model" for the worker, and the second call shows four models and names the fifth.
- **Edge case 1.** No usable local model is found. There is no "A local model" option, and the role's question says which models were left out and why.
- **Edge case 2.** The server stopped between the question and the answer. The answer is stored, as it names the model and its server.

### How a model's answer is stored

**A session from an older tmb may still show its cards. `settings_answer` takes an answer under each of their ids**: `account`, `issue_sync`, `mentions_from`, `lists` and `role_model:<role>`, beside `base_branch`, `checks` and `shared_folders`, each with `:<repo>` in a workspace. An answer to its card on how a host is billed is refused as an unknown id. A model's answer stores this for the role, under the session's host:

| Answer | What is stored |
|---|---|
| A hosted pair | Its model and effort |
| "Same as this session" | The word `session` |
| "A local model" | Nothing yet: `next` names the question on which one |
| One local model, `<model> at <server>` | Its model and its server |
| "Use <host>'s default" | No pair: a stored one is removed, and with none stored nothing changes |
| A typed `<model>`, `<model>:<effort>`, `<model> at <server>` or `<model>, <effort> effort at <server>` | What was typed |

- **Reading a local model back.** Its label is its value, `<model> at <server>`, so `settings_answer` reads it with no search, and stores the same pair after the server stopped. An answer names the option whose value or label it matches exactly, and with none it matches in any case. A local model takes only the exact text, as another case may be another model of that server.
- **A local model's effort is written in words.** In a text that names a server, all before the effort is the model's name, tags included: `phi3:medium at <server>` is the model `phi3:medium`, and `phi3:medium, high effort at <server>` is that model at high effort. A colon starts an effort only with no server, as in `opus:high`. When a start refuses a model that its server does not list and whose name ends in an effort word, the refusal says how to write the effort.
- **A typed name with no server.** It names a hosted model. The adapter’s suggestions are examples. You can type another family or a full model ID supported by the host. For a model served locally, include its server address.
- **A role on OpenRouter.** An answer that is no OpenRouter ID, `maker/model`, leaves OpenRouter: the role is stored on the host's own model, with no provider, serving company, quantization, billing or spending limit of the old pair. Another OpenRouter model keeps the provider, billing and limit, and drops the serving company and quantization, which were chosen for the model before.
- **A role with a range.** Picking or typing a pair within it changes the preferred model and effort and keeps the range, billing and spending limit. A pair outside it is refused. Edit `range` in `.tmb/config.toml` to change the two ends.

## The repo's checks

**The checks are the commands that must pass before a task closes. tmb hardcodes no toolset: it finds a repo's checks at onboarding and stores them as a setting.**

```mermaid
flowchart TD
    A[Onboarding needs a repo's checks] --> B["Detect: read the manifests, lockfiles and CI files; run nothing"]
    B --> C{Who sets them?}
    C -- "the planner, at the first session" --> D[Planner reads what it needs, dry-runs the usual commands nobody named, applies the checks it recommends, shows them]
    C -- "the user, in the config file" --> E["The user keeps, replaces or clears them in .tmb/config.toml"]
    C -- "init, in a multi-repo workspace" --> F["Each repo gets the checks it or its CI names, when their tool is there; the log names the rest"]
    D --> S[Stored as a setting, per repo in a multi-repo workspace]
    E --> S
    F --> S
    S --> T["A task closes: the stored checks run, then the task's own"]
    S -. the user or the planner changes them at any time .-> S
```

| Rule | Example |
|---|---|
| **Detect runs nothing.** It reads the project files, in the repo's top folder and up to three folders down, and the CI's files, and suggests commands. Each says where it comes from. | A repo has a `package.json` at the top and `rust/Cargo.toml`. Detect suggests the lint, typecheck and test scripts, the checks its CI runs on pull requests, and `cd rust && cargo test`. The list is in the [reference](../reference/README.md#onboarding-by-itself). |
| **A usual command counts only when it passes on the base branch.** A language's usual test, format and lint commands are suggested as not proven when neither the repo nor its CI names them. The planner tries them in a dry run and keeps those that pass. Init tries and stores none, as a first test run can take minutes and have effects. | `cargo fmt --check` passes on `main` and is stored. `cargo clippy` fails there, so it is left out and the user is told. |
| **A check whose tool is missing is named, not picked.** | `cargo` is not on the machine. The question shows `cargo test` unpicked and says how to install Rust, and init does not store it. |
| **A suggestion, never the rule.** | The planner works out what it recommends from the suggestion and the project. The user confirms or replaces it. |
| **The repo is the source of truth.** tmb suggests the commands the repo and its CI already name, and a language's usual ones only as a start. | Teammates, CI and editors enforce the same rules without tmb. |
| **A new detection never overwrites a stored list.** The checks change only when the user or the planner changes them. | A repo's stack changed. It keeps its stored checks until someone changes them. |
| **One list per repo.** | A project of one repo has one list. In a multi-repo workspace each repo has its own, and the project-wide list is not read ([3_GIT.md](3_GIT.md#multi-repo-workspaces)). |
| **Rules against special-cased code are recommended, not run by tmb.** The planner reads the repo's lint config. Where it lacks rules for magic numbers and repeated literals, the planner recommends turning them on in that linter, and the user decides. tmb adds no lint tool of its own ([3_TASKS.md](3_TASKS.md#guarding-against-special-cased-code)). | An ESLint repo without `no-magic-numbers` gets a recommendation to turn that rule on. The user says yes, and a task adds it to the repo's ESLint config, so the existing lint check now runs it. A repo with no linter gets no recommendation. |
| **A task adds its own.** A task's spec can name more checks. | At close the stored checks run first, then the task's, each with a time limit, in the task's worktree. What a close refuses is in [3_TASKS.md](3_TASKS.md). |

## How a card is written

**The planner asks through the host's question UI, and only for what has no good default. A person who has never used tmb must be able to answer from the card alone.**

- **Example 1.** With several logins known, the account gets a card. The models and the areas get none.
- **Edge case 1.** A card that asks for consent, or which of several known logins is the user's, recommends nothing.

**tmb writes the card, not the planner.** Onboarding's questions are one set: `settings_questions` lays out those the planner picks of what [setup may ask](#what-setup-may-ask), and `settings_answer` stores the answers ([the reference](../reference/README.md#onboarding-by-itself)). Beside the questions it gives the values tmb recommends for the unset settings; the planner applies and shows them ([The planner onboards by itself](#the-planner-onboards-by-itself)).

Every card follows these rules (trustmybot/tmb#441, shortened by the user's decision of 2026-12-18), each held by a unit test:

- **One-line question.** The card asks in one line, such as "Which GitHub login is yours?", with no lead-in and no list of repos.
- **One short clause per option.** Each option's description is one short clause; the recommended option is marked in its label, with no "Recommended because…".
- **One card per decision.** No choice is split over two cards: a question has at most four options.
- **Plain words.** Setting names and file formats stay off the card.

`settings_answer` takes each answer under its question's text or its stable id, such as `account`, so an answer still matches when a card's text changes.

### Answers are stored one by one

**`settings_answer` stores each answer its question takes. It names each one it refuses in `refused`, with why and the answers the question takes, and `next` says how to ask those questions alone again.** This holds on every host, for cards and numbered text.

- **Example.** The user answers issue sync and types a login with a space. Issue sync is stored, and only the login is asked again.
- **An answer that needs a refused one is refused with it**, such as participating with no account.
- **A key pasted into an answer** is refused and never repeated.
- **Picks and a typed text that cannot be told apart** are refused, never guessed ([how they are read](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way)).
- **Edge case 1.** No answer can be stored. The call is an error, and nothing changed.
- **Edge case 2.** Nobody can answer in the run. An account or the push hook's question is then refused with the whole call.

**Claude Code, Antigravity and Codex have a question UI that tmb lays the cards out for ([ADAPTERS.md](../architecture/ADAPTERS.md#questions-reach-the-user-the-hosts-way)). On a host with none, the same questions come as one text the engine words, with each option numbered.** So does a group with a question that the host's tool cannot take, such as one to pick several of on Codex, and a call of `settings_questions` with `as_text`, for a session whose question tool is missing, refused, cancelled or not answered. The planner shows the text as it is, and the user answers with a number, a label or typed text.

- **Example.** The text reads "1. ann", and the user answers 1. `settings_answer` stores what the card's first option stores.
- **Edge case.** The session restarted between the text and the answer. A number is then refused, as tmb no longer knows which option it stood for, and so is a number given to a card. A text that starts as an option's number, as `1. ann`, is refused unless it names an option the question has now. The planner takes the option's label or asks again with `as_text` ([the rule](../architecture/COMMAND_PLAN.md#6-answers-come-back-together-applied-all-or-none)).

## Settings live in the config file

**Onboarding writes its settings to tmb's config file, `.tmb/config.toml`, in tmb's own folder. In the working tree it touches only the ignore lines, the shared-folder list in `.claude/settings.local.json` and the dependencies the planner installs.** The file is in [CONFIG.md](../architecture/CONFIG.md).

- **Example 1.** The checks are a setting, not a file in the repo, so there is no file for the user to commit.
- **Example 2.** The user edits the file by hand. tmb checks it each time it reads it, as it checks a write. A value it refuses is named with the file and the line, and nothing reads past it ([CONFIG.md](../architecture/CONFIG.md#project-settings-live-in-a-config-file)).

## Re-runs keep what stands

**Init and the planner's onboarding can both run again. A re-run fills only empty settings and never overwrites a stored one.**

- **Example 1.** The planner's re-run asks only for what is empty and overwrites no stored value.
- **Example 2.** Init run again keeps every stored setting and, in a multi-repo workspace, each repo's policy. It adds repos that appeared and drops those that are gone, one line each; a repo folder renamed or moved is known by its first commit and keeps its record ([One repo or a workspace of several](../reference/README.md#one-repo-or-a-workspace-of-several)).
- **Example 3.** The same answers change no file and record nothing.
- **Example 4.** An older `config.toml` lacks the lines of settings left unset. Init adds them, changes no value and records nothing ([How the file shows an unset setting](../architecture/CONFIG.md#how-the-file-shows-an-unset-setting)).
- **Edge case.** Init run again keeps a host's stored role unless `--role` names another.
