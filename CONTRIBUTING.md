# Contributing to tmb

Thanks for your interest. tmb is source available under the [Functional Source License](LICENSE.md). It is not open source.

## Before you start

- **Report a bug or ask for a feature** by opening an issue. Say which version you run (`tmb --version`, or `tmb-dev --version` on the dev channel), your OS, the command you ran and what it printed.
- **Open an issue before a pull request** for anything beyond a small fix, so the change is agreed before you write it.
- **Report a security problem privately**, never in an issue. See [SECURITY.md](SECURITY.md).

## Pull requests

- Branch from `dev` and open the pull request against `dev`.
- Commit subjects follow Conventional Commits with a type emoji in front: 🐛 bug, ✨ feature, ⚡ improvement, 📝 docs, 🔧 chore, ✅ test, 🔬 research.
- Run the checks before you push: `bun install`, then `bun run test:changed origin/dev` ([what it runs](tests/README.md#what-a-change-runs)), `bun run typecheck`, `bun run lint:boundaries` and `bun run lint:links`.
- Run [`bun run test:queue`](tests/README.md#before-entering-the-merge-queue) once after the last review pass and before entering the merge queue. The command tries failed files again alone. If an after-merge run fails, fix it before merging further changes.
- Pull requests are squash-merged.
- Write in English.

The design in [docs/architecture](docs/architecture/README.md) and [docs/flows](docs/flows/README.md) is the ground truth. Code follows it, so a change in behaviour starts with a change to the design. The house rules are in [docs/contributing](docs/contributing/README.md).
