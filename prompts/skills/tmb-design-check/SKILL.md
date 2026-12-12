---
name: tmb-design-check
description: Checks the project's design docs for contradictions, rules that can never hold and gaps, by turning their rules into models that Quint with Apalache, TLA+ with TLC and Alloy 6 check, and shows each problem to the Human as a short story with one question. Use when the user says "check the docs for contradictions", "are the docs consistent", "does the design still hold", "the docs have drifted", "model the lifecycle" or "verify the design", or when a design doc changed a rule that a model covers. Covers choosing a checker per rule, writing a model that cites its doc, reading a counterexample, asking the Human to decide, and keeping the models as project checks. Do NOT use for writing or fixing a doc (use tmb-docs instead) or for a failing check or review of code (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Checking the design docs with model checkers

The design docs are where the Human and the planner agree, and code follows them, but nothing derives them: they drift from what the Human means, from the code and from themselves. A model checker catches the last kind. It takes the rules the docs state, tries every way they can play out, and answers with either "holds" or a counterexample, a short run of steps that breaks a rule. The Human reads that run as a story and decides; nobody has to read the whole doc.

All four checkers need Java 17 or later. Read `references/toolchain.md` in Step 1.

## Instructions

### Phase 1: Before you model

#### Step 1: Check the toolchain
Run each command in `references/toolchain.md`, "Check". A pass prints a version for Java, Quint, Apalache, TLC and Alloy.
A missing one: install it as that file says, then check again. When you cannot install it (no network, no rights), tell the Human which checker is missing and stop: a model checked by only some of the bundle is not this skill's result.

