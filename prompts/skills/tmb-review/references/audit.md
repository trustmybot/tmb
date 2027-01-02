# A full audit: vocabulary, scan, batches, merge and the report

Read this in Steps 10-14. Two tools do the work that needs no judgment: `rules_scan` reads every line once and writes each claim into exactly one table by what it is about, and `rules_merge` joins the agents' findings without losing one. The judgment agents only compare. A finding is missed far more often because two lines about one thing were labelled differently, or a finding was dropped in the merge, than because a line went unread: the vocabulary and the merge gate matter most.

Copy this list into your working notes and tick each item as you finish it. An item you could not finish makes the audit partial.

```markdown
- [ ] Commit written down, toolchain checked, docs and decisions found (Steps 4-5)
- [ ] Every line scanned: `linesInScope` equals `linesWritten` (Step 10)
- [ ] Every table and page in exactly one batch (Step 11)
- [ ] Every batch done (Step 12)
- [ ] Merged, each finding re-read at the commit, the gate passed (Step 13)
- [ ] Findings sorted and recorded, or reported (Step 14)
```

## Contents

1. The key vocabulary
2. The scratch commit
3. The scan and its gate
4. Batches
5. The judgment brief and the lenses
6. The merge and its gate
7. The report

## 1. The key vocabulary

A key names one thing the docs and the code both talk about. Start from the page the project commits, `docs/models/vocabulary.md`, when it has one. With none, or to add keys, build the list from the code at the commit you check, before anything else, as a markdown table in your scratch folder, `rules-vocabulary.md`:

```
| key | aliases | retired |
|---|---|---|
| state:task.in_progress | in progress, `in_progress` | `open` |
| tool:task_close | `task_close`, closes the task | `close_task` |
| role:planner | planner, bro | |
| sit:review-failed | review fails, failed review, a fail | |
```

| Key kind | Form | From |
|---|---|---|
| Tool | `tool:task_close` | The tool catalog or registry |
| State and lifecycle | `state:task.in_review`, `life:task` | The enums or state types |
| Actor and action | `role:planner`, `act:task.abandon` | The roles and the permission list |
| Setting | `setting:base_branch` | The settings schema |
| Hook, gate, command | `hook:session_start`, `gate:push`, `cmd:init` | The hook list, the gates, the CLI's commands |
| Set | `set:hooks`, `set:gates` | Every set a page counts or lists |
| Term | `term:feature-branch` | The glossary and each defined term |
| Situation | `sit:review-failed`, `sit:worktree-broken` | Each situation a role prompt, a skill or a flow page gives steps for |

Aliases are every way a page names the thing: the code name, the prose name, the plural. The two pages that call one thing differently only meet when an alias joins them, so spend the effort here. A retired name goes in the `retired` column of the key that replaced it: `rules_scan` then reports every page still using it. A term must map to one key only; the scan refuses one that maps to two.

## 2. The scratch commit

`rules_scan` reads the vocabulary at the commit it checks, and the project must not change for a check. When the committed vocabulary serves as it is, skip this section and scan the checked commit. Else make a commit no branch points to, holding the checked commit plus the vocabulary, dated as the checked commit so decisions stay pinned to it:

```
C=<the commit you check>
blob=$(git hash-object -w <scratch>/rules-vocabulary.md)
export GIT_INDEX_FILE=<scratch>/index
git read-tree "$C"
git update-index --add --cacheinfo "100644,$blob,rules-vocabulary.md"
tree=$(git write-tree)
unset GIT_INDEX_FILE
S=$(GIT_COMMITTER_DATE="$(git show -s --format=%cI "$C")" git commit-tree "$tree" -p "$C" -m "doc-review vocabulary")
```

`$S` is the commit you scan. Nothing in the working tree, the index or any branch changes. A changed vocabulary is a new `$S`.

## 3. The scan and its gate

