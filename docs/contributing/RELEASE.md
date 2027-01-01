# Releasing

For maintainers: how a build moves from `dev` to an rc (release candidate) to stable. The page states what the workflows in `.github/workflows` do, and the few steps a maintainer takes by hand around them. Contributors need none of this; see [`README.md`](README.md).

```mermaid
flowchart TD
    PR["pull request"] -->|"squash merge"| DEV["dev branch"]
    DEV -->|"every push"| DR["dev-release workflow"]
    DR --> DC["dev channel"]
    DEV -->|"chain passes locally"| RT["tag vX.Y.Z-rc.N"]
    RT --> RW["release workflow"]
    RW --> RC["rc channel"]
    DEV --> ST["tag vX.Y.Z"]
    ST --> RW
    RW --> SC["stable channel"]
```

## 1. Three channels, one release repo

**A push to `dev` publishes a dev build. An rc or a stable release is published only by its tag.** Release files go to one public repo, `trustmybot/tmb-releases`, separate from the source repo. How a channel installs and updates is in [1_INSTALL.md](../flows/1_INSTALL.md).

| Channel | Holds | Version | Made by | On the release repo | Program |
|---|---|---|---|---|---|
| dev | Every merge to `dev` | `X.Y.Z-dev.<n>.gh<PR>` | a push to `dev` | one rolling prerelease, tag `dev`, replaced each time | `tmb-dev` |
| rc | Release candidates | `X.Y.Z-rc.N` | a pushed tag `vX.Y.Z-rc.N` | a prerelease, never marked latest | `tmb-rc` |
| stable | Releases | `X.Y.Z` | a pushed tag `vX.Y.Z` | a normal release, marked latest only when it is the highest version | `tmb` |

- **Example 1.** A pull request is squash-merged into `dev`. The dev channel gets a new build; rc and stable do not change.
- **Example 2.** A maintainer pushes the tag `v1.2.0-rc.1`. The rc channel gets `1.2.0-rc.1`.
- **Edge case 1.** A commit lands on a branch other than `dev`, with no tag. Nothing is published.
- **Edge case 2.** `tmb-local`, at `X.Y.Z-local.<sha>`, is a program but not a channel: it is built only on a contributor's machine with `bun run build:local` or `bun run install:local`. No workflow builds or publishes it, and no installer makes it ([Testing a branch on your machine](README.md#testing-a-branch-on-your-machine)).

## 2. Every push to `dev` makes a dev build

**Each push to `dev` runs `.github/workflows/dev-release.yml`, which names the build `X.Y.Z-dev.<n>.gh<PR>` and publishes it.** A maintainer can also start the run by hand. A newer push cancels a run still in progress.

| Part | Means |
|---|---|
| `X.Y.Z` | One patch past the highest stable `vX.Y.Z` tag, so a stable tag moves the next dev build up with no manual bump. With no stable tag yet, the version in `package.json`. |
| `<n>` | The count of first-parent commits on `dev` since the highest stable `vX.Y.Z` tag: one per merged pull request. rc tags do not count. `n` orders builds. |
| `gh<PR>` | The pull request whose merge produced the build, read from the commit subject. It is a label, not an order. |

- **Example 1.** `1.2.1-dev.7.gh512` is the seventh merge to `dev` since the stable tag `v1.2.0`, and pull request 512 produced it.
- **Example 2. Is a fix in my build?** `tmb-dev --version` prints the build's name. The fix shipped in `1.2.1-dev.7.gh512` and you run `1.2.1-dev.9.gh530`: 9 is at least 7 and `X.Y.Z` is the same, so you have it. A build with a higher `X.Y.Z` came after a newer stable tag, and has every fix that tag has.
- **Example 3. After a stable tag.** `v1.2.0` is tagged. The next merge to `dev` builds `1.2.1-dev.1`, which sorts after `1.2.0`; nobody edits `package.json`.
- **Example 4. Dev channel or rc?** The dev channel serves each merged pull request as soon as it lands. Its only checks are that pull request's own, and those of its group in the merge queue, which add the unit tests of the modules it changes and the integration tests of the command line; the dev run tests nothing itself. Cut an rc when you have a candidate to ship.
- **Edge case.** A commit subject names no pull request. The build omits `gh<PR>`.

## 3. A tag run tests what it publishes; a dev run only publishes

**The tag run (`.github/workflows/release.yml`) runs the full suite on macOS and Linux for an rc. A stable tag reuses those results from a passed rc on the same commit. Both tag runs build, publish, and test what they published.**

```mermaid
flowchart TD
    V["name the version"] --> B["build: bun test (rc only), then compile"]
    B --> P["publish to the release repo"]
    P --> I["install test, 3 systems (tag run only)"]
    P --> U["update test, 3 systems (tag run only)"]
    P --> M["fill package-manager manifests"]
```

