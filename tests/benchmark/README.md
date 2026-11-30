# Code graph benchmark

The code graph's scores on public repos, each at a fixed commit and against its language's own tool ([all layers](../README.md)).

| Test | Run | What it proves |
|---|---|---|
| [run.ts](run.ts) | `bun run test:benchmark` | tmb, hono, flask, datasette, requests, rich and httpx: node recall by label (file and type recall for TypeScript and JavaScript, against the compiler, and for Python, against Python's own parser, every class a type, with the missed types by where the class is written; function recall for every language), edge precision, edge recall against the ground truth (the score of record), resolved call sites (shown only) and classified call sites, per resolution, with the false negatives by cause. `--language <name>` measures one language's repos and keeps the other stored entries. |
| [score.test.ts](score.test.ts), [ground-truth.test.ts](ground-truth.test.ts), [repos.test.ts](repos.test.ts), [decorators.test.ts](decorators.test.ts) | `bun test` | The benchmark's arithmetic: each score as the code graph's design defines it, every repo at a fixed commit, a decorator's call owned by what encloses the decorated thing, an enforced stored score that falls fails, and a resolution not built has no score rather than a zero; Python's own parser and the TypeScript compiler, as ground truths, on small fixtures. |
| [python-edges.test.ts](python-edges.test.ts) | `bun test` | Type-based resolution's Python edges, judged by Jedi. |

## Stored scores

- `--check` fails when an enforced score stored in [scores.json](scores.json) falls. No CI job runs it yet: run it by hand.
- `--write` alone writes that file, and refuses when a score fell.
- tmb's own pin is read from its history and moves only in a pull request that runs `--write`.
- A pull request that raises a score shows the run's output.

## Pinned repos and tools

- The benchmark never uses the network and never skips a repo: a missing copy fails it.
- `bun tests/lib/pinned-repo.ts` fetches hono; `bun tests/lib/pinned-repo.ts <name>` fetches any other, such as `flask`, `datasette`, `requests`, `rich` or `httpx`. Each repo's variable, such as `TMB_PINNED_FLASK` or `TMB_PINNED_HTTPX`, names another copy.
- The test setup installs Jedi at its pin and runs it with Python 3.10 or later: `TMB_JUDGE_PYTHON` names that interpreter, else `python3` on the path is used. With no such interpreter the Jedi tests are skipped and say so; the benchmark fails.
- The Java tests that compare the code graph with javac's parser run `java` on the path. With none they are skipped, unless `TMB_REQUIRE_JDK` is set to any value: then they fail, naming the missing JDK. CI sets it and installs Java 21 ([tests/lib/jdk.ts](../lib/jdk.ts)).
