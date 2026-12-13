---
name: tmb-rules-check
description: Checks the rules stated in the project's docs, prompts and skills for contradictions, gaps, rules that can never hold, stale Planned marks and drift from the code and the Human's decisions - either one rule or page with model checkers (Quint with Apalache, TLA+ with TLC, Alloy 6), or a full audit of every page with a coverage gate - and shows each problem to the Human as a short story with one question. Use when the user says "check the docs for contradictions", "audit the docs", "are the docs consistent", "does the design still hold", "the docs have drifted", "model the lifecycle" or "verify the design", or when a design doc changed a rule that a model covers. Covers choosing a mode, the key vocabulary, the rules_scan and rules_merge tools, a few judgment agents, model checking, a report-only run, asking the Human and keeping the models as checks. Do NOT use for writing or fixing a doc (use tmb-docs instead) or for a failing check or review of code (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Checking the rules in docs, prompts and skills

The design docs are where the Human and the planner agree, and code follows them, but nothing derives them: they drift from what the Human means, from the code and from themselves. This skill finds that drift. A model checker proves the hard cases: it tries every way the stated rules can play out and answers "holds" or with a counterexample. Most findings, though, sit in plain text - an "only" that another page breaks, a retired name, a Planned mark on built code - and only reading every line finds them. A check that did not read a page has not checked it; a claim two agents judge is paid for twice.

## Instructions

### Phase 1: Before you check

#### Step 1: Choose the mode
| The Human asks | Mode |
|---|---|
| About one rule, lifecycle or page ("model the review states") | Focused: Phase 2 |
| About the docs as a whole ("audit the docs", "are the docs consistent") | Audit: Phase 3, which uses Phase 2 inside its lenses |

Either mode is **report-only** when the Human asks for a report, or tmb's tools are not loaded: every finding goes to a report file (Step 12) and nothing is recorded or asked. Read-only tool calls (`doc`, `issue_search`, `issue_get`, the code graph) still run.
Write down the commit you check (`git rev-parse HEAD`): each finding cites lines at that commit.

#### Step 2: Check the toolchain
Read `references/toolchain.md` and run its "Check" commands. A pass prints a version for Java, Quint, Apalache, TLC and Alloy.
A missing one: install it into the tools folder as that page says, never into the project, then check again. When you cannot install it, say which checker is missing: a focused check stops; an audit goes on and marks its formal runs incomplete in the report.

#### Step 3: Find the design docs and the decisions behind them
Call MCP tool: `doc`
Parameters: action `list`
Wait for: each design doc's location and purpose.
Read the docs folder and README too: a page that states rules is in scope whether or not it is recorded. Prompts and skills are in scope for an audit: they state who does what in which order.
For each subject, find the decisions it rests on:
Call MCP tool: `issue_search`
Parameters: query (the subject in a few words)
Wait for: the issues; read each with `issue_get`. The newest decision is in force and beats an older doc line. Checking an older commit: count only the decisions made on or before its date.

### Phase 2: A focused check

#### Step 4: Pick the rules and a checker for each
Model only a rule a reader could get wrong and a check could break, 1-5 rules per run. Take each rule through this table, top row first:

| The rule is about | Checker |
|---|---|
| States and the steps between them: a lifecycle, a gate, an order of steps | Quint: `quint run`, then Apalache |
| Many actors at once, or something that must happen eventually | TLA+ with TLC |
| Who may do what, what belongs to what, what must never overlap | Alloy 6 |
| A count, a list or a term two pages must state alike | No model: the text lenses (`references/audit.md`) |
| A goal, a reason, a trade-off | No model: ask the Human |

#### Step 5: Write each model
Read `references/models.md` for each checker's template. Work in a scratch folder outside the project. Each model holds one comment per rule citing its page, heading and decision; only the states and steps the docs describe; each rule as an invariant or assertion named for what it says, such as `doneIsFinal`. Model each page's version of a rule as its own predicate, so Step 7 can tell which pages disagree.
A step the docs do not mention is a gap, not a guess.

#### Step 6: Run the checkers
Run the commands in `references/toolchain.md`, "Run". A parse or type error is your model's fault: fix it and run again. A pass holds only up to the bound you gave: name it.

#### Step 7: Read each result
| The result | Fault | Finding |
|---|---|---|
| A trace takes a step the docs forbid elsewhere | Your model | None: add the rule, run again |
| A trace breaks a rule by following two pages | The docs | Contradiction |
| A trace ends where no step is allowed and the page says work goes on | The docs | Dead end |
| A trace uses a step the docs never decide | The docs | Gap |
| Alloy: no instance | Run each page's predicates alone | Each alone has an instance but not together: a contradiction between those pages. None alone: the rule can never hold |

Stop after three rounds of model fixes on one rule: quote the rule and report it too vague to model.

### Phase 3: A full audit

You are the orchestrator. `rules_scan` reads every line and `rules_merge` joins the findings; about 6 judgment agents compare claims, each claim held by exactly one of them. You alone write the vocabulary, the loads and the report.

#### Step 8: Write the key vocabulary and scan
Read `references/audit.md`, sections 1-3. Build the key vocabulary from the code at the commit you check: every tool, state, role and action, setting, hook, gate, set, term and situation, with every alias a page uses and every retired name. Put it in a scratch commit as section 2 says: the project never changes.
Call MCP tool: `rules_scan`
Parameters: commit (the scratch commit), vocabulary `rules-vocabulary.md`, out (a scratch folder)
Wait for: the summary; `linesInScope` must equal `linesWritten`. When many claims are untabled, add keys or aliases and scan again, as section 3 says.
When the commit you check is not the one tmb's code graph indexes, check code claims by reading that commit's source; else use `code_graph_find` and `code_graph_symbol`.

#### Step 9: Split the claims into loads
Follow `references/audit.md`, section 4: about 6 loads of about 1,000 claims, each table and each page in exactly one load, written to `loads.md`. Never one agent per lens or per chunk: two agents holding one claim judge it twice.

#### Step 10: Judge each load
Where the host can start subagents, start one agent per load at once, each with the brief in section 5; else judge the loads yourself in turn. Each writes its findings to its own file in the out folder and returns its counts: a load is done when every table row is compared and every page read. A load that ran out of room is split and only its unfinished half runs again.

#### Step 11: Merge, verify and pass the coverage gate
Call MCP tool: `rules_merge`
Parameters: out (the scan's out folder)
Wait for: the merge summary; `everyIdOnce` must be true.
Re-read each item's lines at the checked commit, drop one that does not hold with the reason, and sort each into fix or question (section 6). The gate: every line scanned, every table and page in one load, every load done, every id merged. A gap anywhere: say the audit is incomplete, name what was not covered, and report it as partial, never as a result.

### Phase 4: With the Human

#### Step 12: Sort and record the findings
Sort each finding: a **fix** has one reading the code or a decision already proves (a Planned mark on built code, a retired name, a broken count); a **question** has two defensible readings.
Report-only: write the report file from the template in `references/audit.md`, section 7, with each fix, each question with its options, and the coverage counts. Stop there.
Otherwise, for each question:
Call MCP tool: `issue_create`
Parameters: title (what the docs disagree on, in the Human's terms), type `bug`, body (the story, the quoted lines with their pages, the model and its command if any)
Wait for: the issue's id.
The fixes go in one issue, as a list.
Write each story as Given / When / Then in the docs' own words, never the checker's syntax: "Given a task in review. When the Human abandons it. Then it is abandoned; but the permissions page gives abandon to the planner alone."

#### Step 13: Ask the Human
Give the context, then 2-4 options per question, each naming the page it changes. Batch the questions on one subject; ask once and wait; never repeat an unanswered question.
Call MCP tool: `issue_note`
Parameters: issue_id, kind `decision`, body (the Human's answer, quoted, and the date)
Wait for: the decision recorded. The fix is then a docs task: tmb-planning, then tmb-docs.

### Phase 5: Keep them checked

#### Step 14: Commit the models as checks
A model the Human has settled goes under `docs/models/` with the doc fix it proves, in a `code` task (tmb-planning), its command among the task's checks. To run them at every close, ask the Human; on their yes:
Call MCP tool: `settings_get`
Wait for: the current checks.
Call MCP tool: `settings_set`
Parameters: checks (the current list plus each model's command; it replaces the list)
Wait for: the new list.

#### Step 15: When a modeled doc changes
Each model's citing lines name its pages. When a docs task changes one, run Phase 2 for that model before the task closes. A model whose page or heading is gone is stale: change it with the doc, or retire it with the Human's yes.

## Examples

Example 1: a focused contradiction
User says: "Check the task lifecycle docs for contradictions."
Actions: Step 3 finds the tasks and permissions pages; a Quint model with `onlyPlannerAbandons`; `quint run` finds a task in review abandoned by the Human; `issue_create` with the story and one question.
Result: one issue, one decision, then a docs task for the page that loses.

Example 2: a full audit, report-only
User says: "Audit all the docs and give me a report; don't file anything."
Actions: the vocabulary holds 300 keys; `rules_scan` reads 40 pages and 6,000 lines and reports 20 mechanical findings; six agents judge six loads; `rules_merge` joins 70 findings into 50 items with every id once; Step 11 drops two items that did not hold.
Result: a report file with 34 fixes, 14 questions with options, and coverage counts showing every line scanned and every claim judged once.

Example 3: an audit that could not finish
User says: "Audit the docs."
Actions: Java cannot be installed, so the formal runs inside the state-machine and permission lenses cannot run; the text lenses run in full.
Result: the report is marked partial, naming those two lenses' model runs as not done.

## Troubleshooting

Error: `Unable to locate a Java Runtime`
Cause: no JDK; Apalache, TLC and Alloy run on Java.
Solution: install one as `references/toolchain.md` says, or report the formal lenses incomplete.

Error: `QNT101` on a name such as `fail` or `to`
Cause: Quint reserves built-in names.
Solution: rename it, such as `reviewFail` or `target`.

Error: `mktemp: mkdtemp failed` or `Could not create temp directory`
Cause: Apalache's launch script runs `mktemp -d -t`, which on macOS ignores `TMPDIR`.
Solution: compile with `quint compile --target=json` into a `.qnt.json` file and run Apalache's jar on it, as `references/toolchain.md`, "Pitfalls", says.

Error: TLC reports `Deadlock reached` on a final state
Cause: a final state such as done takes no step.
Solution: run TLC with `-deadlock`.

Error: `rules_scan` refuses with `maps to two keys`
Cause: one alias or retired name sits on two rows of the vocabulary.
Solution: keep it on the row it names, make a new scratch commit and scan again.

Error: `rules_merge` refuses a row, naming its file and line
Cause: a judgment agent wrote a row missing a field, or an id another row has.
Solution: fix that row in its file, never drop it, and merge again.

Error: a load reports a table or page it could not finish
Cause: the load was too large for one context.
Solution: split the load and run only the unfinished half again.
