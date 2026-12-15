# The checkers: install, check and run

Read this in Step 1 and Step 5. Every checker here is free and open source; all but Quint's simulator run on Java.

## Contents

1. What each one is
2. Install
3. Check
4. Run
5. Pitfalls

## 1. What each one is

| Checker | Language | What it does | Needs |
|---|---|---|---|
| [Quint](https://quint-lang.org) | Quint (`.qnt`), typed, close to TypeScript | `quint run` simulates random runs; `quint verify` hands the model to Apalache | Node.js; Java for `verify` |
| [Apalache](https://apalache-mc.org) | TLA+, typed | Symbolic model checking up to a number of steps, through an SMT solver | Java; Quint downloads it on the first `quint verify` |
| [TLC](https://github.com/tlaplus/tlaplus) | TLA+ (`.tla` with a `.cfg`) | Explicit-state model checking of every reachable state, with liveness and fairness | Java |
| [Alloy 6](https://alloytools.org) | Alloy (`.als`) | Finds the smallest instance of a set of relations that meets or breaks a fact, with time in version 6 | Java |

## 2. Install

1. A JDK, version 17 or later. Any OpenJDK build works, such as Eclipse Temurin (`brew install --cask temurin` on macOS, or the package from adoptium.net) or the system's `openjdk` package.
2. A tools folder outside the project, named in `MODEL_TOOLS`, such as `export MODEL_TOOLS="$HOME/.cache/model-tools"`. Nothing goes in the project: a check is no reason to change its dependencies.
3. Quint, into that folder: `npm install --prefix "$MODEL_TOOLS" @informalsystems/quint`, then run it as `"$MODEL_TOOLS/node_modules/.bin/quint"`. Below, `quint` means that path.
4. Into the same folder:
   - `tla2tools.jar`, from https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar
   - `org.alloytools.alloy.dist.jar`, from https://github.com/AlloyTools/org.alloytools.alloy/releases/latest/download/org.alloytools.alloy.dist.jar

Apalache needs no step: the first `quint verify` downloads it into `~/.quint`.

## 3. Check

Set `MODEL_TOOLS` first, by default `$HOME/.cache/model-tools`, and look there before you install anything: a JDK unpacked under `$MODEL_TOOLS/jdk` (on macOS its `java` is at `jdk/Contents/Home/bin/java`) and Quint at `$MODEL_TOOLS/node_modules/.bin/quint` count as installed even when they are not on PATH, and so does Apalache under `~/.quint`. Put that `java` first on PATH, or call it by its path, for the commands below.

| Run | A pass prints |
|---|---|
| `java -version` | A version of 17 or later |
| `quint --version` | A version, such as `0.35.0` |
| `java -cp "$MODEL_TOOLS/tla2tools.jar" tlc2.TLC -version 2>&1 \| head -1` | `TLC2 Version …` |
| `java -jar "$MODEL_TOOLS/org.alloytools.alloy.dist.jar" version` | A version of 6 or later, such as `6.2.0` |
| `quint verify <any model>.qnt --max-steps=1` | No `Unable to locate a Java Runtime`: Apalache is ready |

## 4. Run

| Checker | Run | Pass | Fail |
|---|---|---|---|
| Quint, simulation | `quint run <model>.qnt --invariant=<rule> --max-samples=10000` | `[ok] No violation found` | `An example execution:` then the trace, and `[violation] Found an issue` |
| Quint with Apalache | `quint verify <model>.qnt --invariant=<rule> --max-steps=10` | `[ok] No violation found` | `error: found a counterexample` and the trace |
| TLC | `java -cp "$MODEL_TOOLS/tla2tools.jar" tlc2.TLC -deadlock -metadir "$MODEL_TOOLS/tlc-states" -config <Model>.cfg <Model>.tla` | `Model checking completed. No error has been found.` | `Error: Invariant <rule> is violated.` then the states |
| Alloy 6 | `java -jar "$MODEL_TOOLS/org.alloytools.alloy.dist.jar" exec -f <model>.als` | Each `check` line ends `UNSAT` (no counterexample); each `run` that must have an instance ends `SAT` | A `check` ends `SAT` (a counterexample); a `run` ends `UNSAT` (the rule can never hold) |

Give several invariants to Quint as `--invariants <a> <b>`; list several in a TLC `.cfg` as one `INVARIANT` line each.
`--max-steps` and `--max-samples` are the bound: a pass holds for runs up to it. Name the bound when you tell the Human it holds.

## 5. Pitfalls

- **Quint's default simulator** is downloaded from GitHub on the first `quint run`. With no network, add `--backend=typescript`.
- **Reserved names:** Quint refuses a name it uses itself, such as `fail` for an action or `to` for a parameter (`QNT101`). A helper `var` the steps do not all assign gives `QNT200`: assign it in every action, or drop it.
- **Apalache types:** each TLA+ variable needs a type comment, such as `\* @type: Str;`. A model written in Quint gets its types for free.
- **Temp folders:** Alloy and Java write to the system temp folder; where that is not allowed, set `JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=<a writable folder>`. Apalache's launch script `apalache-mc`, which `quint verify` calls, runs `mktemp -d -t`, which on macOS ignores both `TMPDIR` and that option. When `quint verify` fails with `mkdtemp failed`, compile and run the jar yourself:
  ```
  quint compile --target=json <model>.qnt > <model>.qnt.json
  java -Djava.io.tmpdir="$MODEL_TOOLS/tmp" -jar ~/.quint/apalache-dist-*/apalache/lib/apalache.jar check --init=init --next=step --inv=<rule> --length=10 <model>.qnt.json
  ```
  The file must end `.qnt.json`, or Apalache reads it as its own format and fails with `Error parsing file`. It prints `The outcome is: NoError` for a pass and `The outcome is: Error` for a fail, with the trace under `_apalache-out/`.
- **TLC deadlock and state files:** a final state such as done takes no step, which TLC reports as a deadlock: pass `-deadlock`. TLC writes its `states/` folder beside the model unless `-metadir` names another.
- **Output folders:** TLC writes `states/` and Quint writes `_apalache-out/` beside the model; keep both out of git.
