# tmb

**Coding agents you can trust with real work.** tmb sits beside Claude Code, Codex or Antigravity and makes their agents follow one path: plan, write, check, review, then push. It records every step, and nothing its agents push reaches your main branch until it has passed review or your waiver; unreviewed work merged by hand is recorded as such.

tmb is free. You use your existing host account. Status: early, before v1.0.0.

## The core design: three levels, kept connected

tmb's goal is to keep what you mean, how your code fits together, and the code itself saying the same thing.

| Level | Kept in | What it is for |
|---|---|---|
| **High: the design** | Docs, including any design doc such as a wiki | Where you and the planner agree on what the system should be. The design lives here, and code follows it. |
| **Mid: the map** | The code graph | The bridge between the design and the code: what lives where and what depends on what, derived from the code. |
| **Low: the code** | A self-explaining codebase | How each step is done, in clear names and tests. |

The high level matters most, and it is the one most likely to drift, because nothing derives it. It can drift from what you mean, from the code, or from itself; how tmb catches each is in [docs/architecture](docs/architecture/README.md#three-layers-of-knowledge).

## How it works

| Part | What it does |
|---|---|
| **The record** | Keeps every decision, task, check and review, so you can see what happened and pick up where you stopped. |
| **The code graph** | Maps your code, so an agent finds what it needs without reading whole files. |
| **The workflow** | One fixed path from request to merge. A gate checks each step before it runs, so the path holds even when an agent ignores its prompt. |

You talk to one planner. It writes the spec, workers write the code, and a reviewer that did not write the change judges it.

## What can you get

- **Work you can trace.** Every task has a spec, its checks and a result, and its work is reviewed with its feature branch, all in one record on your machine.
- **Checks before opinions.** A reviewer alone is not a gate: [our study](https://arxiv.org/abs/2611.33639v2) ran 1,800 reviews across 20 AI reviewer settings, and none was reliable by itself. They accepted from 10% to 80% of the wrong patches, and the strictest also rejected about a third of the correct ones. So tmb runs your project's own checks first, then reviews the whole feature branch.
- **Fewer tokens on reading.** The planner scopes a task from the code graph, and each worker starts from a spec that names the files in scope.
- **A heavier model plans, cheaper ones do the work.**
- **Your code stays with you.** The engine and its record run on your machine and keep working offline. Your host's model calls go online, as without tmb. tmb also pushes feature branches to your repo's remote, and on GitHub it reads issues and pull requests, marks reviewed commits and updates issues, such as their status. It downloads its own updates, tools and model prices; those downloads send none of your code. macOS, Windows and Linux.

## Who is tmb for

- **You use Claude Code, Codex or Antigravity every day** and want to hand it bigger tasks without checking every line.
- **You lead a project** and need to know what the agents did, and why.
- **You watch the bill** and want to see what each agent run used.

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

Run `tmb-dev init` in your project. It sets up every installed supported host. To select just one, pass `--host` with its ID. Follow the [first-session steps](docs/architecture/ADAPTERS.md#what-a-host-needs-before-its-first-session) it shows for your host, ending with `@bro`.

- **Claude Code** — Run `claude` and trust the project when prompted.
- **Codex** — Run `codex`, trust the folder, then choose "Trust all and continue" for the hooks. Do this once, before you use the ChatGPT desktop app, which does not ask for the hooks; `tmb init` shows the command when you have the app alone. Then work in either.
- **Antigravity** — Run `agy`, or open the folder in the app, and trust it when prompted. The planner offers the rule that lets it call tmb's tools without a question each time.

See [the release channels](https://github.com/trustmybot/tmb-releases#channels) and [setup, updates and removal](docs/reference/README.md).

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
