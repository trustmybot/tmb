# Code graph benchmark

The code graph's scores on public repos, each at a fixed commit and against its language's own tool ([all layers](../README.md)).

| Test | Run | What it proves |
|---|---|---|
| [run.ts](run.ts) | `bun run test:benchmark` | tmb, hono, flask, datasette, requests, rich and httpx: node recall by label (file and type recall for TypeScript and JavaScript, against the compiler, and for Python, against Python's own parser, every class a type, with the missed types by where the class is written; function recall for every language), edge precision, edge recall against the ground truth (the score of record), runtime edge recall against the calls the repo's own tests make, per call site and per relation between named symbols and between files (Python, shown only), resolved call sites (shown only) and classified call sites, per resolution, with the false negatives by cause. `--language <name>` measures one language's repos and keeps the other stored entries. |
| [score.test.ts](score.test.ts), [ground-truth.test.ts](ground-truth.test.ts), [repos.test.ts](repos.test.ts), [decorators.test.ts](decorators.test.ts) | `bun test` | The benchmark's arithmetic: each score as the code graph's design defines it, every repo at a fixed commit, a decorator's call owned by what encloses the decorated thing, an enforced stored score that falls fails, and a resolution not built has no score rather than a zero; Python's own parser and the TypeScript compiler, as ground truths, on small fixtures. |
| [python-edges.test.ts](python-edges.test.ts) | `bun test` | Type-based resolution's Python edges, judged by Jedi. |
| [uses.ts](uses.ts) | `bun tests/benchmark/uses.ts [repo]` | H3's outcome measure, first cut: "what uses X" asked of two text searches, whole word and call-shaped, and of the graph, scored against the compiler (see [What uses X](#what-uses-x-h3)). Shown, not stored in [scores.json](scores.json). |
| [uses.test.ts](uses.test.ts) | `bun test` | Its arithmetic on small hand-written graphs and texts, with no repo and no compiler: a shared name, an aliased import, a call in a nested or unnamed function, X's own declaration left out, and the splits. |
| [python-runtime.test.ts](python-runtime.test.ts) | `bun test` | The runtime ground truth on a small fixture, with no network: an explicit call told from an implicit one (a property, an operator, `map(f, ...)`), a generator resumed many times called once, a decorated function mapped to its node, a with statement's exit told from an `__exit__` call written in the source, a class whose `__module__` its package rewrote, a call in a module-level assignment, a method call that spans lines, and runtime edge recall's arithmetic. |

## Stored scores

- `--check` fails when an enforced score stored in [scores.json](scores.json) falls. No CI job runs it yet: run it by hand.
- `--write` alone writes that file, and refuses when a score fell.
- tmb's own pin is read from its history and moves only in a pull request that runs `--write`.
- A pull request that raises a score shows the run's output.

## Runtime edge recall

- Each Python repo's edges are also scored against the calls seen while the repo's own tests run. Every call seen at runtime is real, so a call the graph lacks is a true miss.
- [python_runtime.py](python_runtime.py) records them under Python's own `sys.monitoring` (3.12 or later): an edge from one of the repo's functions to another, each time a function starts. A call written as a call is explicit; a property, an operator, the iteration protocol, a with statement's own call of `__enter__`, `__exit__` or `__aexit__`, or a call from a builtin such as `map` is implicit, reported and not scored. An `__exit__` call written in the source stays explicit. A generator is called once, where it is made, however often it resumes.
- `runtimeEdgeRecall`: of the explicit edges that map to the graph's nodes, by file and first line, the share the graph links from the same node at the same line. Edges that map to no node are counted by cause, not scored. It is shown in [scores.json](scores.json), not yet enforced. What else counts as the same call:
  - A construction is found by an edge to the class or to its `__init__`. The class is found by the file of a function its own body defines, as a package may rewrite its classes' `__module__`, as httpx does; when that file holds no type of its qualified name, by the one type of that name in the repo, and several are no match.
  - A call the graph owns by a node that is no file, type, function or method, such as the variable of `BIG = Box(3)`, counts as owned by the innermost such node around it, as the runtime caller is the module's top level or the class body.
  - A call that spans lines is found at any line of its own span, from its first line, the receiver's or an opening parenthesis's, to its last: Python 3.12 places a method call at its attribute's line, the `).first()` line of `(\n db.execute(...)\n).first()`, and the graph at the call's first line.
- `runtimeSymbolRecall` and `runtimeFilePairRecall`: the same mapped edges and the same graph links, rolled up to relations ([CODE_GRAPH.md](../../docs/architecture/CODE_GRAPH.md#the-graphs-own-scores)), with no new run. Both are shown in [scores.json](scores.json), not yet enforced, and `runtimeEdgeRecall` stays as the detail of why a relation was missed.
  - Named symbols: one relation per pair of caller and callee. An unnamed function, or a function nested in another, counts for the nearest node around it that is neither: a top-level function, a method, a type, a global variable or the file. A class's `__init__` or `__new__`, and what it holds, counts for the class, so a construction is one relation, to the class, whether it reaches the class, its `__init__` or both. A module's top level is its file.
  - File pairs: one relation per pair of the caller's file and the callee's file.
  - A relation is found when the graph links it at any call site. A call with several callees is one relation per callee after the roll-up: a construction's `__init__` and class are one. A symbol with itself, or a file with itself, is left out.
- `bun tests/benchmark/python_runtime.ts <repo> [--python <path>]` collects one repo: it copies the repo at its pin, installs it editable with its own test dependencies in a virtual environment made with uv, the way its CI or docs say, and runs its tests within a time limit (`--minutes`, 60 by default). Python 3.12 is the default interpreter. It writes `~/.cache/tmb/runtime/<repo>-<commit7>.json`, or into the folder `TMB_RUNTIME_DIR` names.
- Collecting uses the network, PyPI and github.com; the benchmark does not. A missing runtime file fails the benchmark, naming the command that makes it.

## What uses X (H3)

H3 says the graph returns fewer irrelevant matches than a text search, because it knows which symbol a name means ([CODE_GRAPH.md](../../docs/architecture/CODE_GRAPH.md#outcome-measures)). [uses.ts](uses.ts) measures it for TypeScript and JavaScript, calls only.

- **The question.** One per callable named symbol X, a top-level function, a method or a type that is constructed, that the compiler says another named symbol calls. The answer is the set of named symbols that call X.
- **The named-symbol level.** A call in an unnamed function, or in a function nested in another, counts for the nearest node around it that is a top-level function, a method, a type, a global variable or the file. A constructor counts for its class, and a field for its type. A statement that binds several global variables, `const { a, b } = make()`, counts for the file ([Who owns a call](../../docs/architecture/CODE_GRAPH.md#who-owns-a-call)). X calling itself is left out of the key and of every answer.
- **The answer key.** The TypeScript compiler's calls and constructions of a node, the ones edge recall scores, rolled up as above. A callee is found among the graph's nodes by its declaration's lines.
- **Three arms**, shown in this order: `text-word`, `text-call` and `graph`. Both text searches read every file the graph reads as TypeScript or JavaScript. Each matching line counts for the named symbol around it, and the line where X is declared is left out. Neither ranks or reads its hits.
- **Text search, whole word (`text-word`).** The naive baseline: a whole-word, case-sensitive match of X's simple name (`total` for `Cart.total`), as `grep -w` matches. A comment, a string, a type annotation or an import line is an answer too.
- **Text search, call-shaped (`text-call`).** The search an agent writes for callers: X's simple name as a whole word, case-sensitive, then optional spaces or tabs and `(` on the same line (`total(` or `total (`). It is the plain `name(` shape and nothing cleverer, so its limits are a text search's own:
  - It misses a call with type arguments between the name and the parenthesis (`readJson<Lease>(file)`), an optional call (`adapter.pendingSteps?.(dir)`), a tagged template, a JSX element, a call through an alias or a re-bound name (`import { total as sum }`, then `sum()`), and a call whose `(` is on the next line.
  - It wrongly counts a declaration or a method signature of any symbol of the same name (`export function git(cwd: string)`), a call of another symbol of that name (`JSON.parse(line)` for a question about a `parse` of the repo), and a match inside a comment or a string.
- **The graph arm.** The graph's `calls` and `instantiates` edges into X, whatever their resolution, rolled up the same way. The graph is built as tmb builds it by default, by type-based resolution.
- **The scores.** Per arm, precision (the answers in the key, of all answers) and recall (the key's entries answered, of all of them), pooled over the repo's questions and split by how many named symbols in the repo share X's simple name: 1, 2 to 4, 5 or more. Each split shows its number of questions.
- **How to run it.** `bun tests/benchmark/uses.ts` measures every TypeScript repo of the set that is present; `bun tests/benchmark/uses.ts tmb` one. It prints one table per repo. A missing repo is named with the command that fetches it, and a missing compiler with the command that installs it; neither is fetched.
- **Its limit.** For TypeScript, type-based resolution asks the same compiler the answer key comes from, so the graph's score is partly agreement with its own source. Python, scored against the calls seen at runtime, is the independent test, and is Planned.
- **What it does not count.** A use that is no call, such as a function passed as a value (`rows.map(toTask)`) or a class named in `extends`: the graph's `calls` edge for it is an answer the key does not hold. Whether a missed relation is reported as unresolved is not scored.

## Pinned repos and tools

- The benchmark never uses the network and never skips a repo: a missing copy fails it.
- `bun tests/lib/pinned-repo.ts` fetches hono; `bun tests/lib/pinned-repo.ts <name>` fetches any other, such as `flask`, `datasette`, `requests`, `rich` or `httpx`. Each repo's variable, such as `TMB_PINNED_FLASK` or `TMB_PINNED_HTTPX`, names another copy.
- The test setup installs Jedi at its pin and runs it with Python 3.10 or later: `TMB_JUDGE_PYTHON` names that interpreter, else `python3` on the path is used. With no such interpreter the Jedi tests are skipped and say so; the benchmark fails.
- The Java tests that compare the code graph with javac's parser run `java` on the path. With none they are skipped, unless `TMB_REQUIRE_JDK` is set to any value: then they fail, naming the missing JDK. CI sets it and installs Java 21 ([tests/lib/jdk.ts](../lib/jdk.ts)).
