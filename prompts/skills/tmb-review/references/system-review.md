# Reviewing whether a system meets its goal

## Instructions

### Phase 1: Route and size the review

#### Step 1: Check this skill owns the question
The Planner checks the design as built against the user's goal. For a contradiction, assess consequences only on request. Skip routine fixes and familiar extensions outside deep review.

#### Step 2: Choose the smallest mode that answers it

| Mode | When | Who | Bound |
|---|---|---|---|
| Focused | One question about one design | You, the current planner | The evidence that one question needs |
| Independent | A change to the workflow or the core design, high-impact uncertainty, a failed benchmark, an expensive or hard-to-undo choice, or a design you shaped yourself | A fresh agent with no part in the design | The surfaces you name in its prompt |
| Full | Only when the user explicitly asks for it | Independent agents across the system | Surfaces and cost agreed with the user first |

Start a Focused or an Independent review without asking. For a Full review, write down the surfaces it covers and its cost budget, and get the user's yes before it starts.

CRITICAL: a review is independent only when it ran in a fresh, separate context that took no part in the design. A Focused review is labelled a self-assessment in its report. When no separate context is available, say so and never call the result independent.

### Phase 2: Gather the evidence

#### Step 3: Read the goal as the issue states it
When the design serves a recorded issue:
Call MCP tool: `issue_get`
Parameters: id (the issue the design serves)
Wait for: its text, the notes and the decisions; an earlier decision stays in force unless a later one says it replaces it, and a conflict goes to the user.
Use the supplied goal and design evidence when there is no issue. Identify the goal, any issue checklist, and the cost and quality criteria the user agreed. A criterion nobody stated is an open question, not an assumption.

#### Step 4: Map the design as built
Read the relevant design and implementation. For a gap in the evidence, try a targeted lookup:
Call MCP tool: `code_graph_scope`
Parameters: objective (the design's behaviour), anchors (its symbols or files), task_id or feature if reviewing one.
Compare the returned layer commit to the revision under review using freshness.feature.commit, freshness.task.commit or freshness.commit as applicable. Search and read source at that revision for missing, incomplete or mismatched results. Read the relevant design docs.

#### Step 5: Reuse recorded evidence first
Check runs, close attempts (`task_history`), benchmark outputs and earlier system reviews already recorded count when their revision, inputs, environment and assumptions still match what you judge. A new commit alone does not reopen an earlier review: reassess only the conclusions a changed requirement, dependency, input, assumption or implementation touches, and keep the rest. Rerun only what is missing, stale or challenged, and say which you reused and which you reran.

### Phase 3: Review

#### Step 6: Brief an independent reviewer (Independent and Full only)
Start a fresh agent. Its prompt carries:
- the issue's text and the confirmed decisions;
- the relevant docs, code graph excerpts and raw evidence (outputs, numbers, logs);
- the questions to answer, the surfaces in bound and the Phase 3 method below.

Leave out the unrelated chat, the conclusion you hope for, the designer's confidence and any earlier verdict.

#### Step 7: Test each material question
Cover goal alignment, missing assumptions, architectural integrity, failure modes, feasibility, cost and maintainability, and empirical validation, as far as each matters to the decision. For each material question:
1. Seek a counterexample: an input, a load, an order of events or a user of the product that the design fails.
2. Name the cheapest experiment that could tell the outcomes apart, and run it when it is within the bound.
3. When a simpler alternative could change the decision, compare it under the same cost and quality criteria.

Stop when more investigation would not change the decision.

#### Step 8: Write each finding
Mark each one an **observed defect** (seen happen), a **credible risk** (a plausible failure not yet seen) or an **open question** (a fact missing). Each finding gives:

| Field | Content |
|---|---|
| Goal | The part of the user's goal it affects |
| Evidence | Where it shows: a file and line, a run, an output |
| Failure scenario | What happens, step by step |
| Consequence | What the user loses if it happens |
| Confidence | High, medium or low, and why |
| Action | What to change or decide |
| Cheapest verification | The smallest check that would confirm or clear it |

A clean result is allowed: say what you tested and why nothing material turned up.

### Phase 4: Report

#### Step 9: Tell the user, outcome first
Open with the verdict: whether the design meets the goal, at what cost, and under which assumptions. Then the findings, most consequential first, then what you did not test, and the revision or evidence you judged. Label the mode: a Focused review is a self-assessment; an Independent one names the fresh context that ran it. The planner carries this status and the material findings into tmb-software-planning's delivery report, then returns to the step the review interrupted.

#### Step 10: Record what changes scope
For a report-only request, return the findings in the report. When recording is authorized, you have `issue.note`, and there are scope-changing findings:
Call MCP tool: `issue_note`
Parameters: issue_id (the issue), kind `note`, body (the findings that change the scope or the plan)
Wait for: the note on the issue. A finding is never recorded as a decision: the user decides.

## Examples

For an independent check of a registry derived from a paper, seed one incorrect value to test whether the registry repeats it. For a guide's claim about a command, use [Doc review](doc-review.md).
