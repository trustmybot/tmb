# A full audit: keys, readers, lens shards and the report

Read this in Steps 8-12. An audit is only as good as its coverage: every line read once, every claim compared with every other claim on the same thing, every lead closed. The ledger is the proof. A finding is missed far more often because two lines on two pages never met than because a line went unread, so the keys and the shards matter as much as the reading.

## Contents

1. Key vocabulary
2. Inventory
3. The ledger
4. The reader brief and the claims files
5. The lenses and their shards
6. The lens brief
7. The report

## 1. Key vocabulary

A key names one thing the docs and the code both talk about. Build the list from the code at the commit you check, before any reading, and write it to `keys.md`:

| Key kind | Form | From |
|---|---|---|
| Tool | `tool:task_close` | The tool catalog or registry |
| State | `state:task.in_review`, and `life:task` for the lifecycle | The enums or state types |
| Actor and action | `role:planner`, `act:task.abandon` | The roles and the permission list |
| Setting | `setting:review_mode` | The settings schema |
| Hook, gate, command | `hook:session_start`, `gate:push`, `cmd:init` | The hook list, the gates, the CLI's commands |
| Set | `set:hooks`, `set:gates`, `set:refusals.task_close` | Every set a page counts or lists |
| Term | `term:feature-branch` | The glossary, and each term a reader defines |
| Page | `page:3_TASKS` | The inventory |
| Situation | `sit:review-failed`, `sit:worktree-broken` | Each situation a role prompt, a skill or a flow page gives steps for |

A reader may add a key it meets that is not on the list; mark it new. Retired names are keys too (`state:task.open`, retired), so a page still using one joins the claim that retired it.

## 2. Inventory

In scope, unless the Human narrows it: the design docs, the README, the usage reference, the contributing pages, and every prompt, role and skill file with its references. List them with their line counts at the commit:

```
git ls-files '*.md' | grep -v -e '/evals/' -e '^tests/' | xargs wc -l
```

Adjust the patterns to the project's own folders (Step 3 found them). A generated page is one whose header says so or that a script in the repo writes; it is in scope, and lens 10 checks it against its generator.
Split each page into chunks of at most 250 lines, cut at a heading where one is near.

## 3. The ledger

One file, `ledger.md`, in your scratch folder; only you write it:

```
commit: 3f2a9c1
## Chunks
| page | lines | chunk | reader | claims | status |
| docs/orders.md | 1-250 | 1 | reader-3 | 41 | read |
## Lens shards
| lens | shard (keys) | claims | compared | formal runs | findings | status |
| 2 States | life:order | 212 | 212 | quint order.qnt: 3 runs | 4 | done |
## Leads
| id | page:line | from | closed by | status |
| L17 | docs/orders.md:88 | reader-3 | F12 | closed |
| L18 | docs/api.md:40 | reader-5 | lens 3: the exception is stated on the same line | dismissed |
```

A shard is `done` only when `compared` equals `claims`. The gate in Step 11 passes only when the inventory's page count equals the chunks' pages, every chunk is `read`, every shard `done`, and every lead `closed` or `dismissed` with its reason. A shard that could not run its model says `partial` and why.

## 4. The reader brief and the claims files

Give each reader this brief, with its chunks, the key list and its own claims file filled in:

> Read every line of these chunks: <page lines-lines, …>. You change no file but <your claims file>. For each statement someone could act on or check, append one line, as JSON: `{"page", "line", "kinds", "keys", "text"}`. `text` quotes the statement exactly. `kinds` is one or more of: `permission` (who may or does what), `state` (a state, a step between states, a diagram edge, a table row saying what happens when), `absolute` (only, never, every, all, nothing, no, none, final, always, exactly, one, alone), `count` (a number of things, a list of a set, a summary or overview of a set), `term` (a definition, a rename, a retired name), `planned` (a Planned or not-built mark, with its issue), `default` (what holds when nothing is set), `routing` (one skill, role or page sending work to another, or "use X instead"), `step` (an instruction in a prompt or skill: do this, then that), `example` (an example or edge case, with the rule it illustrates), `promise` (what the user is told they get). `keys` names every key from <key list> the statement is about, at least one; add a new key, marked new, when none fits. A claim of several kinds or keys is one line with all of them. Then return, as text: the chunks you finished with the count of claims for each; any chunk you could not finish; and your leads, each line in your chunks that looks wrong, as `page:line` and one sentence.

Readers do not judge across pages: the lens shards do.

## 5. The lenses and their shards

Run every lens. Each takes the claims of its kinds and splits them into shards by key: one shard per key group, at most about 400 claims; a big key such as one lifecycle is its own shard, small keys share one. Within a shard, every claim is compared with every other claim on the same key, from every page and from the code. "The code" means `code_graph_find` and `code_graph_symbol` at the indexed commit, else the checked commit's source.

