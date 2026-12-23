# The product check and the delivery report

Read from the tmb-planning skill, Step 12.

## The product check
Every delivery path runs it before the planner reports a goal met: this skill's Step 12, and after a review the Human waived; a waiver covers the review, never an outcome.
- **When.** Once at the first stable slice that shows an outcome, so a wrong assumption surfaces early, and again before reporting completion.
- **What.** Each outcome the issue requires has current evidence that it is met, or the Human has removed it. Reuse the evidence workers and check runs recorded while it still applies to the commit; run only the product check it lacks, such as a representative run or a benchmark.
- **An intermediate pull request** delivers a slice. Say which outcomes it leaves open: it claims no goal met, and open outcomes do not hold it back.
- **On a failure.** An unmet outcome goes to the Human before you report completion, as what is unmet and why; its fix is a new task, like a review fail. An outcome failing while every unit test passes calls for a deep review (`references/review-strategy.md`): explain the gap before you expand the work.

## The delivery report
At a significant delivery, such as a feature branch's pull request or a slice that meets or changes an outcome, give the Human one integrated conclusion in their explanation style. A routine fix gets at most three sentences: the outcome and its evidence; "Standard review" and why; the recommendation. Follow-up ideas belong in a note, not this report. Tasks done, tests passed and branches pushed are a progress report, not this.
- **Product acceptance.** The Human's original objective; the outcomes shown, with their evidence; the outcomes unmet, untested, blocked or removed by the Human; material limitations and risks.
- **Review.** Standard or deep, with the reason, and a change of the pick with its own. After a deep one, the system review's status: independent review completed, focused self-assessment completed, existing review reused, or review pending; its material findings, assumptions and limits, and the revision it judged.
- **Recommendation.** One, explicit: ready for final acceptance, ready for intermediate delivery, further validation required, architecture reassessment recommended, blocked by an external dependency, or stop or redirect.

An intermediate delivery names the outcomes it leaves open: it claims no goal met, and open outcomes do not hold back a valid slice. Specs, docs, issue notes and prompts to agents keep precise terms whatever the Human's style.
