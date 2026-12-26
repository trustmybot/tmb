// The plan of `tmb doctor --fix`: the fixes that need a yes as one question, the others as what it
// changes anyway, and the run of the ones picked (docs/architecture/COMMAND_PLAN.md).
import { cleanMessageOf, type PlanEffect, type PlannedRun, type PlanOutcome, type Question, type QuestionOption } from "../../../engine/index.ts";
import { runChecks } from "./run-checks.ts";
import type { DoableFix, DoctorEnv, Finding, FixOutcome } from "./types.ts";

export const FIXES_QUESTION = "fixes";
/** The answer that applies no fix that needs a yes. */
export const NO_FIX = "none";
/** The most fixes one plan in a session offers, so its answer reaches the planner whole; the next plan offers the rest. */
export const SESSION_FIXES_MAX = 20;
/** The most details of one finding a plan names. */
const DETAILS_MAX = 5;

type Fixable = Finding & { fix: DoableFix };
/** A fix as the plan offers it. */
type Offer = { finding: Fixable; value: string; label: string };

/** The findings doctor can fix by itself, in the order the checks print. */
export function fixableOf(findings: readonly Finding[]): Fixable[] {
  return findings.filter((finding): finding is Fixable => finding.status !== "ok" && finding.fix?.apply !== undefined);
}

export function outcomeText(outcome: FixOutcome): string {
  return typeof outcome === "string" ? outcome : outcome.kept;
}

/** Doctor's environment with nothing that asks GitHub: no check that does has a fix doctor can do. */
function offline({ mergedPulls: _pulls, githubApi: _api, ...env }: DoctorEnv): DoctorEnv {
  return { ...env, gh: () => ({ installed: false, signedIn: false }) };
}

const valueOf = (check: string, about: string): string => `${check.replaceAll(" ", "-")}:${about}`;

/** Each fix with a value and a label no other has, ordered by check and then by value, so the same fixes are always offered alike. */
function offersOf(fixable: readonly Fixable[]): Offer[] {
  const checks = [...new Set(fixable.map((finding) => finding.check))];
  const short = fixable.map((finding) => valueOf(finding.check, finding.fix.about));
  const offers = fixable.map((finding, at): Offer => {
    const { aboutWhole, label } = finding.fix;
    const shared = aboutWhole !== undefined && short.indexOf(short[at]!) !== short.lastIndexOf(short[at]!);
    return { finding, value: shared ? valueOf(finding.check, aboutWhole) : short[at]!, label: shared ? `${label} (${aboutWhole})` : label };
  });
  return offers
    .filter((offer, at) => offers.findIndex((other) => other.value === offer.value) === at)
    .sort((a, b) => checks.indexOf(a.finding.check) - checks.indexOf(b.finding.check) || (a.value < b.value ? -1 : 1));
}

function fixesQuestion(offers: readonly Offer[]): Question {
  const options = offers.map(({ finding, value, label }): QuestionOption => ({ value, label, detail: `${finding.fix.detail}.`, whole: true }));
  return {
    id: FIXES_QUESTION,
    topic: "Fixes",
    leadIn: "tmb doctor found things it fixes only with your yes.",
    question: "Which of these fixes should tmb apply?",
    kind: "pick_several",
    options: [...options, { value: NO_FIX, label: "None of them", detail: "Leave all of these as they are.", clears: true }],
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

function foundText({ summary, details = [] }: Finding): string {
  const more = details.length - DETAILS_MAX;
  return [summary, ...details.slice(0, DETAILS_MAX), ...(more > 0 ? [`and ${more} more`] : [])].join("; ");
}

/** Runs each fix in turn; one that fails or keeps what it is about stops none of the others. */
async function runFixes(offers: readonly Offer[]): Promise<PlanOutcome> {
  const changed: PlanEffect[] = [];
  const notDone: PlanOutcome["not_done"] = [];
  for (const { finding, label } of offers) {
    try {
      const outcome = await finding.fix.apply();
      if (typeof outcome === "string") changed.push({ change: outcome, where: finding.fix.where, undo: null });
      else notDone.push({ what: label, why: outcome.kept });
    } catch (error) {
      notDone.push({ what: label, why: `The fix failed: ${cleanMessageOf(error)}` });
    }
  }
  return { changed, not_done: notDone };
}

/**
 * `tmb doctor --fix` as it stands now. With `inSession`, for the planner's tools: their process holds
 * the project's record open, so a fix that rewrites it is only noted.
 */
export function plannedDoctor(env: DoctorEnv, { inSession = false }: { inSession?: boolean } = {}): PlannedRun {
  const all = fixableOf(runChecks(offline(env)));
  const onTerminalOnly = inSession ? all.filter(({ fix }) => fix.rewritesRecord === true) : [];
  const here = all.filter((finding) => !onTerminalOnly.includes(finding));
  const unasked = offersOf(here.filter(({ fix }) => fix.confirm === false));
  const toAsk = offersOf(here.filter(({ fix }) => fix.confirm !== false));
  const offers = inSession ? toAsk.slice(0, SESSION_FIXES_MAX) : toAsk;
  const left = toAsk.length - offers.length;
  const command = `${env.program.name} doctor --fix`;
  return {
    command: "doctor --fix",
    purpose: "Checks this machine and this project, and applies the fixes the user says yes to.",
    effects: unasked.map(({ finding: { fix } }) => ({ change: fix.detail, where: fix.where, undo: null })),
    found: [...unasked, ...offers].map(({ finding }) => ({ label: finding.check, value: foundText(finding) })),
    questionnaire: { name: "doctor --fix", questions: offers.length === 0 ? [] : [fixesQuestion(offers)] },
    flags: { [FIXES_QUESTION]: "--apply" },
    cli: command,
    notes: [
      ...onTerminalOnly.map(({ summary }) => `${summary}. A session holds the record open, so only \`${command}\` on a terminal fixes this.`),
      ...(left > 0 ? [`${left} more fix${left === 1 ? " is" : "es are"} not in this plan: the next plan, once these are applied, or \`${command}\` on a terminal offers them.`] : []),
      ...(all.length === 0 ? ["Nothing here doctor can fix by itself."] : []),
    ],
    state: [...unasked, ...offers].map(({ finding, value }) => JSON.stringify([value, ...[...finding.fix.touches].sort()])),
    run: (answers) => {
      const picked = [answers[FIXES_QUESTION] ?? []].flat();
      return runFixes([...unasked, ...offers.filter(({ value }) => picked.includes(value))]);
    },
  };
}
