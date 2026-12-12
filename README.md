# tmb

**Coding agents you can trust with real work.** tmb sits beside Claude Code and makes its agents follow one path: plan, write, check, review, then push. It records every step, and nothing reaches your main branch until it has passed the gate.

Free. Runs on your Claude subscription, with no API key. Status: early, before v1.0.0.

## The core design: three levels, kept connected

tmb's goal is to keep what you mean, how your code fits together, and the code itself saying the same thing.

| Level | Kept in | What it is for |
|---|---|---|
| **High: the design** | Docs, including any design doc such as a wiki | Where you and the planner agree on what the system should be. The design lives here, and code follows it. |
| **Mid: the map** | The code graph | The bridge between the design and the code: what lives where and what depends on what, derived from the code. |
| **Low: the code** | A self-explaining codebase | How each step is done, in clear names and tests. |

The high level matters most, and it is the one most likely to drift, because nothing derives it. Each kind of drift has its own check:

- **From what you mean.** Only you can tell. The planner records each decision on its issue and raises any conflict between the docs and a request to you.
- **From the code.** The docs name no code, so a refactor does not make them stale. In the code graph, each concept, a flow or rule that spans files, names both its code and the design page it carries out, and the graph flags a concept whose page is gone. Tests check the few tables that name code.
- **From itself.** A rule in one page that contradicts another. A logic check for this is **Open, for the Human**: we are exploring model checkers such as Quint, Alloy and TLA+.

The detail is in [docs/architecture](docs/architecture/README.md#three-layers-of-knowledge).

## How it works

| Part | What it does |
|---|---|
| **The record** | Keeps every decision, task, check and review, so you can see what happened and pick up where you stopped. |
| **The code graph** | Maps your code, so an agent finds what it needs without reading whole files. |
| **The workflow** | One fixed path from request to merge. A gate checks each step before it runs, so the path holds even when an agent ignores its prompt. |

You talk to one planner. It writes the spec, workers write the code, and a reviewer that did not write the change judges it.

## What can you get

- **Work you can trace.** Every task has a spec, its checks, a review and a result, all in one record on your machine.
- **Less spent on review.** A reviewer alone is not a gate: in [our study](https://arxiv.org/abs/2611.33639), every reviewer setting still accepted at least 45% of wrong patches. So tmb puts your project's own checks first and, with the Feature branch strategy, reviews a whole feature branch once, not every commit.
- **Reviews that cost cents.** One review by Claude Opus 5.5 at medium effort, measured in the same study:

  | | Per review |
  |---|---|
  | Tokens (median) | 2,244 output, 598 thinking |
  | Cost at API list price (mean) | $0.09 |
  | Anthropic's managed [Code Review](https://claude.com/blog/code-review) | $15–25 |
  | Saved | over 99% |

- **Fewer tokens on reading.** The planner scopes a task from the code graph, and each worker starts from a spec that names the files in scope.
- **A heavier model plans, cheaper ones do the work.**
- **Your code stays with you.** The engine runs on your machine and needs no internet access. macOS, Windows and Linux.

## Who is tmb for

- **You use Claude Code every day** and want to hand it bigger tasks without checking every line.
- **You lead a project** and need to know what the agents did, and why.
- **You watch the bill** and want reviews and long sessions to cost less.

## Install

The stable channel installs the program `tmb`. macOS and Linux:

```sh
curl -fsSL https://github.com/trustmybot/tmb-releases/releases/download/dev/install.sh | TMB_CHANNEL=stable sh
```

Windows, in PowerShell:

```powershell
$env:TMB_CHANNEL = 'stable'; irm https://github.com/trustmybot/tmb-releases/releases/download/dev/install.ps1 | iex
```

No stable release is out yet. Until v1.0.0, install the dev channel from [tmb-releases](https://github.com/trustmybot/tmb-releases#channels).

Then, inside a project: `tmb init`. The rc and dev channels are on [tmb-releases](https://github.com/trustmybot/tmb-releases#channels); updates, setup and removal are in [docs/reference](docs/reference/README.md).

## Docs

| Folder | Holds |
|---|---|
| [docs/architecture](docs/architecture/README.md) | The design in space: the parts, what each owns and why. |
| [docs/flows](docs/flows/README.md) | The design in time: what tmb does, step by step. |
| [docs/prompt-engineering](docs/prompt-engineering/README.md) | The rules every prompt, role and skill follows. |
| [docs/contributing](docs/contributing/README.md) | How work on this repo is done. See also [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). |
| [docs/reference](docs/reference/README.md) | Install, set up and remove tmb. |

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE.md) (FSL-1.1-ALv2). You may use, change and share tmb for any purpose, including inside a company, except to offer it to others as a competing commercial product or service. Each release becomes Apache 2.0 two years after it is published.

tmb is source available. It is not open source by the Open Source Initiative's definition until that two-year date.
