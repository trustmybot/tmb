# tests

How tmb is tested. This page is the map: each layer's tests are described in the README of its own folder.

## The rule

A feature is done only when its tests pass with no manual step.

## Test layers

Ordered by when they run, cheapest first.

| Layer | Folder | What it runs | Catches |
|---|---|---|---|
| Lint | [tests/lint](lint/README.md) | Static checks on code, docs and prompts. | Type errors, broken links, a test file with no timeout. |
| Unit | [tests/unit](unit/README.md) | One engine rule at a time, called directly. | A wrong rule, a wrong record shape. |
| Integration | [tests/integration](integration/README.md) | The real engine process through a real entry point: the tool server, the command line, a host event passed through the adapter. | A rule that is right but unreachable: a tool the host cannot call, an event the adapter mistranslates. |
| Workflow simulation | [tests/workflow](workflow/README.md) | A whole flow as a scripted sequence of tool calls, with no model. | A workflow step that can be skipped or done out of order. |
| Install | [tests/install](install/README.md) | The published compiled file, downloaded and started on a clean machine of each platform. | A file that does not download, start or update. |
| Agent run | [tests/agent-run](agent-run/README.md) | A real host agent given one prompt in a prepared project. | An agent that does not do what its prompt and tools should lead it to. |
| Agent chain | [tests/agent-chain](agent-chain/README.md) | A real host agent across several sessions on one record. | Work that is lost between sessions. |
| Prompt cases | [tests/prompts](prompts/README.md) | A real host agent given each skill's case messages in a prepared project. | A skill that does not load when it should, loads when it should not, or does not produce its output. |

One more folder runs beside the layers:

| Folder | What it runs |
|---|---|
| [tests/chain](chain/README.md) | The whole chain: one story from install to a shipped demo app, in a container. |