#### Step 2: Find the design docs and the decisions behind them
Call MCP tool: `doc`
Parameters: action `list`
Wait for: each design doc's location and purpose.
The project may keep design docs that are not recorded: read its docs folder and README for pages that state rules (what may happen, in what order, who may do what).
For each page you will model, find the issue decisions it rests on:
Call MCP tool: `issue_search`
Parameters: query (the page's subject in a few words)
Wait for: the issues; read each one with `issue_get`. The newest decision is in force and beats an older doc line.

#### Step 3: Pick the rules and a checker for each
Model only a rule a reader could get wrong and a check could break. Take each rule through this table, top row first:

| The rule is about | Checker | Why |
|---|---|---|
| States and the steps between them: a lifecycle, a gate, an order of steps | Quint, run with `quint run` and then `quint verify` (Apalache) | Typed and easy to read; simulation finds a bug in seconds, Apalache proves it for every run up to a bound |
| Many actors at once: concurrency, retries, something that must happen eventually | TLA+ with TLC | TLC explores every state and checks liveness and fairness, which Apalache does not |
| Who may do what, what belongs to what, what must never overlap | Alloy 6 | Relations and structure; it finds the smallest instance that breaks a fact |
| A count, a list or a term that two pages must state alike | None: a lint test in a code task | A text match, not logic |
| Anything else: a goal, a reason, a trade-off | None: ask the Human | No model holds intent |

Stop at 1-5 rules per run: each finding costs the Human a question.

### Phase 2: Model and check

#### Step 4: Write each model
Read `references/models.md` for each checker's template.
Work in a scratch folder outside the project while you explore: a draft model is yours, not the project's.
Each model holds:
- one comment line per rule, citing the page, the heading and the decision it came from;
- the states and steps the docs describe, and no more;
- each rule as an invariant (Quint, TLA+) or an assertion (Alloy), named for what it says, such as `doneIsFinal`.
A step the docs do not mention is a gap, not a guess: model it the way the code does only after the Human says so.

#### Step 5: Run the checkers
Run the commands in `references/toolchain.md`, "Run", for each model.
- `quint run`: "No violation found" is weak evidence; go on to `quint verify`. A violation prints the trace.
- `quint verify`, TLC, Alloy: a pass is "no error" for the bound you gave; a fail prints a counterexample.
- A parse or type error is a fault in your model: fix it and run again.

#### Step 6: Read each counterexample
Decide whose fault it is, from the trace and the page:

| The trace | Fault | What you do |
|---|---|---|
| Takes a step the docs forbid elsewhere | Your model | Add the missing rule, cite it, run again |
| Breaks a rule by following two pages that disagree | The docs: a contradiction | Step 7 |
| Ends where no step is allowed and the page says the work goes on | The docs: a dead end | Step 7 |
| Uses a step the docs never decide | The docs: a gap | Step 7 |
| Shows that a rule can never hold (Alloy reports no instance; Quint `quint run` with the rule's negation as invariant never finds one) | The docs: an impossible rule | Step 7 |

Stop after three rounds of model fixes on one rule: tell the Human the rule is too vague to model, and quote it.

### Phase 3: With the Human

#### Step 7: Record each finding
Call MCP tool: `issue_create`
Parameters: title (what the docs disagree on, in the Human's terms), type `bug`, body (the story, the two quoted lines with their pages, the model's file and the command that shows it)
Wait for: the issue's id.
Write the story as Given / When / Then from the trace, one line a step, in the docs' own words, never in the checker's syntax. Example:
"Given a task in review. When the Human abandons it. Then it is abandoned; but roles.md says only the planner may abandon a task."

#### Step 8: Ask the Human one question per finding
Give the context first, then 2-4 options; each option names the page it changes. Ask once and wait; never repeat a question the Human has not answered.
Call MCP tool: `issue_note`
Parameters: issue_id (from Step 7), kind `decision`, body (the Human's answer, quoted, and the date)
Wait for: the decision recorded. The doc's fix is then a docs task: tmb-planning, then tmb-docs.

### Phase 4: Keep them checked

#### Step 9: Commit the models as checks
A model the Human has settled goes into the project under `docs/models/`, with the doc fix it proves. Model files (`.qnt`, `.tla`, `.cfg`, `.als`) are code to tmb, so they land in a `code` task: follow tmb-planning, with the model from your scratch folder in the spec's intent and its run command in the task's checks.
To run them at every close, ask the Human to add the commands to the project's checks. On their yes:
Call MCP tool: `settings_get`
Wait for: the current checks.
Call MCP tool: `settings_set`
Parameters: checks (the current list plus each model's command; it replaces the list)
Wait for: the new list.

#### Step 10: When a modeled doc changes
Each model's citing lines name its pages. When a docs task changes one of them, run Phase 2 for that model again before the task closes. A model whose page or heading is gone is stale: change it with the doc, or retire it with the Human's yes.

## Examples

Example 1: a contradiction
User says: "Check the task lifecycle docs for contradictions."
Actions:
1. `doc` list finds `docs/tasks.md` and `docs/roles.md`; `issue_search` finds the decision behind the review gate.
2. The lifecycle is a state machine: a Quint model with `doneIsFinal` and `onlyPlannerAbandons`.
3. `quint run` finds a violation in 4 ms: a task in review is abandoned by the Human.
4. `issue_create` with the story; one question: "Who may abandon a task in review? Only the planner (roles.md stays) / the Human too (roles.md changes)."
Result: one issue, one decision, then a docs task for the page that loses.

Example 2: permissions
User says: "Do our permission rules hold together?"
Actions: an Alloy 6 model of roles, actions and grants, one fact per table row; `run` with each rule's negation finds a role that holds two exclusive grants.
Result: a finding with the smallest instance, told as "the reviewer may both pass and edit a branch".

Example 3: nothing wrong
User says: "Verify the release flow still holds after yesterday's change."
Actions: the existing `docs/models/release.qnt` is run; `quint verify` reports no error.
Result: one line to the Human: the release flow holds for runs up to the bound, with the command.

## Troubleshooting

Error: `Unable to locate a Java Runtime`
Cause: no JDK; Apalache, TLC and Alloy run on Java.
Solution: install one as `references/toolchain.md` says, or tell the Human the checks cannot run here.

Error: `QNT101` on an action named like a built-in, such as `fail`
Cause: Quint reserves the name.
Solution: rename the action, such as `reviewFail`.

Error: `Expected a type annotation for VARIABLE`
Cause: Apalache needs a type for each TLA+ variable.
Solution: add `\* @type: Str;` (or the right type) above it, or write the model in Quint, which types it for you.

Error: `Could not create temp directory` or `mkdtemp failed`
Cause: the checker writes to a system temp folder it may not use, as in a sandbox.
Solution: set `JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=<a writable folder>`, as `references/toolchain.md` says.