Call MCP tool: `rules_scan`
Parameters: commit `$S`, vocabulary `rules-vocabulary.md`, out (a folder in your scratch area), paths (only when the user narrowed the scope)
Wait for: the summary. The out folder holds `lines.jsonl` (every non-blank line with its kinds and keys), `mechanical.jsonl` (the automated check findings, one per defect with all its sites), `tables/<key>.jsonl` (the claims of each key on two pages or more, each claim in one table), `decisions.jsonl` (the decisions on the cited issues, made by the commit's time) and `summary.json`.

The gate: `linesInScope` equals `linesWritten`. If not, stop: the audit cannot claim coverage.
Then read `claims.untabled` against `claims.total`. A large share untabled means the vocabulary misses keys: look at the most frequent backticked words in untabled rows, add keys or aliases, make a new `$S` and scan again. Stop when another round tables fewer than about 50 more claims.
The automated check findings need no agent: they go to the merge as they are.

## 4. Batches

Split the work into at most 4 batches (fewer for a small project), along the code graph's areas where the project has them, so the pages and tables of parts that talk about each other sit with one agent. Tell the user the number before you start an agent. Each table and each page goes to exactly one batch; merge the rows below until at most 4 remain:

| Batch | Holds |
|---|---|
| Decisions and Planned | `decisions.jsonl`, and every row of `lines.jsonl` of kind `planned` or `issue` |
| Lifecycles and permissions | Every `life:`, `state:`, `act:` and `role:` table: the formal runs live here |
| Prompts and situations | Every `sit:` table, and every page under the prompts and skills folders |
| The rest, by key group | The remaining tables grouped by key kind (`tool:` with `setting:` and `cmd:`; `set:` with `term:`), split where a group passes about 1,000 rows |
| Pages | Every page not yet in a batch, whole, in groups of about 1,500 lines, for the claims no table holds |

A table goes whole into one batch; never split a table. Write each batch as a list of its table files and page paths in `batches.md` with its claim and line counts. The gate: every table file and every page in scope is in exactly one batch.

## 5. The judgment brief and the lenses

Start one agent per batch, all at once, with this brief filled in:

> You judge batch <name> of a rules check at <commit>. Your claims: the tables <files> and the pages <paths>, read at <commit> with `git show <commit>:<path>`. You change no file but `<out>/findings/<batch>.jsonl`. For each table, compare every row with every other row of it and with the code at <commit> (<how to read the code>); a row's `also` names its other keys, which other batches hold. On each of your pages, read every line and judge the page against itself and against the code; claims that sit in a table elsewhere are not yours to compare. Run each lens below on your claims, and the formal run where its row says so, in <scratch>/models. Re-read every line you report at <commit>. Write one JSON line per finding: `{"id": "<batch>-<n>", "check": "<lens>", "kind": "fix" or "question", "sites": [{"page", "line"}], "keys": [...], "text": "<the finding in one or two sentences, quoting each line, then the fix or the options>"}`. Every site that the finding rests on goes in `sites`. Return, as text: for each table its row count and how many you compared; for each page its line count and that you read it; and anything you could not finish.

| # | Lens | Look for | Formal run |
|---|---|---|---|
| 1 | Who may do what | One table of actor × action from every page, prompt, skill and the code's permission list: a cell two sources fill differently; an action a flow needs that no one may take; a step a prompt gives a role that its permissions refuse | Alloy, each source's rows as its own predicate |
| 2 | State machines | Every diagram edge, table row and prose step against every transition in the code: a step with no edge; an edge with no cause; a state list that leaves out a reachable state; a dead end a page says goes on | Quint `quint run` and Apalache, one model per lifecycle; TLC for many actors |
| 3 | Absolutes | For each only, never, every, all or alone: every other claim on its keys and the code. One exception anywhere is a finding unless the same line or section states it | None |
| 4 | Counts and lists | Each number or list of one set across pages, tables, diagrams, overviews and the code (the scan already checked a count against its own list) | None |
| 5 | Terms | A term with two meanings; a term used and never defined; "exactly one" here and optional there (the scan already reports retired names) | None |
| 6 | Planned and built | The code built a Planned thing; something described as built that the code lacks (the scan already reports a mark on a closed issue) | None |
| 7 | Docs vs code and the outside world | Names, parameters, refusal texts, defaults and counts against the code; a claim about another system against its own docs | None |
| 8 | Prompts and situations | Per situation, one table: who acts, where, in which state, which tool, from which pages (role prompt, each skill, the flow page). Two rows giving different steps; a step a tool refuses; each "use X instead" followed both ways for a loop; two skills claiming one request | None |
| 9 | Decisions | Each subject's decisions in force against every claim on its keys; a later decision that conflicts with an earlier one without saying it replaces it is a question, never settled by date | None |
| 10 | Page rules | The rules the docs set for themselves, each page against them; a generated page against its generator | None |
| 11 | Branches and gaps | Each decision table, flowchart and "when X" covers every case of its input; each refusal says what to do instead | Quint, when the branches form states |
| 12 | Examples and scenarios | Each example against the rule it illustrates; each documented flow walked over time | Quint, when the walk is a sequence of states |

The gate: each batch's reply counts every table row compared and every page read. A batch that ran out of room is split in two and only the unfinished half runs again.

## 6. The merge and its gate

Call MCP tool: `rules_merge`
Parameters: out (the scan's out folder)
Wait for: the merge summary. `items.jsonl` holds one item per group of findings that share a site, each keeping every finding whole.

The gate: `everyIdOnce` is true. A refused row names its file and line: fix the row, never drop it, and merge again.
Then re-read each item's sites at the checked commit, yourself or with one agent per about 60 items. Drop an item that does not hold, saying why; split an item whose findings are about different things; sort each into fix or question.

## 7. The report

Report from the merged items in the response. Write the report to a file when authorized.

```
# Rules check: <scope> at <commit>
Mode: audit, report-only. Coverage: <pages> pages, <lines in scope> of <lines> lines, <claims> claims in <tables> tables and <n> batches, every row compared (or: PARTIAL - <what was not covered>).
Findings: <automated> from the scan, <judged> from the batches, <items> items after the merge, <d> dropped on re-reading, <k> in this report.

## Fixes (<n>)
| # | Check | Finding | Lines | Fix |

## Questions (<n>)
### <n>. <what the docs disagree on>
Given … When … Then …
- "<quoted line>" (page:line)
- "<quoted line>" (page:line)
Options: 1. <option> (changes <page>) 2. <option> (changes <page>)

## Dropped
<each dropped item with why>

## Coverage
<the scan summary's counts, batches.md, each batch's compared counts, the merge summary>

## Tool notes
<each checker's version, each command that failed and what ran instead>
```

A fix the code proves and a fix that needs a code change are both fixes; say which. A decision that an outside fact has since overtaken is a question.