| Step | What it does |
|---|---|
| Name the version | Dev: the name in section 2. Tag: the tag without its `v`. |
| Build | Dev: one macOS runner builds and signs the native Codex enrollment helper for arm64 and x64. The Linux runner bundles it into the two macOS dev executables and builds all five programs. Bun signs `darwin-arm64` ad hoc as it compiles it, and `darwin-x64` ships unsigned. Tag: a macOS runner builds `darwin-arm64` and `darwin-x64` and signs them ad hoc, and a Linux runner builds `linux-x64`, `linux-arm64` and `windows-x64`. Each runner runs `bun test` before compiling an rc. A failing test stops the rc publish. Stable builds require the passed rc described in section 8. |
| Publish | Uploads the five programs, a `<program>.gz` copy of each, `install.sh`, `install.ps1`, a `VERSION` file and `SHA256SUMS`, which lists the programs and their `.gz` copies. Dev deletes and recreates its one release. |
| Install test | Tag run only. Installs the published release with the real installer on macOS, Linux and Windows. |
| Update test | Tag run only. Checks an install updating itself on the same three systems. |
| Package managers | (`package-managers.yml`, called by the run) Fills the Homebrew cask, the Scoop manifest and the winget manifests from `SHA256SUMS`, only when the release is the newest on its channel. |

- **Example 1.** The tag `v1.2.0-rc.1` is pushed. The run names the version `1.2.0-rc.1`, builds five programs, publishes them and tests the install and the update on three systems.
- **Example 2.** A tag is neither `vX.Y.Z` nor `vX.Y.Z-rc.N`. The run fails.
- **Example 3.** The same tag is pushed again. The run fails: a tag's release is never replaced.
- **Edge case 1.** The `.gz` copies exist because a build is about 130 MB and compresses well: `tmb update` downloads the `.gz` first and checks the decompressed bytes against the raw program's line in `SHA256SUMS`. The raw programs stay published, because `install.sh`, `install.ps1`, the package managers and older tmb builds fetch them, and a release without a `.gz` falls back to them.
- **Edge case 2.** The Homebrew tap, the Scoop bucket or their token is missing. The package-manager step skips cleanly, and the winget manifests are kept with the run.

