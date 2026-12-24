---
name: tmb-doc-review
description: Reviews the project's docs, prompts and skills for retired names, dead paths, wrong counts, contradictions, gaps and drift from the code and the Human's decisions, at the smallest size that fits - the lines one task changed, one rule with model checkers (Quint, TLA+, Alloy 6), or every page when the Human asks for an audit. Use when task_close is refused with "the doc review finds defects", or when the user says "check the docs for contradictions", "audit the docs", "are the docs consistent", "the docs have drifted", "model the lifecycle" or "verify the design". Covers fixing a refused close, the key vocabulary, the rules_scan and rules_merge tools, model checking, a report-only run and asking the Human. Do NOT use for whether a design meets the goal, its feasibility, alternatives or cost (use tmb-system-review instead), for writing or fixing a doc (use tmb-docs instead) or for a close refused on a check, a conflict or a review of code (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Reviewing docs, prompts and skills

The design docs are where the Human and the planner agree, and code follows them, but nothing derives them: they drift from what the Human means, from the code and from themselves. This skill finds that drift. A model checker proves the hard cases: it tries every way the stated rules can play out and answers "holds" or with a counterexample. Most findings, though, sit in plain text - an "only" that another page breaks, a retired name, a Planned mark on built code - and only reading every line finds them. A check that did not read a page has not checked it; a claim two agents judge is paid for twice.

Most of that reading needs no model: tmb's scan finds the mechanical defects, and `task_close` runs it on each change. So pick the smallest scope that answers the question; only a full audit starts agents.

This skill judges the written contract: whether it is accurate against the code, consistent with itself and the Human's decisions, and complete. Dead paths, retired names, wrong counts, stale examples, missing definitions, undocumented transitions, contradictory obligations, and whether a page describes a command, interface or benchmark as it really is. Whether the design would meet the Human's goal, its failure modes, feasibility, alternatives, cost, or whether a benchmark measures the right thing belong to tmb-system-review. When a finding raises such a concern, report it with the lines it rests on and recommend a system review; never widen this review into one.

## Instructions

Once Step 1 has picked the scope, copy its list into your working notes and tick each item as you finish it; one you could not finish goes in your report, with why. An audit's list is in `references/audit.md`; a refusal is its own.

```markdown
A branch's changed rules (Phase 3)
- [ ] Each changed claim listed
- [ ] For each: other pages that state it and its decisions read
- [ ] Each judged: contradiction, gap or drift; new or on the base

A focused check (Phases 4 and 5)
- [ ] Commit written down; docs and decisions found (Step 5)
- [ ] Each rule named, with its checker or none (Step 6)
- [ ] Each model run, its result read (Steps 7-9)
- [ ] Findings sorted and recorded, or reported (Step 14)
```

### Phase 1: Choose the scope

#### Step 1: Match the scope to what was asked
Take the first row that fits:

| What happened | Scope | Agents it starts |
|---|---|---|
| `task_close` was refused with "the doc review finds defects" | The change: Phase 2 | None |
| The Human asks about one rule, lifecycle or page ("model the review states") | Focused: Phases 4 and 5 | None |
| A deep review, before its reviewer starts | The rules the branch changed, by the planner: Step 3 on every page that states one, changed or not; no model checker | None |
| The Human asks for the docs as a whole ("audit the docs", "are the docs consistent") | Audit: Phases 4 and 6 | Up to 4 |

Never start an audit on your own: it reads every page with agents, and the close and the review's brief already cover each change as it lands (Phase 3).
A focused check or an audit is **report-only** when the Human asks for a report, or tmb's tools are not loaded: every finding goes to a report file (Step 14) and nothing is recorded or asked. Read-only tool calls (`doc`, `issue_search`, `issue_get`, the code graph) still run.

### Phase 2: A refused close

#### Step 2: Fix each line the refusal names
`task_close` reviews only the doc lines the task added or changed, before it runs the checks. The refusal lists each finding as `type: subject at page:line`. Whoever owns the task fixes it: the worker for a code task, you for a docs task.

| Type | It means | Fix |
|---|---|---|
| `retired_name` | The line uses a name the vocabulary lists as retired | Use the current name. A line that explains the rename is not reported |
| `missing_path` | A path or link on the line leads to no file at the commit | Correct the path, or drop it |
| `unknown_tool` | A tool-call step names a tool tmb does not have; tmb's own repo also counts the tools its commit defines | Take the name from the tool list; a retired tool's name goes in the vocabulary |
| `planned_closed_issue` | The line marks as planned an issue that is closed | Say what shipped, or name the open issue |
| `count_mismatch` | The line says a number and the list or table under it holds another | Count again and correct the one that is wrong |

A line that is right as written keeps the finding out with a comment on that line, naming the type: `<!-- doc-review-ignore: missing_path -->`. Use it only when you can say why the line is right; a wrong rule in the scan is a defect to report (tmb-feedback), never a reason to mark many lines.
A task that renames a thing adds the old name to the retired column of the vocabulary (`docs/models/vocabulary.md` where the project commits one) in the same commit.
Commit, then call `task_close` again.

### Phase 3: A feature branch's review

The reviewer runs this phase when the review range changes a doc, prompt or skill page; in a deep review the planner runs it first, on the rules the branch changed. The brief already carries the scan's findings for the range, so run no scan, model checker or agent.

#### Step 3: Judge each changed claim
For each claim a changed line makes:
1. Find the other pages that state the same fact.
   Call MCP tool: `code_graph_find`
   Parameters: query (the claim's key terms)
   Wait for: the pages and symbols that hold them
2. Read the decisions on each issue the line or its task cites.
   Call MCP tool: `issue_get`
   Parameters: id
   Wait for: the issue's decisions, the newest one in force
3. Judge three things: whether another page now says otherwise (a contradiction), whether a rule the change adds leaves a case unsaid that a reader meets (a gap), and whether the line departs from a decision (drift).

A contradiction, gap or drift that this range introduced is blocking. One already on the base is a note. Example: the range changes a skill to say a close "rebases first", and the architecture page still says "checks run before the rebase". Both pages state the order, so this is a blocking contradiction.

### Phase 4: Before a model check or an audit

Write down the commit you check (`git rev-parse HEAD`): each finding cites lines at that commit.

#### Step 4: Check the toolchain, when a checker runs
Only an audit, or a focused check where Step 6 picks a checker, needs it; a question the text lenses answer installs nothing. Read `references/toolchain.md` and run its "Check" commands. A pass prints a version for Java, Quint, Apalache, TLC and Alloy.
Look before you install: a checker is missing only when neither PATH nor the tools folder holds it. The tools folder is `$MODEL_TOOLS`, by default `$HOME/.cache/model-tools`; an earlier install may have put a JDK under its `jdk/` and Quint at `node_modules/.bin/quint`. Apalache lives apart from it, under `~/.quint`.
A missing one: install it into the tools folder as that page says, never into the project, then check again. When you cannot install it, say which checker is missing: a focused check stops its formal runs but still reports what reading found, each finding marked as not confirmed by a checker; an audit goes on and marks its formal runs incomplete in the report.

#### Step 5: Find the design docs and the decisions behind them
Call MCP tool: `doc`
Parameters: action `list`
Wait for: each design doc's location and purpose.
Read the docs folder and README too: a page that states rules is in scope whether or not it is recorded. Prompts and skills are in scope for an audit: they state who does what in which order.
For each subject, find the decisions it rests on:
Call MCP tool: `issue_search`
Parameters: query (the subject in a few words)
Wait for: the issues; read each with `issue_get`. A decision stays in force until a later decision says it replaces it, within the scope that one names; decisions on different scopes both stand. A later decision that conflicts with an earlier one without saying it replaces it is an unresolved conflict: a question for the Human (Step 14), never settled by date. A decision in force beats an older doc line. Checking an older commit: count only the decisions made on or before its date.

### Phase 5: A focused check

#### Step 6: Pick the rules and a checker for each
Model only a rule a reader could get wrong and a check could break, 1-5 rules per run. Take each rule through this table, top row first:

| The rule is about | Checker |
|---|---|
| States and the steps between them: a lifecycle, a gate, an order of steps | Quint: `quint run`, then Apalache |
| Many actors at once, or something that must happen eventually | TLA+ with TLC |
| Who may do what, what belongs to what, what must never overlap | Alloy 6 |
| A count, a list or a term two pages must state alike | No model: the text lenses (`references/audit.md`) |
| A goal, a reason, a trade-off | No model: ask the Human, or recommend tmb-system-review when the question is whether the design meets the goal |

A rule in one of the three checker rows gets its model and its run even when reading already shows it broken, unless its checker cannot be installed (Step 4): the checker's trace is the evidence the issue and the Human act on, and it finds the breaks reading misses.

#### Step 7: Write each model
Read `references/models.md` for each checker's template. Work in a scratch folder outside the project. Each model holds one comment per rule citing its page, heading and decision; only the states and steps the docs describe; each rule as an invariant or assertion named for what it says, such as `doneIsFinal`. Model each page's version of a rule as its own predicate, so Step 9 can tell which pages disagree.
A step the docs do not mention is a gap, not a guess.

#### Step 8: Run the checkers
Run the commands in `references/toolchain.md`, "Run". A parse or type error is your model's fault: fix it and run again. A pass holds only within the model and up to the bound you gave: name both. It says nothing about performance or a requirement the docs never state.
Your answer to the Human, whether the rules hold or break, names in that message the command you ran and its bound: the steps, samples or scope.

#### Step 9: Read each result
| The result | Fault | Finding |
|---|---|---|
| A trace takes a step the docs forbid elsewhere | Your model | None: add the rule, run again |
| A trace breaks a rule by following two pages | The docs | Contradiction |
| A trace ends where no step is allowed and the page says work goes on | The docs | Dead end |
| A trace uses a step the docs never decide | The docs | Gap |
| Alloy: no instance | Run each page's predicates alone | Each alone has an instance but not together: a contradiction between those pages. None alone: the rule can never hold |

Stop after three rounds of model fixes on one rule: quote the rule and report it too vague to model.

### Phase 6: A full audit

Only on the Human's ask. An audit that will record findings, or one the Human did not clearly ask for: before you start, tell the Human how many agents it will start (Step 11) and wait for their go. A report-only audit, or one whose request already asks for the audit and its report, does not stop to ask: it states the agent count in its report.
You are the orchestrator. `rules_scan` reads every line and `rules_merge` joins the findings; at most 4 judgment agents compare claims, each claim held by exactly one of them. You alone write the vocabulary, the loads and the report.

#### Step 10: Write the key vocabulary and scan
Read `references/audit.md`, sections 1-3. Start from the vocabulary the project commits (`docs/models/vocabulary.md`); with none, build it from the code at the commit you check: every tool, state, role and action, setting, hook, gate, set, term and situation, with every alias a page uses and every retired name. Keys you add for this audit go in a scratch commit as section 2 says: the project never changes during a check.
Call MCP tool: `rules_scan`
Parameters: commit (the checked commit, or the scratch commit when you added keys), vocabulary (the committed page, or `rules-vocabulary.md` in the scratch commit), out (a scratch folder)
Wait for: the summary; `linesInScope` must equal `linesWritten`. When many claims are untabled, add keys or aliases and scan again, as section 3 says.
When the commit you check is not the one tmb's code graph indexes, check code claims by reading that commit's source; else use `code_graph_find` and `code_graph_symbol`.

#### Step 11: Split the claims into loads
Follow `references/audit.md`, section 4: at most 4 loads, split along the code graph's areas (`code_graph_area_list`) so one agent holds the pages and tables of the parts that talk about each other, each table and each page in exactly one load, written to `loads.md`. Never one agent per lens or per chunk: two agents holding one claim judge it twice.

#### Step 12: Judge each load
Where the host can start subagents, start one agent per load at once, each with the brief in section 5; else judge the loads yourself in turn. Each writes its findings to its own file in the out folder and returns its counts: a load is done when every table row is compared and every page read. A load that ran out of room is split and only its unfinished half runs again.

#### Step 13: Merge, verify and pass the coverage gate
Call MCP tool: `rules_merge`
Parameters: out (the scan's out folder)
Wait for: the merge summary; `everyIdOnce` must be true.
Re-read each item's lines at the checked commit, drop one that does not hold with the reason, and sort each into fix or question (section 6). The gate: every line scanned, every table and page in one load, every load done, every id merged. A gap anywhere: say the audit is incomplete, name what was not covered, and report it as partial, never as a result.

### Phase 7: With the Human

#### Step 14: Sort and record the findings
Sort each finding: a **fix** has one reading the code or a decision already proves (a Planned mark on built code, a retired name, a broken count); a **question** has two defensible readings.
Report-only (defined at the top of this skill): write the report file from the template in `references/audit.md`, section 7, with each fix, each question with its options, and the coverage counts. Stop there.
When not report-only, record before you ask:
- An audit records each question as its own issue.
- A focused check records each contradiction or dead end it proved, with a checker's trace or the quoted lines; a gap or undecided point found in the same run goes in that issue. When every rule it modelled holds, it records nothing: it names what the page leaves undecided as questions in its answer, and records them only on the Human's yes.
Call MCP tool: `issue_create`
Parameters: title (what the docs disagree on, in the Human's terms), type `bug`, body (the story, the quoted lines with their pages, the model and its command if any)
Wait for: the issue's id.
The fixes go in one issue, as a list.
Write each story as Given / When / Then in the docs' own words, never the checker's syntax: "Given a task in review. When the Human abandons it. Then it is abandoned; but the permissions page gives abandon to the planner alone."

#### Step 15: Ask the Human
Ask with options only about an issue Step 14 recorded; open points a focused check named without recording stay named in its answer, not asked. Give the context, then 2-4 options per question, each naming the page it changes. Batch the questions on one subject; ask once and wait; never repeat an unanswered question.
Call MCP tool: `issue_note`
Parameters: issue_id, kind `decision`, body (the Human's answer in clean prose, and the date)
Wait for: the decision recorded. The fix is then a docs task: tmb-planning, then tmb-docs.

### Phase 8: Keep them checked

#### Step 16: Commit the models as checks
A model the Human has settled goes under `docs/models/` with the doc fix it proves, in a `code` task (tmb-planning), its command among the task's checks. To run them at every close, ask the Human; on their yes:
Call MCP tool: `settings_get`
Wait for: the current checks.
Call MCP tool: `settings_set`
Parameters: checks (the current list plus each model's command; it replaces the list)
Wait for: the new list.

#### Step 17: When a modeled doc changes
Each model's citing lines name its pages. When a docs task changes one, run Phase 5 for that model before the task closes. A model whose page or heading is gone is stale: change it with the doc, or retire it with the Human's yes.

## Examples

Example 1: a focused contradiction
User says: "Check the task lifecycle docs for contradictions."
Actions: Step 5 finds the tasks and permissions pages; a Quint model with `onlyPlannerAbandons`; `quint run` finds a task in review abandoned by the Human; `issue_create` with the story and one question.
Result: one issue, one decision, then a docs task for the page that loses.

Example 2: a full audit, report-only
User says: "Audit all the docs and give me a report; don't file anything."
Actions: the request already asks for the report, so the audit starts without asking; the committed vocabulary holds 300 keys; `rules_scan` reads 40 pages and 6,000 lines and reports 20 mechanical findings; four agents judge four loads; `rules_merge` joins 70 findings into 50 items with every id once; Step 13 drops two items that did not hold.
Result: a report file stating the four agents it started, with 34 fixes, 14 questions with options, and coverage counts showing every line scanned and every claim judged once.

Example 3: a refused close
User says: "The close says the doc review finds defects."
Actions: the refusal lists `retired_name: review_record at docs/guide.md:41`; the line gets the current name, `feature_review`; commit; `task_close` again. <!-- doc-review-ignore: retired_name -->
Result: the task closes, and no agent ran.

Example 4: an audit that could not finish
User says: "Audit the docs."
Actions: Java cannot be installed, so the formal runs inside the state-machine and permission lenses cannot run; the text lenses run in full.
Result: the report is marked partial, naming those two lenses' model runs as not done.

## Troubleshooting

Error: `task <id>'s change adds doc lines the doc review finds defects on, so it stays in progress: …`
Cause: a line the task added or changed holds a defect the scan finds.
Solution: Step 2: fix each line, or mark a line that is right with `<!-- doc-review-ignore: <type> -->`, then commit and close again.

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