| # | Lens | Kinds | Shard by | Look for | Formal run |
|---|---|---|---|---|---|
| 1 | Who may do what | permission, routing, step | `act:` | One table of actor × action from every page, prompt, skill and the code's permission list. A cell two sources fill differently; an action a flow needs that no one may take; a step a prompt or skill gives a role that its permissions refuse | Alloy, each source's rows as its own predicate |
| 2 | State machines | state, step | `life:`, one shard per lifecycle | Every diagram edge, every table row of what happens when, every prose step, every transition in the code. A step with no edge; an edge with no cause; a table row whose result another page contradicts; a state list that leaves out a reachable state; a state with no way out that a page says goes on; a retired state still used | Quint `quint run` and Apalache, one model per lifecycle with every state the code has; TLC for many actors |
| 3 | Absolutes | absolute | The absolute's keys | For each absolute, every other claim on its keys, and the code: one exception anywhere is a finding, unless the same line or section states it | None |
| 4 | Counts, lists and summaries | count, promise | `set:` | Each number or list of one set, across pages, tables, diagrams, overviews and the code. Two lists that differ; a summary that drops an item; a count that does not match its own list | None |
| 5 | Terms | term, and every claim using a retired key | `term:`, and retired keys | A term with two meanings; a retired name in use; a term used and never defined; "exactly one" here and optional there | None |
| 6 | Planned and built | planned | Each mark | The code built it (stale mark); its issue is closed (stale link); something described as built that the code lacks | None |
| 7 | Docs vs code and the outside world | default, and every claim naming a tool, setting, command, refusal or file | `tool:`, `setting:`, `cmd:` | The code says the same: names, parameters, refusal texts, defaults, counts. A claim about another system (a host, a forge, a package manager) matches its own docs | None |
| 8 | Prompts and skills | every kind on prompt, role and skill pages, and routing anywhere | `sit:` | Per situation, one table: the role prompt's steps, each skill's steps, the flow page's steps. Two rows that give different steps; a step a tool refuses or a tool that does not exist; each "use X instead" followed both ways, A to B and B to A, for a loop; two skills claiming one request; a role prompt against itself | None |
| 9 | Decisions | all, by the subject's keys | The decision's keys | Each subject's newest decision (Step 3) against every claim on its keys | None |
| 10 | Page rules | all | `page:` | The rules the docs set for themselves (design pages name no functions, one fact in one place, numbering, chart size), each page against them; each generated page against its generator's output | None |
| 11 | Branches and gaps | state, permission, default, step | `life:`, `sit:` | Each decision table, flowchart and "when X" covers every case of its input; each step only the Human takes says how; each refusal says what to do instead | Quint, when the branches form states |
| 12 | Examples and scenarios | example, promise | The example's keys | Each example against the rule it illustrates; each documented flow walked over time (a release after a stable tag, an upgrade with work open, setup run twice) | Quint, when the walk is a sequence of states |

Every lead in the ledger goes to the shard holding its keys, which closes it with a finding or a reason.

## 6. The lens brief

Give each shard this brief, with its lens row, its keys and its claims filled in:

> You run lens <n>, <name>, over the claims below, all about <keys>. You change no file. Compare every claim with every other claim on the same key, and with the code at <commit> (<how to read the code>). Re-read each line you report at that commit. Run <formal run> where the lens row says so, in <scratch folder>/models. These leads are yours to close: <leads>. Return, as text: each finding as `{"lens", "kind", "summary", "lines": ["page:line \"quote\""], "fix_or_question", "fix" or "options"}`, where kind is contradiction, gap, dead end, never holds, term used two ways, stale Planned or drift; the number of claims you compared out of <n>; each lead with the finding that closes it or the reason it is not one; and anything you could not finish.

## 7. The report

Write it yourself from the merged findings. If you cannot write a file, return the report as your answer.

```
# Design check: <scope> at <commit>
Mode: audit, report-only. Coverage: <pages> pages, <chunks> chunks read, <shards> lens shards done, <leads> leads closed (or: PARTIAL - <what was not covered>).
Findings: <n> from the shards, <m> merged, <d> dropped on re-reading, <k> in this report.

## Fixes (<n>)
| # | Lens | Kind | Finding | Lines | Fix |

## Questions (<n>)
### <n>. <what the docs disagree on>
Given … When … Then …
- "<quoted line>" (page:line)
- "<quoted line>" (page:line)
Options: 1. <option> (changes <page>) 2. <option> (changes <page>)

## Dropped and merged
<each dropped finding with why; each merge with the ids>

## Ledger
<the ledger>

## Tool notes
<each checker's version, each command that failed and what ran instead>
```

A fix the code proves and a fix that needs a code change are both fixes; say which. A decision that an outside fact has since overtaken is a question.
