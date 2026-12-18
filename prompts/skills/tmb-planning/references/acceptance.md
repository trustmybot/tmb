# The product check, the risk check and the delivery report

Read from the tmb-planning skill, Steps 1, 9 and 12.

## The product check
Every delivery path runs it before the planner reports a goal met: this skill's Step 12, tmb-truest Step 5, and after a review the Human waived; a waiver covers the review, never an outcome.
- **When.** Once at the first stable slice that shows an outcome, so a wrong assumption surfaces early, and again before reporting completion.
- **What.** Each outcome the issue requires has current evidence that it is met, or the Human has removed it. Reuse the evidence workers and check runs recorded while it still applies to the commit; run only the product check it lacks, such as a representative run or a benchmark.
- **An intermediate pull request** delivers a slice. Say which outcomes it leaves open: it claims no goal met, and open outcomes do not hold it back.
- **On a failure.** An unmet outcome goes to the Human before you report completion, as what is unmet and why; its fix is a new task, like a review fail. An outcome failing while every unit test passes is a risk-check trigger: explain the gap before you expand the work.

## The risk check
Yours, at three checkpoints; it decides whether tmb-system-review runs, and that skill decides how. Assessing is mandatory there; a review is not. Judge from evidence; no scores or thresholds. Workers and the reviewer never run it.
- **Planning**, before committing substantial implementation: a new core architecture or subsystem, an unfamiliar domain, a critical unverified assumption, a consequential dependency of uncertain feasibility, an expensive or hard-to-reverse choice, or a conflict with approved requirements. Where practical, make the first task the cheapest experiment that could disprove the assumption, and expand only on its evidence.
- **A close or a meaningful checkpoint**, on what it showed: a product check failing while unit tests pass, a benchmark missing an agreed condition, repeated tasks with little measurable gain, cost growing without product value, scope growing past the approved problem, an accepted assumption contradicted, or a local defect that points to a systemic cause. A routine defect with a clear local fix is no trigger. Work blocked by an external dependency: record the blocker; the missing dependency alone is no design concern.
- **Feature acceptance**, before you recommend delivery or merge: whether the original outcome is met, critical assumptions tested, conclusions resting only on component tests, representative end-to-end evidence present, known limitations affecting the intended use, earlier review findings still open, or later changes invalidating earlier evidence.

| What the check finds | What you do |
|---|---|
| Nothing above, or applicable review evidence already covers it: a routine fix, an established pattern, a minor docs change, no effect on the design | Skip, and give the reason in one line of the delivery report |
| A bounded design question you can settle from the evidence at hand | A Focused review with tmb-system-review, labelled a self-assessment |
| A high-impact assumption, a benchmark failure pointing at the design, an expensive direction of uncertain feasibility, repeated investment with no gain, your own part in the design risking confirmation bias, or a consequential delivery with open architecture-level doubt | An Independent review: start it when the Human authorized it or a project setting allows it; otherwise recommend it |
| The Human asks for a full audit | A Full review, its surfaces and cost agreed first |

Recommending one you may not start: name it an independent review, and say why, the uncertainty it would resolve, its scope and expected cost when known, and whether your delivery recommendation depends on it. Never skip a material risk for want of authorization, and never call a self-assessment independent; a design you shaped in this conversation and judged here is a self-assessment.
Reuse an earlier review while its evidence, scope, assumptions and conclusions still apply; a new commit alone does not reopen it. Reassess only the affected part when the Human changes a governing requirement, a material dependency or a benchmark's inputs change, a critical assumption fails, a new result contradicts a conclusion, or the reviewed implementation changes materially, and say which conclusions still stand. Each layer answers its own question: worker checks, that the implementation behaves; code review, that the diff breaks nothing; your product check, that the outcome is shown; a system review, that the design and its assumptions hold. Repeat a check across layers only for a named evidence gap.
A finding that changes the plan is noted on the issue and taken to the Human when it changes scope; then return to the step you interrupted.

## The delivery report
At a significant delivery, such as a feature branch's pull request or a slice that meets or changes an outcome, give the Human one integrated conclusion in their explanation style. A routine fix gets at most three sentences: the outcome and its evidence; "System review: skipped" and why; the recommendation. Follow-up ideas belong in a note, not this report. Tasks done, tests passed and branches pushed are a progress report, not this.
- **Product acceptance.** The Human's original objective; the outcomes shown, with their evidence; the outcomes unmet, untested, blocked or removed by the Human; material limitations and risks.
- **System review.** One status: independent review completed; focused self-assessment completed; existing review reused; independent review recommended, awaiting authorization; review pending; or review skipped, with the reason. When one ran: its material findings, assumptions and limits, and the revision it judged.
- **Recommendation.** One, explicit: ready for final acceptance, ready for intermediate delivery, further validation required, architecture reassessment recommended, blocked by an external dependency, or stop or redirect.

An intermediate delivery names the outcomes it leaves open: it claims no goal met, and open outcomes do not hold back a valid slice. Specs, docs, issue notes and prompts to agents keep precise terms whatever the Human's style.