- A lower layer passing says nothing about the layer above it. Each layer catches what the ones below cannot see.
- Tests run from cheap to costly, and a failure stops the run.
- The layers from Lint to Install use no model and cost nothing. An agent run, an agent chain and the prompt cases use the host under a subscription login, so they cost time and usage.
- The prompts of an agent run are written by the user you work for, in the words a real user of tmb would type ([agent-run](agent-run/README.md#prompts)). An agent never edits one to make a test pass.

## Where a test file sits

**Within the Unit and Integration layers, a test file sits under the component it tests, named by what it tests.** The components are the folders of `src/`: `engine`, `cli`, `dashboard`, `adapters` and `syncer`. A test of a script under `scripts/` sits under `scripts`.

- **Example 1.** The unit test of Claude Code's hook is [unit/adapters/claude-code/hook.test.ts](unit/adapters/claude-code/hook.test.ts); the code graph's tests are under [unit/engine/graph/](unit/engine/graph/graph.test.ts).
- **Example 2.** A test's fixture sits beside it: the syncer's recorded answers are in [unit/syncer/fixtures/](unit/syncer/fixtures/README.md).
- **Edge case 1.** The Workflow simulation layer is not split by component: each of its tests walks one flow through every component. Each built flow's scenario test there is named by its flow number, such as [workflow/flow-3.1-task.test.ts](workflow/flow-3.1-task.test.ts) ([flows](workflow/README.md#flows)).
- **Edge case 2.** A test of another test's fixture tests no component, so it sits at its layer's root: [integration/worker-fixture.test.ts](integration/worker-fixture.test.ts).

**A unit test imports the source of its own module only,** type imports aside, as a review and the merge queue run the unit tests of the modules a change touches alone ([below](#what-a-change-runs)). The `unit-tests-of-<module>` rules of [.dependency-cruiser.json](../.dependency-cruiser.json) hold it (`bun run lint:boundaries`). Nor does it build a path into another module's source, to read, import or start it, which [lint/test-boundaries.test.ts](lint/test-boundaries.test.ts) checks; a case that needs two modules is an integration test. Move a test to the module it tests, or take its setup from `tests/lib`. The files that broke a rule when it came are listed in it as exceptions, and [lint/test-boundaries.test.ts](lint/test-boundaries.test.ts) fails on one that no longer needs its exception.

**A helper that more than one test file needs lives once,** and a test imports it rather than keeping a copy: in its folder's `*-fixtures.ts` when one folder uses it, in [tests/lib](lib/) when several modules do. [lint/duplicate-helpers.test.ts](lint/duplicate-helpers.test.ts) fails on a body that two files hold, unless the body is under the lint's minimum size ([lint/README.md](lint/README.md)). What `tests/lib` gives:

| Module | Gives |
|---|---|
| [paths.ts](lib/paths.ts) | The repo's root, `src/`, and tmb run from source |
| [values.ts](lib/values.ts) | Fixed values, such as the author of every test commit |
| [no-code-graph-releases.ts](lib/no-code-graph-releases.ts) | The code-graph release address where nothing answers, apart from `values.ts` as the preload loads it |
| [git.ts](lib/git.ts) | git run in a folder as that author |
| [project.ts](lib/project.ts) | Files written and committed, a new repo with or without its first commit and with git's background maintenance off, and a record broken on purpose |
| [made-once.ts](lib/made-once.ts) | A state many tests start from, made once per test process by the code under test and copied for each test; the feature-branch tests' `preparedProject` ([feature-branch-fixtures.ts](unit/engine/tools/handlers/feature-branch-fixtures.ts)) does so for a project with work on it |
| [record.ts](lib/record.ts) | An open record in a fresh folder with given settings, a store used and closed, and rows read from or mirrored into it |
| [refusal.ts](lib/refusal.ts) | The `HandlerError` a refused call throws |
| [tmb-command.ts](lib/tmb-command.ts) | A tmb command run from source that must pass, the user's step included |
| [wired-project.ts](lib/wired-project.ts) | What an init leaves in a project: the program tied, the push hook and the role's hook |
| [session-meta.ts](lib/session-meta.ts), [sync-answer.ts](lib/sync-answer.ts) | The session id in a tool call's `_meta`, and GitHub's answer as a stand-in gives it to the syncer |
| [feedback.ts](lib/feedback.ts), [workspace.ts](lib/workspace.ts) | The feedback tests' fake environment and `gh`, and a workspace's repos and fake host |
| [config.ts](lib/config.ts) | A project's settings written to `.tmb/config.toml` by tmb's own writer, as the user sets them |
| [env.ts](lib/env.ts) | An environment variable set for one test and put back after it |
| [tmb-processes.ts](lib/tmb-processes.ts) | tmb, its tool server and its hooks run as separate processes on a prepared project |
| [fake-host.ts](lib/fake-host.ts), [fake-gh.ts](lib/fake-gh.ts), [github-stand-in.ts](lib/github-stand-in.ts) | A fake Claude Code on PATH, which keeps the tool servers added through it in the folder `CLAUDE_CONFIG_DIR` names, a fake `gh` that logs its calls, a signed-out one and a refusing one, and a stand-in for GitHub's API |
| [as-human.ts](lib/as-human.ts), [human-terminal.ts](lib/human-terminal.ts) | A step only the user may take, run on a pseudo-terminal |
| [isolate-state.ts](lib/isolate-state.ts) | Each test run's own state folder, Claude Code config folder and Codex folder, removed after the run, and the fake Claude Code and a refusing `gh` first on PATH |
| [tool-server.ts](lib/tool-server.ts) | Tool calls on a built tmb's tool server, with no package installed |
| [driver.ts](lib/driver.ts) | The plain scripts' shared runner ([below](#rules-for-every-test)) |
| [pinned-tools.ts](lib/pinned-tools.ts) | The language tools at their pins |
| [page-window.ts](lib/page-window.ts) | happy-dom's window opened and closed in the shared test process, so that React still draws in the test files after it |

## When each layer runs

| When | Layers |
|---|---|
| Every standard review of a feature branch in this repo, as it opens | On the developer's machine: Lint and the Unit tests of [the modules it changes](#what-a-change-runs), by `test:changed`. A later round runs only [the tests its fix touches directly](#a-later-review-round) |
| Every deep review of a feature branch in this repo, as it opens | On the developer's machine: what a standard review runs, then Workflow simulation, the selected Integration tests of the command line and those of the modules it changes, and the Unit tests of the engine's other parts that the change reaches, by [`test:changed --deep`](#the-deep-form) |
| Every pull request | On Linux: the static checks and Lint |
| Every group in the merge queue | On Linux, on the combined result: the static checks, Lint, the Unit tests of [the modules it changes](#what-a-change-runs), and the Integration tests of the command line when the combined diff reaches the CLI or its dependencies. A failing CLI test is tried once more. A break in another module that the type check does not see shows after the merge, or at the rc, unless a command line test sees it. |
| Every push to `dev` | On Linux: the static checks and Lint |
| Every push to `dev` that changes more than docs, prompts, Markdown or images | On Linux, with nothing waiting for it: Workflow simulation, the selected Integration tests of the command line and those of the modules it changes, and the affected Unit tests across modules, by [`test:changed --deep --after-merge`](#the-form-after-a-merge). A run still going after 50 minutes is stopped, and the job summary names each test file that was stuck |
| Every push to `dev`, every 6 hours, and a pull request that touches how tmb uses code-graph | On Linux: the type check and the Unit, Integration and Workflow simulation tests that use code-graph, on its newest release ([RELEASE.md](../docs/contributing/RELEASE.md#9-a-new-code-graph-reaches-users-without-a-tmb-release)) |
| Every rc tag | Everything `bun test` runs (Lint, Unit, Integration, Workflow simulation) on macOS and Linux. |
| Every stable tag | The release requires passing evidence from an rc of the same version and commit. |
| Every rc or stable tag | The whole chain's steps that use no model, the update scenario on macOS and Windows, the pre-push hook line's test on Windows, and Install after the publish. |
| On request | Agent run, Agent chain, the whole chain with its session steps, [the whole suite in a Linux container](#the-whole-suite-in-a-linux-container) |
| On a release candidate only, by the maintainer | The [hot-update run](agent-run/README.md) (`bun run test:hot-update`): a real Claude Code session with a scripted model, so it needs no login |
| Before `dev` becomes an rc | The prompt cases, and the whole chain, session steps included, run by the user on their own machine with their own login. It must pass there first; the run on GitHub comes after ([contributing](../docs/contributing/README.md)). |
| Before an rc or stable release | All of them. |

## Before entering the merge queue

Run `bun run test:queue` once after the last review pass and before entering the merge queue. On macOS or Linux, it fetches `origin/dev`, merges it into your committed HEAD in a temporary worktree, and installs dependencies with the Bun version in `.bun-version` and the merged lockfile. Commit or stash any changes to tracked files first.

The command first runs `test:changed <base> --cli`. That selection compares the working tree with the merge base of the supplied ref and HEAD. It runs lint and affected unit tests first, then runs the CLI integration suite when [the diff reaches it](#the-deep-form), with four workers and a 60-second timeout. If it passes, the command runs the [after-merge selection](#the-form-after-a-merge) on the same commit. Fix any after-merge failure before merging further changes.

In both selections, a batch with up to 20 failed files tries each failed file once more on its own. An error outside a test counts as a failure of its file. The command reports which files passed on retry and fails if any still fail. A batch with more than 20 failed files fails immediately.

## What a change runs

**A review tests the modules a branch changes on the developer's machine, the merge queue tests them once more, and so can you: `bun run test:changed <base ref>`.** The pull request itself does not run them. A module is a folder under `src/`, tested by `tests/unit/<module>`; `scripts/` and `prompts/` pair with their `tests/unit` folder the same way. Each folder directly under `src/engine` is a module of its own, tested by `tests/unit/engine/<part>` and the test files directly under `tests/unit/engine`, which run with any part. [scripts/test-changed.ts](../scripts/test-changed.ts) takes the files changed since the merge base with that ref, committed or not. `TMB_TEST_PARALLEL=<n>` lowers the number of workers for the standard run on a busy machine. With both commits, `bun run test:changed <base> <tip> --report <path>`, it picks the tests from the tip's files whatever is checked out, runs those that exist there without stopping at a failure, and writes their JUnit XML report, so a checkout of either commit reports the same tests: a command for `pr_tests` ([CONFIG.md](../docs/architecture/CONFIG.md#pr_tests)). A test file that did not load is in that report once, as a failing test named `the test file did not load`, whatever bun's version.

The table describes the unit and lint selection. A file that is not code is any but `.ts` and `.tsx`.

| Changed | Runs |
|---|---|
| Anything, or nothing | All of `tests/lint` |
| A file in a module | Of that module's unit tests, those that import it, directly or not (`bun test --changed`), and every one that imports no file of the module, itself or through helpers under `tests/`, as such a test starts or reads its module by path |
| A file directly under `src/engine`, or in a part of it with no tests folder | The same, with all of `src/engine` and `tests/unit/engine` as the module |
| A shell script of a module (`.sh`, `.ps1`), which no test imports | All of that module's unit tests, with a line that says why |
| A file under `src/dashboard` | All of `tests/unit/dashboard`, whose tests build their import paths as they run |
| A file of a module deleted or moved | All of that module's unit tests, with a line that says why |
| A unit test file | That file |
| `src/syncer` | Also the three tests that try every order of kept and sent changes: `pending-changes-orders`, `pending-posts-orders` and `close-random-orders` in `tests/unit/syncer`. They take minutes, so no other row selects them, not even one that runs all of `tests/unit`: only this one, a change to one of them, or to a file under `tests/` that no other unit test uses. A line names those left out. `bun test` with no file named runs them |
| A file that is not code, in any folder but `tests/lib` | Also the unit tests of any module that name its path from the repo's top in a string, themselves or through other files under `tests/`. A leading `../` counts, and so does a path joined from several strings, with at most one middle segment a variable: `path.join(REPO_ROOT, "prompts", "roles", host, "ROLE.md")`. A comment does not. When a file under `src/` imports the changed file, the names of the values built from it count too: every export of that file, and each exported constant under `src/` built from one of those, through any number of constants. A line counts them |
| A helper or fixture under `tests/unit` | The tests beside it |
| A helper under `tests/lib`, changed, moved or deleted | The unit tests that use it in the modules the change touches: they import it or name its file in a string, themselves or through other files under `tests/`. When the change touches no module, those of its users that are in `tests/unit/lib`, if any. A file there that is not code counts as used with any file beside it. A line counts the users that run and those in other modules left out, which run at a version tag, and after the merge when they import it |
| A file under `tests/lib` that `bunfig.toml`'s preload uses | All of `tests/unit`, with a line that says why |
| `package.json`, `bun.lock`, `bunfig.toml`, a tsconfig, or a file directly under `src` | All of `tests/unit`, with a line that says why |

- **Example.** A change in `src/engine/tools` runs unit tests of `tests/unit/engine/tools` and those directly under `tests/unit/engine`. The other parts' and the CLI's, which import the tools, run in [the deep form](#the-deep-form) and [after the merge](#the-form-after-a-merge).
- **Edge case.** A test of one part that imports only other parts of the engine still counts as one that imports its module: it runs when it imports the changed file, directly or not.
- **Edge case.** A test that imports one file of its module and starts or reads another by path is not selected by a change to that other file.
- **Edge case.** A docs page that no unit test names changes. The review and merge queue run the lint tests. If the page also has no CLI dependency, the queue skips the CLI integration tests.
- **Example.** A skill's text changes. A test that names `SKILLS`, which the engine builds from the skill files, is selected, though it never names the skill's path.
- **Edge case.** A test that sees a prompt's words only in the output of a function is not selected by a change to that prompt's text, since functions that use the values are not followed.
- **Edge case.** A file at the repo's top, such as `README.md`, selects no test by its name, since many unit tests write a file of that name in a project of their own. A unit test that reads the repo's own is not selected by a change to it, unless the table names the file, as it does `package.json`.

### A later review round

**In a later round of a review, the command with both commits and without `--deep` runs only `tests/lint` and the unit tests that the fix touches directly.** tmb then names the branch's last clean commit as `<base>`, and the script can tell, since that commit is not in `origin/dev` while a first round's base is. A line says that the pick is narrow and from which commit. The merge queue runs the wide pick, the table above, on the combined result, and [the run after the merge](#the-form-after-a-merge) runs the affected unit tests across modules.

| Changed since the last clean commit | Runs |
|---|---|
| A unit test file | That file |
| Any file but a helper under `tests/lib` | The unit tests of any module that import it themselves; a type-only import does not count |
| `src/<path>.ts`, or a file under `scripts/` or `prompts/` | The unit tests named after it: `tests/unit/<path>*.test.ts`, such as `tests/unit/scripts/labels*.test.ts` for `scripts/labels.ts` |
| Any file but a helper under `tests/lib` or one at the repo's top | The unit tests that name its path themselves, as in the table above for a file that is not code, not those that name a value built from it. Also those with a string that is the file's name or a path that ends with it, such as `"BackButton.tsx"` or `"shared/BackButton.tsx"`, when no other file of the tip has that name. So a test that loads a file by a path it builds, as many in `tests/unit/dashboard` do, runs. A file whose name several files share, such as `index.ts`, is found only by its import, its whole path or a test named after it |
| A code file (`.ts` or `.tsx`), not deleted, for which no row above gives a unit test | The nearest tests: those the rows above give for the files that import it, a type-only import aside. When these have none, those for the files that import them, and so on outwards to the first step with a test. A line names the file and how many tests |
| Any other file for which no row above gives a unit test, as one that is deleted or not code, or whose importers have none at any step | The wide pick: what the table above runs for that file, all of `tests/unit/dashboard` for one under `src/dashboard`. A line names the file and how many tests |
| A helper under `tests/lib` | Its users in the changed modules, as in the table above, but only those that use it themselves, unless there are none |
| A file that the tip holds as its merge base with `origin/dev` does, such as one that only a merge of `dev` changed | Nothing |
| What runs all of `tests/unit` in the table above | All of `tests/unit` |

- **Example.** A fix changes `src/engine/gates/pr-tests.ts`. A test in `tests/unit/engine/gates` that imports only `src/engine/gates/index.ts` does not run, and the merge queue runs it. Such a test of another part or module runs after the merge.
- **Example.** A fix changes a file that no unit test imports or names. One file imports it, and two tests import that one: those two run, and not the tests of the files further out.
- **Edge case.** `origin/dev` cannot be read, as in a clone without it. The pick is the wide one.
- **Edge case.** The narrow run is not clean. tmb runs the same narrow command in a checkout of the base commit in `dev` too and compares the two. That comparison can refuse the branch, as for a test that fails on the tip and passed on the base. Only when it finds nothing does tmb run the wide pick, from that base, and that result decides.

### A test file that fails is tried again alone

**With `--report`, as a review runs it, plain or `--deep`, each test file that failed or did not load runs once more alone, one after another, and only that result counts.** A busy machine makes tests run out of time that no branch broke. The report holds the lone run's results in the place of the first ones, and the run passes when nothing in it failed. The output names the files that passed only alone, and shows the end of the output of each that failed both times. When more than 20 files failed, the branch is broken and none is tried again.

- **Example.** A test that starts git runs out of time beside others and passes alone. The review goes on, and a line names the file, so a flaky test stays visible.
- **Edge case.** A test that fails only beside others can hide a real race. The merge queue runs the unit tests of the changed modules again on another machine.
- **Edge case.** A timer throws between tests, in a file whose own tests pass. bun 1.4 tells such an error only in its output, so the script adds a failing test named `(unhandled error)` for that file to the report, and the file is tried again alone like any other that failed. When the output names no file, the run fails whatever passes alone.
- **Edge case.** A file whose lone run did not pass always leaves a failing test in the report.
- **Edge case.** The per-file retry applies to runs with `--report` or from `test:queue` that ended without a signal. A standalone one-ref `--cli` run uses Bun's retry for CLI integration tests.

### The deep form

**`bun run test:changed <base> <tip> --deep --report <path>` runs the Integration tests of the changed modules, the selected CLI integration suite, Workflow simulation and the Unit tests of the engine's other parts.** Integration and workflow tests start the whole program, so selected folders run in full. It takes both commits. A deep review runs the command without `--deep` first, then this one, so no test file runs twice.

| Changed | Runs |
|---|---|
| Anything, or nothing | `tests/workflow` and the test files directly under `tests/integration` |
| A file of `src/<module>` or of `tests/integration/<module>` | The module's integration folder. The CLI uses the dependency rule below. |
| A CLI input | All of `tests/integration/cli`. Inputs include CLI source and tests, the engine and adapters, role, rule and skill prompts, and files reached through the CLI entry point, CLI integration tests or CLI fixtures. Both paths of a rename count. |
| A shared helper | The CLI suite if it uses the helper. Other deep suites continue to follow the module rules above. |
| What runs all of `tests/unit` in the table above | All of `tests/integration` and `tests/workflow`. |
| A file under `scripts/` that a non-CLI deep test uses | All non-CLI integration and workflow tests. A script used by CLI tests also selects the CLI suite. |

Both `--deep` and `--cli` follow imports from non-test JavaScript and TypeScript files in `tests/integration/cli` and `tests/unit/cli`, including nested fixtures started by path. They also check paths named in test and fixture code. If reachable code cannot be parsed, they run the CLI suite because its dependencies are unknown.

A line names the folders left out, which run at the rc tag.

It also runs the unit tests that the command without `--deep` would add if the engine were one module: those of its other parts that the change reaches. In [a later review round](#a-later-review-round) that command's pick is narrow, and so is what this one adds to it. A line says how many files that is.

- **Example.** A change in `src/syncer` runs `tests/integration/syncer` and what always runs, and leaves out the folders of the adapters, the dashboard and the engine.
- **Edge case.** A break in one module that only another module's Integration test sees shows at the version tag, unless a command line or workflow test sees it too.
- **Edge case.** A change under `prompts/` adds no folder. `tests/integration/adapters` holds tests that read the shipped prompts: they run at the version tag, or when `src/adapters` changes too.

### The form after a merge

**`bun run test:changed <base> <tip> --deep --after-merge --report <path>` runs the deep form's integration and workflow selection, the wide unit pick for the push, and unit tests across modules that import a changed file, directly or through other files.** The wide pick and the import search use the diff from the start of the push to its final commit. Tests in other parts of the engine also qualify by the deep form's rule that treats the engine as one module. The selector reports how many unit test files each rule adds. The static checks and lint tests run in [`ci`](../.github/workflows/ci.yml).

A queue build can test several changes together before `dev` receives separate squash commits. The push diff and the final commit's parent cannot establish which unit tests that build ran. The after-merge selection includes affected unit tests even if they may already have run in the queue.

- **Example.** A change in `src/engine/record` selects affected tests in `tests/unit/engine/record` as well as the tools and command-line unit tests that import the changed file through their dependencies.
- **Example.** One change edits `src/engine/tools`, then another restores it and edits `src/engine/record`. The combined queue diff can omit the tools edit. After the merge, tools unit tests that import the changed record file still run.
- **Edge case.** A changed helper under `tests/lib` runs the unit tests of every module that import it.
- **Edge case.** A test that builds the path it imports as it runs, as many in `tests/unit/dashboard` do, is not found by import. It runs when its own module changes, or at a version tag. The three order tests follow the [same selection rules](#what-a-change-runs) after a merge.

## Rules for every test

- **Every `bun test` file starts with `setDefaultTimeout(30_000)`.** bun's default of 5 seconds fails tests that start tmb, git or a server whenever the machine is busy, and bun cannot raise it for the whole run: the call holds only in the file that makes it. A test that needs longer names its own timeout, and a test that hangs still fails. [tests/lint/test-timeout.test.ts](lint/test-timeout.test.ts) names any file that leaves the call out.
- **No test fixes the OS, the model or the machine's setup.** Each is a setting of the run, so the same test runs unchanged on another OS, with another model, or on a machine set up differently. A test that only passes with one of them names it and says why.
- **No test reaches the real `gh`,** which holds the developer's login. A test whose code calls it puts its own stand-in first on PATH, from [lib/fake-gh.ts](lib/fake-gh.ts): `fakeGh` when the test is about the calls or the answers, `signedOutGh` when it runs a command that asks GitHub but is not about the answer. Without one, the preload's refusing `gh` takes the call, and the run fails naming it, even when every test passed. Two calls pass that `gh` by: a test that builds its own PATH must put a stand-in on it, and `Bun.spawn` or `Bun.spawnSync` must be given `env: process.env`, as without `env` they use the PATH the run started with. The guard does not hold on Windows, where a spawned `gh` skips the stand-in, nor in the plain script layers, which do not load the preload.
- **Every test is TypeScript run by bun,** the same on every OS. Only the installers ([scripts/install.sh](../scripts/install.sh), [scripts/install.ps1](../scripts/install.ps1)) stay shell, because they run before tmb or bun is on the machine.
- **The Install, Agent run, Agent chain and Prompt cases layers are plain scripts,** not `bun test` files. Each prints `PASS` or `FAIL` lines and exits 0 when it passes, 1 when it fails and 2 when it cannot run (no claude, tmb, git or bun). They share one module, [tests/lib/driver.ts](lib/driver.ts): temp folders removed on exit, a fixture copied into a fresh git project, `claude -p` in unattended mode with its answer saved, `tmb ... --json` read back, and git checks.

## The whole suite in a Linux container

Everything `bun test` runs, run on Linux from any machine, to find on request a test that passes on macOS and fails on Linux. [tests/container/suite.ts](container/suite.ts) builds an image from [tests/container/Dockerfile](container/Dockerfile) with the Linux dependencies installed, copies the checkout into the container without `node_modules` and `.git`, and runs `bun test` there; the checkout's own `node_modules` is never touched.

```sh
bun run test:container                       # the JUnit report lands at .tmb-pr-tests.xml
bun tests/container/suite.ts --report <path> # the report at another path in the checkout
```

It needs Docker or Podman running; on a Mac, `colima start`. Without one it exits 2 and runs nothing on the host. It exits with `bun test`'s exit code otherwise.

## The whole chain in a container

One empty Linux container, one demo app of three repos, and one chain of steps on one record, from install to pull requests, an update and the dashboard. A feature is done when the chain covers it: each new feature adds a step or a check, or its pull request says why not. How to run it, a step alone from a saved state included: [tests/chain](chain/README.md).
