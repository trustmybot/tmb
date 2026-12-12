# A full audit: inventory, readers, lenses and the report

Read this in Steps 8-12. An audit is only as good as its coverage: every line read once by a reader, every claim checked by every lens that applies. The ledger is the proof.

## Contents

1. Inventory
2. The ledger
3. The reader brief and the claims file
4. The lenses
5. The report

## 1. Inventory

In scope, unless the Human narrows it: the design docs, the README, the usage reference, the contributing pages, and every prompt, role and skill file. List them with their line counts from the commit you check:

```
git ls-files 'docs/**/*.md' 'README.md' 'prompts/**/*.md' | xargs wc -l
```

Adjust the patterns to the project's own folders (Step 3 found them). Generated pages are in scope: a hand edit there, or a generator that writes a wrong fact, is a finding.
Split each page into chunks of at most 250 lines, cut at a heading where one is near.

## 2. The ledger

One file, `ledger.md`, in your scratch folder:

```
commit: 3f2a9c1
| page | lines | chunk | reader | claims | status |
| docs/orders.md | 1-250 | 1 | reader-3 | 41 | read |
| docs/orders.md | 251-338 | 2 | reader-3 | 17 | read |

| lens | claims checked | formal runs | findings | status |
| 1 Who may do what | 64 | alloy permissions.als: 2 runs | 5 | done |
```

The gate in Step 11 passes only when the inventory's page count equals the ledger's, every chunk says `read`, and every lens says `done`. A lens that could not run its model says `partial` and why.

## 3. The reader brief and the claims file

Give each reader this brief, with its chunks filled in:

> Read every line of these chunks: <page lines-lines, …>. You only read and extract; you change no file but the claims file. For each statement that someone could act on or check, append one line to <claims file>, as JSON: `{"page", "line", "kind", "subject", "text"}`, where `text` quotes the statement exactly and `kind` is one of: `permission` (who may or does what), `state` (a state, a step between states, a diagram edge), `absolute` (only, never, every, all, nothing, no, final, always, exactly), `count` (a number of things, or a list of a set), `term` (a definition, or a rename), `planned` (a Planned or not-built mark, with its issue), `default` (what holds when nothing is set), `routing` (one skill, role or page sending work to another), `example` (an example or edge case, with the rule it illustrates), `promise` (what the user is told they get). A statement of several kinds gets one line per kind. Also note any line in your chunks that contradicts another line in your chunks. Report the chunks you finished and the count of claims for each; say plainly if you could not finish one.

Readers do not judge across pages: the lenses do, over all the claims at once.

## 4. The lenses

Run every lens. Each starts from the claims of its kinds, groups them by `subject`, and re-reads the lines before it reports. "The code" means the code graph first (`graph_find`, `graph_symbol`), the file only to settle what it cannot.

| # | Lens | Kinds | Look for | Formal run |
|---|---|---|---|---|
| 1 | Who may do what | permission, routing | Build one table of actor × action from every page, prompt and the code's permission list. A cell two sources fill differently; an action no one may take that a flow needs; a step a role's prompt tells it to take that its permissions refuse | Alloy, each source's rows as its own predicate |
| 2 | State machines | state | Per lifecycle: every diagram edge, every prose step, every transition in the code. A prose step with no edge; an edge with no cause in prose; a state list ("a task is X, Y or Z") that leaves out a reachable state; a state with no way out that the prose says goes on | Quint `quint run` and Apalache; TLC for many actors |
| 3 | Absolutes | absolute | For each only, never, every, nothing, final, exactly: search all claims on the same subject for one exception. One exception anywhere, the code included, is a finding | None |
| 4 | Counts, lists and pictures | count | Each number or list of the same set across pages, tables and diagrams, and in the code. Two pages listing the same set differently; a summary that drops an item; a chart that says what its text does not | None |
| 5 | Terms | term | A term with two meanings across pages; a retired name still in use; a term used but never defined; "exactly one" on one page and optional on another | None |
| 6 | Planned and built | planned | Each Planned mark: the code built it (stale mark), or its issue is closed (stale link). Each thing described as built: the code has it, else drift | None |
| 7 | Docs vs code and the outside world | all | Each claim naming a tool, refusal, setting, default, file or count: the code says the same. Each claim about another system (a host, a forge, a package manager): its own docs say the same | None |
| 8 | Skills and prompts | routing, permission | Each skill step's tool exists and takes those parameters; a step the tool refuses; skill A sends a case to B and B sends it back; two skills claim the same request; a role prompt, a skill and a flow page give one situation different steps | None |
| 9 | Decisions | all | Each subject's newest decision (Step 3) against every page on that subject | None |
| 10 | Page rules | all | Rules the docs set for themselves (a design page names no functions, a generated page is not edited by hand, one fact in one place): each page against them | None |
| 11 | Branches and gaps | state, permission, default | Each decision table, flowchart and "when X" covers every case of its input; each step the Human alone takes says how they take it; each refusal says what to do instead | Quint, when the branches form states |
| 12 | Examples and scenarios | example, promise | Each example and edge case against the rule it illustrates; each documented flow walked over time (a release after a stable tag, an upgrade with work open, a second run of setup) to see it still holds at every step | Quint, when the walk is a sequence of states |

Each finding: the lens, the kind (contradiction, gap, dead end, never holds, term used two ways, stale Planned, drift), each line it rests on as `page:line` quoted, and whether it is a fix or a question (Step 12).

## 5. The report

```
# Design check: <scope> at <commit>
Mode: audit, report-only. Coverage: <pages> pages, <chunks> chunks read, <lenses>/12 lenses done (or: PARTIAL - <what was not covered>).

## Fixes (<n>)
| # | Lens | Kind | Finding | Lines | Fix |

## Questions (<n>)
### <n>. <what the docs disagree on>
Given … When … Then …
- "<quoted line>" (page:line)
- "<quoted line>" (page:line)
Options: 1. <option> (changes <page>) 2. <option> (changes <page>)

## Ledger
<the ledger>

## Tool notes
<each checker's version, each command that failed and what ran instead>
```
