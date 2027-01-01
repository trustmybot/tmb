# Contributing

How work on this repo is done. Read this page first, then the page for the job at hand.

```mermaid
flowchart LR
    I["Issue, through a form"] --> D["Docs first"]
    D --> B["Branch from dev"]
    B --> P["Pull request: fast CI"]
    P -->|"squash merge"| DEV["dev"]
    DEV --> R["Dev build, then rc and stable by tag"]
```

| Page | Holds |
|---|---|
| [RELEASE.md](RELEASE.md) | The dev, rc and stable channels, and how a release is cut |
| [LABELS.md](LABELS.md) | The issue labels and the rule for them |
| [ENUMS.md](ENUMS.md) | Every set of allowed values in the record, the code graph and the code |
| [PRICE_LIST.md](PRICE_LIST.md) | The vendors' token prices: the published file's format, and the daily job that writes it |
| [`TRAJECTORY.md`](../architecture/TRAJECTORY.md#details-schema), [`CODE_GRAPH.md`](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#schema) | The tables of the record and the code graph |
| [`CONFIG.md`](../architecture/CONFIG.md) | The settings keys |

## Issues

**An issue is opened through a form, and the forms are the one place the rules for a report live.** The forms are in `.github/ISSUE_TEMPLATE`: bug report, feature request, improvement and research.

- **Example 1.** A reporter fills in the bug form. The form sets the issue type, and a workflow sets a first `area/` label and priority from its Area and Impact answers ([LABELS.md](LABELS.md#checks)). It asks for what `tmb --version` prints, which names the channel too.
- **Example 2.** A maintainer completes the issue by the rule in [LABELS.md](LABELS.md): the Priority field, the `area/` label and the milestone. The area and priority from the form's answers are the reporter's guess, which the maintainer corrects.
- **Example 3.** `tmb feedback` fills in the bug form as it stands on the default branch, so a change to the form changes what tmb reports. A workflow, `.github/workflows/feedback-labels.yml`, adds the form's labels, if it names any, to a report that `tmb feedback` filed through GitHub's CLI.
- **Edge case.** A form is edited. `tmb feedback` fills fields by their `id`, so a field may be added or removed, but one that stays keeps its `id`.
- **Not an issue.** A security problem: see `SECURITY.md` at the root.

## Docs first

**The docs are the ground truth, and code follows them.**

- **Example 1.** A change in behaviour starts with a change to the design page.
- **Example 2.** The docs site is built from `docs/` on every merge to `dev`, by `.github/workflows/docs.yml`. Nothing is edited on the site: `docs/` is the one source.
- **Edge case.** The docs and the code disagree. The disagreement goes to the user before either side is changed ([docs/README.md](../README.md#when-two-things-disagree)).

## The wiki mirror

**The repo's GitHub wiki is a read-only copy of `docs/`, rebuilt on every push to `dev` that changes `docs/`. `docs/` stays the only place to edit** (trustmybot/tmb#304).

- **Example 1.** A docs pull request merges to `dev`. `.github/workflows/wiki.yml` runs `bun scripts/wiki.ts`, which writes one page per file, and pushes the pages to the wiki with no manual step. A page is named by its path under `docs/`, `/` turned to `-`: `docs/architecture/ENGINE.md` is `architecture-ENGINE`, `docs/README.md` is `Home`, and a folder's `README.md` takes the folder's name, so this page is `contributing`.
- **Example 2.** Each wiki page opens with a line saying it is generated, with a link to its file in `docs/`. A link between docs pages points to the wiki page; a link out of `docs/` points to the file on GitHub. The sidebar lists the pages by folder.
- **Edge case 1.** Someone edits a wiki page. The next run replaces it with the page built from `docs/`, so the edit is lost: make it in `docs/` instead.
- **Edge case 2.** The wiki is off. The run fails at its clone step until the user turns the wiki on in the repo's settings and creates its first page; the next push to `dev` that changes `docs/`, or a run started by hand from the Actions tab, then fills it.

## Branches

**Every change reaches `dev` through a pull request.**

- **Example 1.** `dev` is the base branch and the default. A pull request targets it.
- **Example 2.** `main` holds releases only.
- **Edge case.** A release is a tag, not a branch. Release tags start with `v` ([RELEASE.md](RELEASE.md)).

## Code structure

**The folder tree explains the system: one folder per job, one entry point into each, and imports that point one way.**

- **Example 1.** A folder is named for what it does, such as `src/cli/commands/`, and holds an `index.ts`, its entry point. Code outside the folder imports only that entry point, the way Python imports a package's `__init__.py`.
- **Example 2.** Imports point one way, with no cycles. `.dependency-cruiser.json` holds the rules, and CI fails a pull request that breaks one.
- **Example 3.** A file over 300 lines is split by job, each part in its own file in the same folder. Review holds this; no check does yet.
- **Edge case.** A class only where state and behaviour belong together, or where one contract has several implementations. Everything else is a function.

## Commits and pull requests

**Commit subjects follow Conventional Commits with a type emoji in front, and pull requests are squash-merged.**

| Emoji | Type |
|---|---|
| 🐛 | bug |
| ✨ | feature |
| ⚡ | improvement |
| 📝 | docs |
| 🔧 | chore |
| ✅ | test |
| 🔬 | research |

- **Example.** A pull request with five commits lands on `dev` as one commit.
- **Language.** Everything in the repo, its issues and its pull requests is written in English.

## CI

**The tests of the modules a change touches run on the developer's machine when its review opens, and once in the merge queue, which also runs all the integration tests of the command line. A pull request runs only the fast Linux checks, so CI never slows a parallel session down. After a merge, the affected integration, workflow and unit tests run on `dev`, and nothing waits for them. Everything else runs at a version tag.**

| When | What runs |
|---|---|
| A review opens, on the developer's machine | The lint tests and the unit tests of [the modules it changes](../../tests/README.md#what-a-change-runs); a deep review also runs the unit tests of the engine's other parts that the change reaches, the workflow tests and [part of the integration tests](../../tests/README.md#the-deep-form) ([Reviews](#reviews)). |
| A pull request | `test`: typecheck, the component boundary lint, the link lint and the lint tests. It is the one required check. |
| Its group in the merge queue | `test` with the unit tests of the modules it changes on the combined result on Linux. It includes the command line integration tests when the combined diff reaches the CLI or its dependencies. A command line test that fails is tried once more. The queue refuses a group that fails, so nothing reaches `dev` before these tests pass. Affected unit tests across modules run after the merge, including ones that may have run in the queue. |
| A push to `dev` | `test`, as on a pull request. |
| A push to `dev` that changes more than docs, prompts, Markdown or images | `after merge`: the workflow tests, [part of the integration tests](../../tests/README.md#the-deep-form) and [the affected unit tests across modules](../../tests/README.md#the-form-after-a-merge), picked by what the push changes, on Linux. It blocks nothing. A failed run's summary names the merged commits and the failed tests. |
| After each merge to `dev` | The dev channel's build. It does not block a pull request ([RELEASE.md](RELEASE.md)). |
| A push to `dev`, every 6 hours, and a pull request that touches how tmb uses code-graph | The tests that use code-graph, on its newest release ([RELEASE.md](RELEASE.md#9-a-new-code-graph-reaches-users-without-a-tmb-release)). |
| Once a day | The price list's job. It does not touch `dev` or a pull request ([PRICE_LIST.md](PRICE_LIST.md)). |
| An rc tag | The whole `bun test` on macOS and Linux ([RELEASE.md](RELEASE.md)). |
| A stable tag | Passing RC evidence for the same version and commit is required ([RELEASE.md](RELEASE.md)). |
| An rc or stable tag | The jobs on containers and other systems ([RELEASE.md](RELEASE.md)). |

- **Example 1.** A docs pull request runs `test` on Linux, and merges once it is green.
- **Example 2.** A change breaks macOS or Windows. The break shows up at the rc tag, not on the pull request. That is the trade-off taken for speed. `install-smoke` can also be run by hand from the Actions tab: it installs a published build on macOS, Linux and Windows.
- **Edge case.** A pull request changes the install smoke test itself. `install-smoke` does not run on it; run it by hand from the Actions tab.
- **On your machine.** The same limits hold: run `bun run test:changed <base ref>` for the standard selection. To reproduce the queue, check out the combined result and run `bun run test:changed <queue base SHA> --cli`. A check that passed on a commit is not run again on it. Without tmb no review runs the tests for you: run that command by hand, or read their result in the merge queue.
- **Before an rc.** An rc is tagged only after the whole chain passes on a maintainer's own machine. [RELEASE.md](RELEASE.md) holds the rule and the steps.

## Reviews

**Every feature branch is reviewed as a whole before its pull request opens, and the size of the review follows the risk of the change.**

| Review | For | Who picks it |
|---|---|---|
| [Doc review alone](../flows/3_WORKFLOW.md#feature-branch-review) | A branch that changes only docs, prompts, skills or images | Nobody: tmb reads it from the diff |
| Standard | A bug fix, an established pattern | The planner, without asking |
| Deep | A long-lived feature branch, a risky change, or any change to the code of tmb's workflow or core design, however small. It adds a doc review and a system review. | The planner, without asking |
| [Panel](../flows/3_WORKFLOW.md#panel-review) | A release candidate only, which a panel cannot judge yet (planned, trustmybot/tmb#902): one reviewer from each model family, each answering the others, then the planner's ruling | Only with the maintainer's approval |

What each review reads, and the risks that call for a deep one, are in [the review strategy](../../prompts/skills/tmb-software-planning/references/review-strategy.md).

- **Example.** A fix to one dashboard page gets a standard review. A change to the close's gate gets a deep one, since it changes the workflow. A reworded rule in a planner's skill, alone on its branch, gets the doc review.
- **Edge case.** A reviewer reads the test results recorded for the commit and does not run those tests again.

**When a review opens, tmb runs the tests on the developer's machine.** The commands are the maintainer's own [`pr_tests`](../architecture/CONFIG.md#pr_tests) setting, which is not in this repo:

| Review | Command |
|---|---|
| Standard and deep | `bun run test:changed <base> <tip> --report <path>`: the lint tests and the unit tests of the modules the branch changes, each folder of `src/engine` counting as one. A changed shared test helper adds [no other module's tests](../../tests/README.md#what-a-change-runs), unless the preload in `bunfig.toml` uses it: then all of `tests/unit` runs |
| Deep, after that one | `bun run test:changed <base> <tip> --deep --report <path>`: the workflow tests, the selected integration tests of the command line and those of the modules the branch changes ([what the deep form runs](../../tests/README.md#the-deep-form)), the unit tests of the engine's other parts that the change reaches, and nothing the first command ran |

At a later tip of the branch, each command runs only the tests that what changed since the last clean run reaches ([Each suite, compared](../flows/3_WORKFLOW.md#feature-branch-review)). The first command then runs only the lint tests and [the unit tests the fix touches directly](../../tests/README.md#a-later-review-round), or, for a changed file that no test touches directly, the tests of the nearest files that import it, and the first round's pick when there are none. The merge queue runs all those of the changed modules and engine parts, and the run after the merge selects affected unit tests across modules.

For a doc review alone, the merge queue checks the combined diff under the same unit and CLI selection rules.

## Testing a branch on your machine

**A branch is tried in a real session before it is pushed, with a program of its own, `tmb-local`.** `tmb-local` is a program, not a channel: it is built on this machine and never published, so no installer or release makes it ([RELEASE.md](RELEASE.md)).

```mermaid
flowchart LR
    B["A local branch"] --> L["Build and install tmb-local"]
    L --> I["tmb-local init in a test project"]
    I --> S["A real session runs the branch's build"]
    S --> O["Another program's init moves the project back"]
```

Two commands, run in your checkout of the branch:

| Command | What it does |
|---|---|
| `bun run build:local` | Compiles `dist/tmb-local` (`tmb-local.exe` on Windows) for this machine. |
| `bun run install:local` | Builds it, then copies it to `~/.local/bin`, where the installers put programs. `--bin-dir <folder>` installs it elsewhere. `--ref <branch\|commit>` builds that commit in a temporary worktree instead of your working tree, so its prompts and MCP server come from one commit; run `tmb-local init` in the project afterwards to refresh its skills and agents. It downloads and publishes nothing. |

- **Example 1.** Its version names the commit: `X.Y.Z-local.<sha>`, with `.dirty` when the tree has uncommitted changes.
- **Example 2.** `tmb-local init` ties a project to it. Another program's `init` moves the project back, as for any [channel switch](../flows/1_INSTALL.md#switch-channels). Either one also changes the program Codex runs in every project on its shared entry, not only the test project ([ENGINE.md](../architecture/ENGINE.md#one-program-one-build-one-engine)).
- **Example 3.** It never updates itself, like a pinned version, and keeps its own state folder beside the other programs ([install](../flows/1_INSTALL.md#install-one-program-three-channels)).
- **Example 4.** `tmb doctor` names a project tied to it as tied to `tmb-local`, and lists a `tmb-local` on the PATH beside the other programs.
- **Edge case 1.** There is one `tmb-local` per machine: a new build replaces it. A session that is running keeps the build it started with, since the new file is written beside the old one and renamed over it.

### Recover Codex usage

From the repository checkout, preview explicitly selected local rollout files:

```sh
bun scripts/reconcile-codex-usage.ts --project /path/to/workspace /path/to/rollout.jsonl
```

Review the target IDs and rejection reasons, then repeat with `--apply` before the file paths to write the matched measurements. Apply rechecks matches in one transaction. The project must already have a current record schema. No directories are searched, except that for a later page of a thread, which Codex starts when a sent message is edited, the earlier pages of the same thread are looked up in the sessions folder that holds it. The measurement covers every page up to the file given, and a file whose first page is missing is rejected. Use only rollouts you are authorized to read.

Main rollouts can checkpoint active Codex sessions. Subagent rollouts must name a recorded parent session and an unambiguous ended worker or reviewer run; a thread binding, when present, must agree. Recovery records the Codex role and parent session as the actor and the rollout thread as the subagent identity, without claiming a start binding. Existing run measurements are retained. Missing metadata, ambiguous runs and duplicate inputs are rejected. Tests use synthetic rollouts only.
