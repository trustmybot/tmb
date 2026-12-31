---
name: tmb-system-review
description: Judges whether a design, with its implementation, solves the user's end-to-end problem at an acceptable cost - goal alignment, missing assumptions, failure modes, feasibility, cost and empirical validation - in a Focused, Independent or Full mode, smallest first. Use when the user asks "will this design work", "does this solve the problem", "is this worth what it costs", "challenge this design" or "can X independently verify Y", or when a benchmark fails or an expensive design choice is open. Covers routing, choosing a mode, an independent reviewer's prompt, counterexamples and the cheapest discriminating experiment, reusing recorded evidence, and reporting findings. Do NOT use for written rules against the code or each other (use tmb-doc-review instead), for a diff that may break its callers (use tmb-code-review instead), for a paper's claims against its data (use tmb-paper-review instead), or on routine fixes and well-understood extensions outside a deep review.
metadata:
  mcp-server: tmb
---

# Reviewing whether a system meets its goal

A design can be accurate, consistent and well built, and still not solve the problem the user has. Doc review asks whether the written contract is true; code review asks whether a change breaks what works. This skill asks the question neither owns: given the user's goal, does this design, as built, reach it, under which assumptions, and at what cost. It is requirements validation and empirical validation, never text consistency.

It is part of every deep review, which the planner picks (tmb-software-planning's review strategy), except of a branch that changes only docs, and runs when the user asks. This skill decides how. Outside a deep review, routine fixes and well-understood extensions skip it.

## Instructions

Copy this list into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
- [ ] This skill owns the question; the mode picked (Steps 1-2)
- [ ] The goal and each item of the issue's checklist written down (Step 3)
- [ ] The design as built mapped; recorded evidence reused (Steps 4-5)
- [ ] Independent and Full only: a fresh reviewer briefed (Step 6)
- [ ] For each material question: a counterexample sought, the cheapest experiment named (Step 7)
- [ ] Each finding marked defect, risk or question, with its evidence (Step 8)
- [ ] The report gives the verdict, the mode, the revision and what was not tested (Step 9)
- [ ] What changes the scope noted on the issue when recording is authorized (Step 10)
```

### Phase 1: Route and size the review

#### Step 1: Check this skill owns the question
Take the first row that fits:

| The question | Owner |
|---|---|
| A written rule against the code, or against another page | tmb-doc-review |
| Whether a diff breaks its callers or other behaviour | tmb-code-review |
| A paper's scientific claims against its data | tmb-paper-review, where installed |
| Whether a design can meet the user's goal, and at what cost | This skill |

When doc review has found a contradiction, judge its consequences here only when the user or the planner asks.
Outside a deep review, a routine fix or an extension of a well-understood pattern: stop; say the review is not worth its cost. In one, the review runs, in the mode Step 2 gives, unless the branch changes only docs.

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
Compare the returned layer commit to the revision under review (see tmb-doc-review, Step 3). Search and read source at that revision for missing, incomplete or mismatched results. Read the relevant design docs.

#### Step 5: Reuse recorded evidence first
Check runs, close attempts (`task_history`), benchmark outputs and earlier system reviews already recorded count when their revision, inputs, environment and assumptions still match what you judge. A new commit alone does not reopen an earlier review: reassess only the conclusions a changed requirement, dependency, input, assumption or implementation touches, and keep the rest. Rerun only what is missing, stale or challenged, and say which you reused and which you reran.

### Phase 3: Review

#### Step 6: Brief an independent reviewer (Independent and Full only)
Start a fresh agent. Its prompt carries:
- the issue's text and the confirmed decisions;
- the relevant docs, code graph excerpts and raw evidence (outputs, numbers, logs);
- the questions to answer, the surfaces in bound and this skill's Phase 3 method.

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

Example 1: a Focused review
User says: "can a registry written from the paper independently verify its claims?"
Actions: Step 1 routes it here (a design question, not the paper's claims against data) → Focused → `issue_get` for the goal → counterexample: the registry is written from the same text it checks, so a claim the paper misstates is encoded as misstated → cheapest experiment: seed one wrong number in the paper and see whether the registry catches it.
Result: an observed defect or a credible risk with its verification, in a report labelled a self-assessment.

Example 2: routed away
User says: "the guide claims LaTeX support; does the installed command support it?"
Actions: a written claim against the code → tmb-doc-review, not this skill.