Why the installer script is the only route on macOS, and the package-manager routes, are in [1_INSTALL.md](../flows/1_INSTALL.md). Planned (trustmybot/tmb#91): signing the macOS programs with a Developer ID and notarizing them.

## 4. A tag's checks do not hold the publish back

**A version tag starts three workflows, and none of them gates the publish.** There is no separate gate workflow. The release run publishes once its own build passes.

| Workflow | On a tag it runs |
|---|---|
| `ci.yml` | `test` (typecheck, boundary lint, link lint, the lint tests), `chain` (the whole chain in a container, without its model steps) and `update-scenario` on macOS and Windows |
| `windows-hook.yml` | The pre-push hook line's test on Windows |
| `release.yml` | The build, the publish and the install and update tests in section 3 |

- **Example 1.** The build passes and `windows-hook.yml` is still running. The rc is published already.
- **Example 2.** A tag's own publish waits for none of them, but a later stable tag does: it is refused until the rc on its commit has [passed rc](#8-what-a-stable-release-must-hold), every one of these workflows green.
- **Edge case.** A tag workflow goes red after the publish. The release stays public; the fix is a new rc (section 6).

Planned (trustmybot/tmb#260): a gate on GitHub that an rc must pass before it publishes.

## 5. The local chain gates an rc

**An rc is tagged from `dev` only after the whole chain passes on a maintainer's own machine.** The maintainer runs it in the container, with a model login and the session steps: see [the whole chain in a container](https://github.com/trustmybot/tmb/blob/dev/tests/README.md#the-whole-chain-in-a-container). The run on GitHub comes after the local one, never in its place.

`bun run test:hot-update` also runs on the maintainer's own machine, outside the container, on a release candidate only, never on a pull request or on `dev`: a real Claude Code session goes through an update that changes the record's schema ([agent runs](https://github.com/trustmybot/tmb/blob/dev/tests/agent-run/README.md)).

- **Example 1.** The chain passes locally on a `dev` commit. The maintainer may tag that commit.
- **Example 2.** An earlier tag's `chain` job was green on GitHub, but nobody ran the chain locally on this commit. No rc is tagged: the GitHub job runs only on a tag, and leaves out the model steps.
- **Edge case.** A maintainer wants the model steps run on GitHub. `agent-run.yml` runs them, by hand only, and needs the `CLAUDE_CODE_OAUTH_TOKEN` secret. It does not replace the local run.

## 6. Cut an rc: tag the commit that passed

**There is no rc branch: an rc is the tag `vX.Y.Z-rc.N` on the exact `dev` commit that passed the local chain.**

```mermaid
flowchart LR
    A["1. Land everything on dev, empty the milestone"] --> B["2. Run the whole chain locally on the commit"]
    B --> C["3. Tag vX.Y.Z-rc.N on that commit, push the tag"]
    C --> D{"Passed rc? (section 8)"}
    D -->|"yes"| E["Candidate for stable"]
    D -->|"no"| F["4. Fix on dev, cut rc.N+1"]
```

- **Example 1.** Everything for the release is on `dev` through normal pull requests, and every open item in the milestone is closed, moved or shipped. The chain passes locally. The maintainer pushes `v1.2.0-rc.1`; the release run publishes it and the tag workflows in section 4 check it.
- **Edge case.** A tag workflow goes red on `rc.1`, so `rc.1` has not [passed rc](#8-what-a-stable-release-must-hold). The maintainer fixes on `dev` and cuts `rc.2`. A published release is never replaced.

## 7. Cut stable: tag `vX.Y.Z`

**A maintainer tags `vX.Y.Z` on a commit that [passed rc](#8-what-a-stable-release-must-hold) and pushes the tag. The release run checks the rules in section 8, publishes it as stable, and moves `main` to it.**

- **Example 1.** The maintainer pushes `v1.2.0`. The stable channel gets `1.2.0`, marked latest when it is the highest version.
- **Edge case.** A stable release is broken. It is already public, so the maintainer ships a fix in a new release at once.

## 8. What a stable release must hold

**A stable tag sits on a commit that passed rc, and `main` moves to it. The version comes from the tag alone. `scripts/release-rules.ts` holds each rule, and `release.yml` runs it.**

**Passed rc.** A commit passed rc when an rc tag `vX.Y.Z-rc.N` of the stable tag's version points at it, its prerelease is published in `trustmybot/tmb-releases`, and `.github/workflows/release.yml` and every other workflow started by that rc tag push on the same commit (section 4) concluded success. The release run's `check-stable` reads those runs through GitHub's actions API with the workflow's own token (`TMB_RUNS_TOKEN`, from `actions: read` on the version job), and the prerelease with `TMB_RELEASES_TOKEN`. It reads every page before choosing the newest run of each workflow on the tag. An incomplete or failed read, or a missing release workflow run, refuses the stable tag.

- **Example 1.** `v1.2.0-rc.2` passed. The maintainer tags `v1.2.0` on that same commit. The version job's `check-stable` finds `v1.2.0-rc.2` on the commit, with its prerelease in `trustmybot/tmb-releases` and every tag workflow of `v1.2.0-rc.2` green, before anything builds. After the publish, the `move-main` job fast-forwards `main` to the commit.
- **Example 2.** A release's notes are the ones GitHub generates from its pull requests, since the newest earlier tag of the same kind: `v1.2.0` since `v1.1.0`, `v1.2.0-rc.2` since `v1.2.0-rc.1`. tmb keeps no changelog file.
- **Example 3.** The version job sets the version from the tag name; no step reads `package.json`'s version. A unit test checks `release.yml` for it.
- **Edge case.** A stable tag is pushed on a commit no rc passed. The release run refuses it before any build, and names what is missing: no rc tag of that version, an rc tag of that version on another commit only, an rc tag on the commit with no published prerelease, an rc with no matching release workflow run, or an rc whose tag workflow run is red or unfinished, named with its link. An rc tag is never refused this way.
- **Edge case.** The generate-notes API fails. The release gets the one-line note instead: `tmb X.Y.Z (stable) from trustmybot/tmb@<sha>.`
- **Edge case.** `main` has commits the stable tag does not. The `move-main` job cannot fast-forward, fails with that message and pushes nothing; the release stays published, and the maintainer settles `main` by hand.
- **Edge case.** `main` is protected, so GitHub refuses the workflow's push. The `move-main` job fails with a message saying `main` is protected and pushes nothing; the release stays published, and the maintainer settles `main` by hand.

## 9. A new code-graph reaches users without a tmb release

**An installed tmb downloads code-graph from [code-graph's GitHub releases](https://github.com/trustmybot/code-graph/releases), so publishing a code-graph there is all it takes. `tmb-dev` takes the newest one. `tmb-rc` and `tmb` take the newest inside a version range, development builds left out.** How and when a program brings one, and what a call does without one, is in [1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command).

- **The range** is `CODE_GRAPH_RANGE` in `src/engine/graph/copy.ts`. Each tmb carries its own, so a new range reaches `tmb-rc` and `tmb` with their next release. It is `>=0.1.0-rc.2 <0.2.0`, read as npm reads one:
  - `tmb-rc` and `tmb` take no development build, a version whose prerelease has the part `dev`: neither `0.1.0-dev.60.gh217` nor one numbered after a candidate, such as `0.1.0-rc.2.dev.60.gh217`, though that one lies inside the range. `tmb-dev` takes both.
  - A prerelease is inside only when the range names one of the same major, minor and patch: `0.1.1-rc.1` is outside, `0.1.1` inside.
- **The release in `package.json`** is the one a run from source, the type check and the tests load. It reaches no user. It names the main package and each platform package by its release tarball's URL, never from npm, and is one `tmb-rc` and `tmb` take, which a unit test checks, so tmb is never developed against a code-graph its users cannot get.
- **Raise it.** Run `bun scripts/code-graph-release.ts pin <version>`, then `bun install` to write the tarballs' sha512 into `bun.lock`, and commit both files in a pull request. Name a version, not `newest`: that is the newest release that has all its files, which may be a development build, and the unit test refuses one. Raise it when tmb's source needs something a newer code-graph brings.
- **Checks.** `bun install --frozen-lockfile` fails when a tarball's sha512 is not the one `bun.lock` records. Then `bun scripts/code-graph-release.ts verify`, run by `ci.yml`, `dev-release.yml` and `release.yml`, checks that `package.json` names each package's own file of one release, that every entry `bun.lock` holds for a code-graph package resolves to that file, and that each tarball matches the release's `SHA256SUMS` and the sha512 of each entry. It names the package or the file that fails.
- **The newest code-graph is tested too.** `.github/workflows/newest-code-graph.yml` moves its checkout to the newest release with `pin newest`, then runs the type check and the tests that use code-graph. It runs on each push to `dev`, every 6 hours, by hand, and on a pull request that touches the release in `package.json`, `src/engine/graph/` or `src/cli/code-graph-command/`. Its log names the version. Nothing it changes is committed.
- **When it fails,** tmb and the newest code-graph no longer fit. Fix tmb when code-graph changed on purpose; else raise it on [code-graph's issues](https://github.com/trustmybot/code-graph/issues). Users of a tmb whose own check refuses that release stay on the one they have, or go to the newest older one that works when a new tmb refuses the one in use, and `tmb update`, `tmb doctor` and the session start name the refused one with the reason. That check covers less than these tests, so do not wait: it asks each question once, of a small repo, and looks only for the fields tmb reads. A release that passes it and answers wrongly is left with `tmb code-graph install <version>`, which goes back to a named one until the next release. When both have the same graph schema, the older one, named or put in the place of a newer one, rebuilds each graph at its next lookup; when the release raised the schema, the older one is refused on every graph it upgraded, so fix that with a new release ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)).
- **A field tmb reads is in the check too.** `src/engine/graph/answers.ts` holds the questions the check asks, each with the function asked and the fields tmb reads of its answer. It does not hold every function tmb calls: of the others, `installTool` among them, which downloads, the check asks only that the copy offers them (`names.ts`). A copy whose answer lacks one is refused with the function and the field named, older or newer. When tmb's source or the dashboard's page reads another field of an answer, add it there in the same change; mark a field that only some items have with `?`, mark one whose `null` a reader would throw on, or answer wrongly with, as a page's `limit`, with `!` (and `[]!` for a list whose items must not be `null`), and leave out one that a copy tmb can use may lack. For the concept tools a unit test (`tests/unit/engine/tools/handlers/concept-answer-fields.test.ts`) records the fields they read and fails on one no question asks for; for every other reader the list is kept by hand. A `null` answer (unless `mayBeEmpty.answer` is set), a `null` list, a `null` item in a list whose items' fields are read or that ends in `[]!`, a `null` object field whose sub-fields are read, when it is `null` on every item that has it (including `mayBeEmpty.omitted` fields, where `undefined` passes; on some items only, `null` passes), and any `!`-marked field that is `null` are refused; an unmarked leaf field may be `null`. Mark a question `mayBeEmpty` (naming which part may be empty: the `answer`, a `lists` path or an `omitted` field) when a code-graph that supports more may rightly have nothing to answer, as for a file in a language it does not read yet: that empty part then passes the check, and a unit test still fails when the release in `package.json` gives an empty one. When code-graph renames a field and tmb should still read older copies, add the former name to `src/engine/graph/former-field-names.ts`: the check asks through the same reads, so such a copy passes.
- **Example 1.** code-graph publishes `v0.1.0-rc.3`. `tmb-dev`, `tmb-rc` and `tmb` each take it at their next look, with no change to tmb.
- **Example 2.** code-graph publishes `v0.2.0`, outside the range. `tmb-dev` takes it. `tmb-rc` and `tmb` stay on the newest below it, until a tmb release carries a wider range.
- **Edge case.** When `package.json` names `@trustmybot/code-graph` by a registry version or anything else that is not a release URL, `verify` downloads nothing, prints that it is not a release URL and how to run `pin`, and exits 1.
