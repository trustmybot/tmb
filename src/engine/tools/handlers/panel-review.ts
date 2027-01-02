import { nameSpawn } from "./spawn-name.ts";
// A panel review of a feature branch: one reviewer on each host set up judges the whole branch at one tip without
// seeing the others' reports, then each answers what the others found, in a new run, and the planner rules: its
// verdict is the branch's. Which part a reviewer has follows from the record, never from its word or its prompt.
// A blocking finding of a panel outlives it: the next verdict on the branch, a ruling or not, says what became of it.
import { existsSync } from "node:fs";
import type { Actor, Feature, Panel, Review, Run, Store } from "../../record/index.ts";
import { PANEL_REPORT, panelAt, PLANNER_ROLE, REVIEWER, rulingOf } from "../../record/index.ts";
import { openRunsOf, roleCommandOf, STOPPED } from "../../team/index.ts";
import { hostsSetUp, modelRulesOf, readSettings } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type AskedReview, type OperationContext, PANEL_REVIEW } from "./common.ts";
import { type BranchReading, featureDir, featureTip } from "./feature-branches.ts";
import type { ReviewBaseRule } from "./review-base.ts";
import { docsOnlyAt, openReviewWorktree, refuseReviewWithOpenTasks, reviewLine, reviewWorktreePath, takesReview } from "./review-brief.ts";
import { answeredBy, firstReviewItems, type ReviewItem, reviewItemsOf } from "./review-checklist.ts";
import { type Finding, findingsOf, type MissingReport, type PanelNote, type PanelPart, type PanelReplacement, type PanelReportCount, type PanelRole, type PanelStart, type PanelStatus, type ReportedFinding } from "./review-inputs.ts";
import { requireTipTmbMade, type TipRefusal } from "./review-tree.ts";
import { startOnOf } from "./start-on.ts";
import { startRefusedOn } from "./subscription-routing.ts";

/** The fewest hosts a panel needs, set up at its opening and reported before any answers. */
const MIN_HOSTS = 2;

/** What each part asks of its reviewer. */
const PART_MEANS: Record<PanelPart, string> = {
  report:
    "You are one of several reviewers, each on its own host, who judge this same commit apart. Review the whole branch and hand in your findings with feature_review; they are a report, not the branch's verdict. The brief leaves out the branch's earlier reviews, and nothing here shows another reviewer's work: do not look for it.",
  answer:
    'The panel\'s reports are in, and the checklist holds what the other hosts\' reviewers found. Try to refute each finding: judge the checklist, not the whole range again. Mark each done, with a note that opens with "holds", "does not hold" or "not shown", then what you ran or the lines you quote. "Holds" means against this branch: a defect that was on the base already does not hold, unless the branch widens it or newly reaches it. A finding that holds changes neither your verdict nor blocking: a new or wider fault you meet goes in blocking or notes, and the verdict is fail only when blocking names one. Hand it in with feature_review: it is your answer, not the branch\'s verdict, which the planner gives.',
};

/** One report or answer with the host and model of the run that wrote it. */
type HostReport = { host: string; model: string | null; review: Review; run: Run | null };

/** The open reviewer runs of one host at work on its `part`, oldest first. */
type RunningHost = { part: PanelPart; host: string; runs: Run[] };

/**
 * A panel at its tip, as the record stands: who reported and answered, who did not, and which of those still runs. `settled`
 * is the planner's ruling, null until one is recorded; `findings` are the blocking findings that ruling has to settle.
 */
export type PanelState = {
  feature: Feature;
  panel: Panel;
  settled: Review | null;
  reports: HostReport[];
  answers: HostReport[];
  missing: MissingReport[];
  /** Every host the reports gave something to answer, whatever became of its answer, in the panel's order; `since` is the id of the report from which on it owed one. */
  owed: { host: string; since: string }[];
  /** The hosts that owe an answer and gave none; empty until the reports are in. */
  missingAnswers: MissingReport[];
  /** Those of them no run of which started: the ruling waits for each until the planner says why it cannot answer. */
  unstarted: string[];
  /** Whether a report is taken no more, since an answer was given or begun. */
  reportsClosed: boolean;
  running: RunningHost[];
  findings: PanelFinding[];
};

/** A finding of a panel, with the report or answer it is in; `review` is absent on one an earlier verdict left. */
type PanelFinding = { reported: ReportedFinding; review?: string };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

const hostOfRun = (run: Run): string | null => run.host ?? (run.createdBy.kind === "agent" ? run.createdBy.host : null);

const reviewerRunsOf = (store: Store, feature: Feature): Run[] => store.listFeatureRuns(feature.id).filter((run) => run.role === REVIEWER);

/** The hosts set up in the project that tmb can start a reviewer on, in the settings' order. */
const panelHosts = (store: Store): string[] => hostsSetUp(readSettings(store)).filter((host) => roleCommandOf(host) !== null);

/** The branch's open reviewer runs still at work: one that handed in its report or its verdict has nothing left to do. */
const runsAtWork = (store: Store, feature: Feature): Run[] => reviewerRunsOf(store, feature).filter((run) => run.endedAt === null && store.listRunReviews(run.id).length === 0);

/** Whether a panel waits for a reviewer on `host`: one on a host taken out of the project since holds nothing. */
const holdsPanel = (startable: readonly string[], host: string | null): boolean => host === null || startable.includes(host);

/**
 * Whether `tip` waits for a reviewer because of a panel, whatever verdict or waiver it had before: a host has a part in the
 * panel there or, with none there, a finding one reported is not settled. False where the panel waits for the planner or is
 * settled; null when no panel decides it. A verdict at `tip` that left a finding undone is a fail, which waits for rework.
 */
export function panelWaitsAt(store: Store, feature: Feature, tip: string): boolean | null {
  const panel = panelAt(feature, tip);
  if (panel !== null) {
    const state = panelStateOf(store, feature, panel);
    return panel.hosts.some((host) => partIn(state, host) !== null);
  }
  const last = store.listFeatureReviews(feature.id).at(-1);
  return reportedSince(store, feature, last).length > 0 || (last?.commitSha !== tip && leftBy(last).length > 0) ? true : null;
}

/** The host and model of the run that wrote a report; the host is null when the record names none. */
function writerOf(store: Store, review: Review): { host: string | null; model: string | null; run: Run | null } {
  const run = review.runId === null ? null : store.getRun(review.runId);
  const host = (run === null ? null : hostOfRun(run)) ?? (review.createdBy.kind === "agent" ? review.createdBy.host : null);
  return { host, model: run?.model ?? run?.requestedModel ?? null, run };
}

/** The findings of a panel that the verdict `last` could show neither way. */
const leftBy = (last: Review | undefined): PanelFinding[] => (last === undefined ? [] : findingsOf(last).flatMap(({ reported }) => (reported === undefined ? [] : [{ reported }])));

/** The findings of a report or an answer that another host may refute: not a checklist item it left undone, nor its answer to a finding. */
const answerable = (finding: Finding): boolean => finding.undone !== true && finding.answers === undefined;

/** Those findings of the report or answer `review` that `wanted` picks, each with who found it. */
function panelFindingsOf(store: Store, review: Review, wanted: (finding: Finding) => boolean): (PanelFinding & { review: string })[] {
  const { host, model } = writerOf(store, review);
  const by = `${host ?? "a host not known"}, ${modelName(model)}`;
  return findingsOf(review).filter(wanted).map(({ text }) => ({ reported: { by, text }, review: review.id }));
}

/** The blocking findings of every panel report and answer recorded since the verdict `last`. */
function reportedSince(store: Store, feature: Feature, last: Review | undefined): PanelFinding[] {
  const since = store.listPanelReports(feature.id).filter((report) => last === undefined || report.id > last.id);
  return since.flatMap((report) => panelFindingsOf(store, report, (finding) => finding.blocking));
}

/**
 * The blocking findings the next verdict on the branch has to settle, at whatever tip: those of every report and answer
 * recorded since the last pass or fail, and those that one could show neither way.
 */
function findingsToSettle(store: Store, feature: Feature): PanelFinding[] {
  const last = store.listFeatureReviews(feature.id).at(-1);
  return [...leftBy(last), ...reportedSince(store, feature, last)];
}

/** What the panel's other hosts answered to a finding, each led by its host and model. */
const answersTo = ({ answers }: PanelState, { reported, review }: PanelFinding): string[] =>
  answers.flatMap((answer) =>
    findingsOf(answer.review)
      .filter((finding) => review !== undefined && finding.answers?.review === review && finding.reported?.text === reported.text)
      .map((finding) => `${answer.host}, ${modelName(answer.model)}: ${finding.answers!.note}`),
  );

/** Whether a finding of a report or an answer is one of the brief's panel.notes. */
const isNote = (finding: Finding): boolean => !finding.blocking && finding.answers === undefined;

/** The item that settles a panel's finding; `answers` are what the other hosts said of it, for the planner's ruling alone. */
const settleItem = ({ reported }: PanelFinding, answers: readonly string[] = []): ReviewItem => ({
  text: `Shown to hold against this branch, by a scenario that ran or, for a contradiction in text, by the quoted lines, or shown not to hold, as when the base had it already and the branch neither widens nor newly reaches it, or it is fixed since; the note opens with "holds" or "does not hold", then says why and what you ran (found by ${reported.by}): ${reported.text}${answeredBy(answers)}`,
  reported,
  answered: answers,
});

/** The checklist of an ordinary verdict on `feature` at `tip`: first what a panel found and no verdict settled. */
export function ordinaryItemsOf(store: Store, dir: string, feature: Feature, tip: string, reading?: BranchReading): ReviewItem[] {
  return [...findingsToSettle(store, feature).map((finding) => settleItem(finding)), ...reviewItemsOf(store, dir, feature, tip, reading)];
}

export function panelStateOf(store: Store, feature: Feature, panel: Panel): PanelState {
  // A panel opened again at one tip starts over: what an earlier one there was handed is not its own.
  const handed = store.listPanelReports(feature.id).flatMap((review): HostReport[] => {
    if (review.commitSha !== panel.commit || review.createdAt < panel.at) return [];
    const { host, model, run } = writerOf(store, review);
    return host === null || !panel.hosts.includes(host) ? [] : [{ host, model, review, run }];
  });
  // A host's first is its report and its second its answer; partIn gives it no third.
  const reports = handed.filter((each) => handed.find(({ host }) => host === each.host) === each);
  const answers = handed.filter((each) => !reports.includes(each));
  const has = (list: readonly { host: string }[], host: string): boolean => list.some((each) => each.host === host);
  const startable = panelHosts(store);
  const all = reviewerRunsOf(store, feature);
  const atWork = runsAtWork(store, feature);
  const runsOn = (runs: readonly Run[], host: string): Run[] => runs.filter((run) => hostOfRun(run) === host);

  // Once every report is in, the next run of a host that reported is its answer's. From the first such run on, a late report
  // would change what the answers are asked, so only one whose run was at work before is still waited for and taken.
  const newest = reports.length < MIN_HOSTS ? undefined : reports.at(-1)!.review.id;
  const answerRunsOf = (host: string): Run[] => runsOn(all, host).filter((run) => newest !== undefined && run.id > newest);
  const begun = [...reports.flatMap(({ host }) => answerRunsOf(host).map((run) => run.id)), ...answers.map(({ review }) => review.id)].sort()[0];
  const runningOf = (part: PanelPart, hosts: readonly string[], runs: readonly Run[]): RunningHost[] =>
    hosts.filter((host) => holdsPanel(startable, host)).map((host) => ({ part, host, runs: runsOn(runs, host) })).filter((each) => each.runs.length > 0);
  const unreported = panel.hosts.filter((host) => !has(reports, host));
  const reporting = runningOf("report", unreported, begun === undefined ? atWork : atWork.filter((run) => run.id < begun));
  const reportsIn = newest !== undefined && reporting.length === 0;

  // A host answers what the others reported, so one with nothing of theirs to answer owes nothing.
  const owed = panel.hosts.flatMap((host): PanelState["owed"] => {
    const own = reports.find((report) => report.host === host);
    const first = reports.find((report) => report.host !== host && findingsOf(report.review).some(answerable));
    return own === undefined || first === undefined ? [] : [{ host, since: own.review.id > first.review.id ? own.review.id : first.review.id }];
  });
  const owing = reportsIn ? owed.map(({ host }) => host).filter((host) => !has(answers, host)) : [];
  const answering = runningOf("answer", owing, atWork);
  const unstarted = owing.filter((host) => holdsPanel(startable, host) && !has(answering, host) && answerRunsOf(host).length === 0);
  const why = (host: string, runs: readonly Run[], part: PanelPart): MissingReport => ({ host, why: holdsPanel(startable, host) ? whyMissing(runs, runsOn(atWork, host).at(-1), part) : "it is no longer set up in the project" });
  return {
    feature,
    panel,
    settled: rulingOf(store, feature, panel),
    reports,
    answers,
    missing: unreported.map((host) => why(host, runsOn(all, host).filter((run) => run.startedAt >= panel.at), "report")),
    owed,
    missingAnswers: owing.map((host) => why(host, answerRunsOf(host), "answer")),
    unstarted,
    reportsClosed: begun !== undefined,
    running: [...reporting, ...answering],
    findings: findingsToSettle(store, feature),
  };
}

/** Why a host has handed in no `part`, from its newest run at work, `open`, else the newest ended one of `runs`, those that could have written it. */
function whyMissing(runs: readonly Run[], open: Run | undefined, part: PanelPart): string {
  if (open !== undefined) return `its reviewer run ${open.id} is still running, since ${open.startedAt}`;
  const newest = runs.findLast((run) => run.endedAt !== null);
  if (newest === undefined) return part === "report" ? "no reviewer run of it is recorded at this tip" : "no reviewer run of it started since the reports came in";
  const detail = newest.stopDetail === null ? "" : `: ${newest.stopDetail.replace(/\s+/gu, " ").trim()}`;
  return `its newest reviewer run ${newest.id} ended, ${newest.outcome ?? "with no outcome"}, at ${newest.endedAt} with no ${part}${detail}`;
}

/** That the planner ruled, and what another review at its tip takes; null while it did not. */
function settledOf({ settled }: PanelState): string | null {
  if (settled === null) return null;
  return `the planner's ruling, the ${settled.verdict} ${settled.id} at ${settled.createdAt}, is recorded, so it is settled: no reviewer has a part in it and none starts. Another review at this tip needs the panel ended first: the planner calls feature_brief with review "standard" or "deep"`;
}

const listed = (missing: readonly MissingReport[]): string => missing.map(({ host, why }) => `${host} (${why})`).join(", ");

/** What the answers wait for; null once the reports are in. */
function reportsWaitFor({ reports, missing, running }: PanelState): string | null {
  if (reports.length < MIN_HOSTS) return `reports from at least ${MIN_HOSTS} hosts, and ${reports.length} reported; no report yet from ${listed(missing)}`;
  const reporting = running.filter(({ part }) => part === "report");
  return reporting.length === 0 ? null : `the reviewer still running on ${reporting.map(({ host }) => host).join(", ")}`;
}

/** The answers of `hosts` that are missing, each with why. */
const answersOf = ({ missingAnswers }: PanelState, hosts: readonly string[]): string => `the answer of ${listed(missingAnswers.filter(({ host }) => hosts.includes(host)))}`;

/** What no ruling is taken before, whatever the planner says: the reports, and each answer whose run is at work; null once they are in. */
function rulingHeldBy(state: PanelState): string | null {
  const reports = reportsWaitFor(state);
  if (reports !== null || state.running.length === 0) return reports;
  return answersOf(state, [...state.running.map(({ host }) => host), ...state.unstarted]);
}

/** What the planner's ruling waits for: what holds it, else each answer never started, or why there is none; null once it waits for nothing. */
function rulingWaitsFor(state: PanelState): string | null {
  const held = rulingHeldBy(state);
  if (held !== null || state.unstarted.length === 0) return held;
  return `${answersOf(state, state.unstarted)}, which the planner starts, or the reason it cannot answer, which the planner gives in its ruling by marking that host's checklist item done with it`;
}

/** Whether the planner may rule now, giving the reason for each answer never started. */
export const rulingOpen = (state: PanelState): boolean => state.settled === null && rulingHeldBy(state) === null;

/** That the base moved since the panel opened, and what that asks once it is ruled on; null when the review of its tip holds all the same (review-base.ts), or git cannot read it, which refuses the ruling with why. A panel judges its own commit, so nothing in it waits for this. */
function baseMovedOf(baseRule: ReviewBaseRule, dir: string, { feature, panel, settled }: PanelState, reading?: BranchReading): string | null {
  const behind = baseRule.behind(dir, feature, panel.commit, reading);
  if (behind === null || !behind.moved) return null;
  return settled !== null ? behind.why : `${behind.why}. Do so once you ruled: until then the panel goes on at this commit, and a new tip would end it`;
}

/** The part a reviewer on `host` has in the panel now, null when it has none: a host whose answer run ended without one may still answer. */
function partIn(state: PanelState, host: string): PanelPart | null {
  if (state.settled !== null || !state.panel.hosts.includes(host)) return null;
  if (state.missing.some((each) => each.host === host)) return !state.reportsClosed || state.running.some((each) => each.host === host) ? "report" : null;
  return state.missingAnswers.some((each) => each.host === host) ? "answer" : null;
}

/** partIn, refusing a host with no part now and saying what the panel waits for. */
export function partOf(state: PanelState, host: string): PanelPart {
  const part = partIn(state, host);
  if (part !== null) return part;
  const { feature, panel, reports, answers } = state;
  const at = `the panel review of ${feature.name} at ${panel.commit}`;
  const settled = settledOf(state);
  if (settled !== null) throw refused(`${at} takes no more reviewers: ${settled}`);
  const waits = `it waits for ${rulingWaitsFor(state) ?? "the planner, who rules on it with feature_review"}`;
  if (!panel.hosts.includes(host)) throw refused(`${at} names the hosts ${panel.hosts.join(", ")}, not ${host}, so a reviewer on ${host} has no part in it; ${waits}`);
  if (!reports.some((each) => each.host === host)) throw refused(`the answers to the reports of ${at} have begun, so it takes no report from ${host} any more; ${waits}`);
  if (answers.some((each) => each.host === host)) throw refused(`the reviewer on ${host} has handed in its report and its answer, so another one there has no part in ${at}; ${waits}`);
  throw refused(`the reviewer on ${host} has handed in its report${reportsWaitFor(state) === null ? " and has no finding of another host to answer" : ""}, so another one there has no part in ${at} now; ${waits}`);
}

/** Refuses the planner's verdict anywhere but on a panel at the tip whose reports are in and no answer is at work; its checklist asks why an answer never started. `state` is null with no panel there. */
export function requireRuling(state: PanelState | null, name: string): asserts state is PanelState {
  const only = "the planner records a verdict only as its ruling on a panel review, once the reports are in and each answer is in or accounted for; any other review is recorded by the reviewer";
  if (state === null) throw refused(`no panel review of ${name} is open at its tip, so the verdict was not recorded: ${only}. Start the reviewer with the ${reviewLine(name)} line in its prompt`);
  const waits = settledOf(state) ?? rulingHeldBy(state);
  if (waits !== null) throw refused(`the panel review of ${name} at ${state.panel.commit} takes no ruling now, so the verdict was not recorded: ${state.settled === null ? `it waits for ${waits}. Then read feature_brief again and mark its checklist anew` : waits}. ${only[0]!.toUpperCase()}${only.slice(1)}`);
}

/** The run a panel's reviewer on `host` hands its part in by: the newest open one that wrote nothing yet and names the branch, else names nothing; undefined when none is open. */
export function panelRunOf(store: Store, feature: Feature, host: string): Run | undefined {
  const open = openRunsOf(store, host).filter((run) => store.listRunReviews(run.id).length === 0);
  return open.findLast((run) => run.featureId === feature.id) ?? open.findLast((run) => run.featureId === null && run.taskId === null);
}

/** The checklist of one part, `dir` being its repo's folder: a first review's for a report, which carries nothing of an earlier round, and for an answer what the other hosts reported. */
export function panelItemsOf(store: Store, dir: string, state: PanelState, part: PanelPart, host: string, reading?: BranchReading): ReviewItem[] {
  if (part === "report") return firstReviewItems(docsOnlyAt(store, dir, state.feature, state.panel.commit, reading));
  const others = state.reports.filter((report) => report.host !== host);
  return [true, false].flatMap((blocking) =>
    others.flatMap(({ review }) => panelFindingsOf(store, review, (finding) => finding.blocking === blocking && answerable(finding))).map(({ reported, review }) => ({
      text: `Tried to refute; the note opens with "holds", "does not hold" or "not shown", then says what you ran or quotes the lines (${blocking ? "a blocking finding" : "a note"}, found by ${reported.by}): ${reported.text}`,
      reported,
      answers: review,
    })),
  );
}

/** Refuses a ruling when a report or an answer was handed in since `before`, the state its marks were checked on: nobody read it. */
export function refuseHandedInSince(before: PanelState, now: PanelState | null, notDone: string): void {
  if (now === null) return;
  const known = new Set([...before.reports, ...before.answers].map(({ review }) => review.id));
  const since = (part: PanelPart, list: readonly HostReport[]): string[] => list.filter(({ review }) => !known.has(review.id)).map(({ host }) => `the ${part} of ${host}`);
  const came = [...since("report", now.reports), ...since("answer", now.answers)];
  if (came.length > 0) throw refused(`${came.join(" and ")} came in while its tests ran, so ${notDone}. Read feature_brief again, judge what came in, mark its checklist anew and rule again`);
}

/** The item for a host that owed an answer, whatever became of it; only one never started asks for the planner's reason. */
function answerItem({ answers, missingAnswers, unstarted }: PanelState, host: string): ReviewItem {
  if (answers.some((each) => each.host === host)) return { text: `The answer of ${host} is in: read, with what it says of each finding and what it found itself` };
  if (unstarted.includes(host)) return { text: `The answer of ${host} is missing and no run of it started: start it, or mark this done with why ${host} cannot answer`, unstarted: host };
  return { text: `The answer of ${host} is missing, and the ruling goes on without it: ${missingAnswers.find((each) => each.host === host)!.why}` };
}

/**
 * The checklist of the planner's ruling: each host that owed an answer, what the verdict as a whole takes, then each
 * blocking finding with what the others answered, in the order handed in. A mark names its item by number, so the list
 * only grows while the panel holds: what a report after the first two brings, the hosts it gives something to answer
 * included, comes after what was there before it.
 */
export function rulingItemsOf(state: PanelState): ReviewItem[] {
  const notes = [...state.reports, ...state.answers].flatMap(({ review }) => findingsOf(review).filter(isNote)).length;
  const own = [
    `The notes in the brief's panel.notes, ${notes} in all, read to the last, each with its answers, for one that should block`,
    "Findings named in blocking that say the same merged into one that names every host that found it",
    "Each finding named in blocking names the hosts that found it, or the planner; one marked below as holding needs no naming there",
  ].map((text): ReviewItem => ({ text }));
  // No ruling opens before the second report, so all that came up to it is on the list from its start.
  const opening = state.reports[MIN_HOSTS - 1]!.review.id;
  const hosts = state.owed.map(({ host, since }) => ({ at: since, item: answerItem(state, host) }));
  const findings = state.findings.map((finding) => ({ at: finding.review ?? "", item: settleItem(finding, answersTo(state, finding)) }));
  const first = (dated: typeof hosts): ReviewItem[] => dated.filter(({ at }) => at <= opening).map(({ item }) => item);
  const later = [...hosts, ...findings].filter(({ at }) => at > opening).sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1));
  return [...first(hosts), ...own, ...first(findings), ...later.map(({ item }) => item)];
}

const modelName = (model: string | null): string => model ?? "model not known";

const countOf = ({ host, model, review }: HostReport): PanelReportCount => ({ host, model, blocking: findingsOf(review).filter((finding) => finding.blocking).length });

/** The panel as the reviewer of `part` reads it: what it is to do, and nothing of any other host. */
export const panelRoleOf = (part: PanelPart): PanelRole => ({ part, means: PART_MEANS[part] });

/** The note tmb adds to the ruling: which hosts reported and answered, with which model and how many blocking findings, and which did not and why; `base` is the base branch and its commit that the branch was judged against, and `reasons` are the planner's, by host, for an answer never started. */
export function panelNote({ feature, panel, reports, answers, missing, missingAnswers }: PanelState, base: string, reasons: ReadonlyMap<string, string>): Finding {
  const names = (list: readonly HostReport[]): string => list.map(countOf).map(({ host, model, blocking }) => `${host} (${modelName(model)}, ${blocking} blocking)`).join(", ");
  const without = (what: string, list: readonly MissingReport[]): string[] => list.map(({ host, why }) => `no ${what} from ${host}: ${why}`);
  const parts = [
    `reports from ${names(reports)}`,
    ...(missing.length === 0 ? ["every host reported"] : without("report", missing)),
    ...(answers.length === 0 ? [] : [`answers from ${names(answers)}`]),
    ...without("answer", missingAnswers.map(({ host, why }) => ({ host, why: reasons.has(host) ? `${why}; the planner's reason: ${reasons.get(host)}` : why }))),
    ...(answers.length + missingAnswers.length === 0 ? ["no finding to answer"] : []),
  ];
  return { text: `Panel review at ${panel.commit.slice(0, 12)} against ${feature.baseBranch} at ${base.slice(0, 12)}: ${parts.join("; ")}.`, blocking: false };
}

/** What an agent may start in a panel now, and what it may start in place of a run that is dead. */
type PanelStarts = Pick<PanelStatus, "starts" | "replacements">;

/** The panel as the planner reads it, with what it may start now: nothing, for a reader that starts none; `dir` is its repo's folder. */
export function panelStatusOf(store: Store, baseRule: ReviewBaseRule, dir: string, state: PanelState, { starts, replacements }: PanelStarts = { starts: [], replacements: [] }, reading?: BranchReading): PanelStatus {
  const { panel, reports, answers, missing, missingAnswers, settled } = state;
  const waitsFor = settled !== null ? null : rulingWaitsFor(state);
  const baseMoved = baseMovedOf(baseRule, dir, state, reading);
  const notes = !rulingOpen(state) ? [] : [...reports, ...answers].flatMap(({ review }) => panelFindingsOf(store, review, isNote)).map((note): PanelNote => ({ ...note.reported, answers: answersTo(state, note) }));
  return { hosts: panel.hosts, approval: panel.approval, at: panel.at, reports: reports.map(countOf), missing, answers: answers.map(countOf), missingAnswers, notes, settled: settledOf(state), waitsFor, ...(baseMoved === null ? {} : { baseMoved }), starts, replacements };
}

/**
 * The starts an agent may make now: one per host that owes a report or an answer and has no run open; and apart, one per
 * such host with a run open, for when that run is dead, which tmb cannot tell. The folder each command runs in is made
 * here. A settled panel has none.
 */
export function panelStartsOf(store: Store, actor: Actor & { kind: "agent" }, context: OperationContext, state: PanelState): PanelStarts {
  const { feature, panel, running } = state;
  if (state.settled !== null) return { starts: [], replacements: [] };
  const line = reviewLine(feature.name);
  const folderOf = (host: string) => openReviewWorktree(store, context.projectDir, feature, panel.commit, host).worktree;
  // The run to replace may be alive and at work in its folder, so one that stands is left as it is; the new reviewer's own brief makes it anew when a tracked file changed there, and leaves untracked files.
  const folderKept = (host: string): string => {
    const folder = reviewWorktreePath(context.projectDir, feature, host);
    return existsSync(folder) ? folder : folderOf(host);
  };
  const spawnName = context.spawnName === undefined ? undefined : nameSpawn(store, context.spawnName, { kind: "feature", id: feature.id, title: feature.name });
  const settings = readSettings(store);
  const { role_models: models, quota_balancer } = settings;
  const on = (part: PanelPart, host: string, folder: (host: string) => string): PanelStart => {
    const startRefused = startRefusedOn(REVIEWER, [host], settings, { localSession: context.localSession, plannerHost: actor.host });
    if (startRefused !== null) return { part, host, startRefused };
    const preference = models?.[host]?.[REVIEWER];
    const needsCommand = preference !== undefined && (
      preference.billing !== undefined || preference.server !== undefined || preference.range !== undefined ||
      modelRulesOf(host).needsCommandForModel?.(preference) === true
    );
    return host === actor.host && !quota_balancer && !needsCommand
      ? { part, host, startLine: line, ...(spawnName === undefined ? {} : { spawnName }) }
      : { part, startOn: startOnOf(host, REVIEWER, line, folder(host), ["--review", PANEL_REVIEW, "--host", host], context.tmbCommand, preference) };
  };
  // A host taken out of the project since the panel opened starts nothing.
  const startable = panelHosts(store);
  const starts = panel.hosts.flatMap((host): PanelStart[] => {
    const part = partIn(state, host);
    if (part === null || !startable.includes(host) || running.some((each) => each.host === host)) return [];
    return [on(part, host, folderOf)];
  });
  const replacements = running.map(({ part, host, runs }): PanelReplacement => {
    const which = runs.map((run) => run.id);
    return { ...on(part, host, folderKept), runs: which, when: `Only when ${which.length === 1 ? `run ${which[0]} is` : `runs ${which.join(", ")} are`} dead: this start ends ${which.length === 1 ? "it" : "them"}, and a reviewer still at work there may have its ${part} taken as the new run's, or refused` };
  });
  return { starts, replacements };
}

/**
 * Ends the runs a reviewer started on `host` replaces, those still at work on a branch with a panel at its tip, as the
 * new session's claim would: it may never claim one, as on a host that is not logged in, and the panel would wait for good.
 */
export function endReplacedRuns(store: Store, projectDir: string, feature: Feature, host: string): void {
  if (feature.panel === null || panelAt(feature, featureTip(featureDir(store, projectDir, feature), feature)) === null) return;
  store.transaction(() => {
    for (const run of runsAtWork(store, feature)) if (hostOfRun(run) === host) store.endRun({ kind: "tmb", source: "lifecycle" }, run.id, { outcome: STOPPED, cost: null });
  });
}

/** What the planner asks of the panel with feature_brief's `review` and `approval`. */
export type PanelRequest = { review?: AskedReview; approval?: string };

/** Whether `actor` opens reviews: only the planner, or the user, does. */
export const opensReviews = (actor: Actor): boolean => actor.kind !== "agent" || actor.role === PLANNER_ROLE;

/**
 * What the call asks of the branch's panel at `tip`: the panel to open, null to end the one there, or undefined for no
 * change. A reviewer that names a review changes nothing at a tip that holds a panel. `closed` is why the branch takes
 * no review now, when it takes none. Refuses what cannot be done, and writes nothing.
 */
export function panelChangeOf(store: Store, baseRule: ReviewBaseRule, projectDir: string, actor: Actor, feature: Feature, tip: string, { review, approval }: PanelRequest, closed?: string, reading?: BranchReading): Panel | null | undefined {
  const holds = takesReview(feature) && panelAt(feature, tip) !== null;
  if (review === undefined || (review === PANEL_REVIEW) === holds) return undefined;
  const settles = opensReviews(actor);
  if (!settles && holds) return undefined;
  if (!holds) {
    if (!settles) throw refused(`no panel review of ${feature.name} is open at ${tip}, and only the planner opens one, with the user's yes`);
    return newPanel(store, baseRule, projectDir, feature, tip, approval, closed, reading);
  }
  const startable = panelHosts(store);
  const running = runsAtWork(store, feature).filter((run) => holdsPanel(startable, hostOfRun(run)));
  if (running.length > 0) {
    throw refused(`the panel review of ${feature.name} at ${tip} cannot end for a ${review} review while a reviewer runs on the branch: ${running.map((run) => `run ${run.id} on ${hostOfRun(run) ?? "an unnamed host"}`).join(", ")}. Wait for each to end, then ask again; when one is dead, start that host's reviewer again, which ends it`);
  }
  return null;
}

const PANEL_NOT_OPENED: TipRefusal = {
  notDone: "no panel review of it opens",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then asks for the panel again",
};

function newPanel(store: Store, baseRule: ReviewBaseRule, projectDir: string, feature: Feature, tip: string, approval: string | undefined, closed: string | undefined, reading?: BranchReading): Panel {
  if (closed !== undefined) throw refused(`no panel review of ${feature.name} opens: ${closed}`);
  const dir = featureDir(store, projectDir, feature);
  // An open task would refuse its ruling, and a tip tmb did not make every report, once each reviewer had done its work; one whose base must be merged in first would need another review from the start.
  refuseReviewWithOpenTasks(store, feature, PANEL_NOT_OPENED.notDone, "asks for the panel again");
  requireTipTmbMade(store, dir, feature, tip, PANEL_NOT_OPENED, reading);
  const base = baseRule.require(dir, feature, tip, PANEL_NOT_OPENED.notDone, reading);
  if (approval === undefined || approval.trim() === "") {
    throw refused(`a panel review of ${feature.name} runs a reviewer on every host set up, and again to answer what the others found, so it opens only once the user said yes to it: ask the user first, then call feature_brief again with review ${JSON.stringify(PANEL_REVIEW)} and approval, their yes in one line`);
  }
  const hosts = panelHosts(store);
  if (hosts.length < MIN_HOSTS) {
    throw refused(`a panel review needs at least ${MIN_HOSTS} hosts set up in the project that tmb has an adapter for, and ${hosts.length === 0 ? "none is" : `only ${hosts.join(", ")} is`}; the user sets up another with init, or the branch takes a standard or deep review`);
  }
  return { commit: tip, hosts, approval: approval.replace(/\s+/gu, " ").trim(), at: new Date().toISOString(), base };
}

/**
 * The review worktree a reviewer on `host` starts in: its own when the tip holds a panel, else the
 * branch's ordinary one. `asked` is a start of the panel by name, refused with no panel at the tip or on a host it does not name.
 */
export function reviewFolderOn(store: Store, projectDir: string, feature: Feature, host: string, asked: boolean): string {
  const tip = feature.panel === null && !asked ? null : featureTip(featureDir(store, projectDir, feature), feature);
  const panel = tip === null ? null : panelAt(feature, tip);
  if (panel !== null) {
    partOf(panelStateOf(store, feature, panel), host);
    return reviewWorktreePath(projectDir, feature, host);
  }
  if (asked) throw refused(`no panel review of ${feature.name} is open at its tip ${tip}, so --review ${PANEL_REVIEW} starts nothing; the planner opens one with feature_brief, with the user's yes`);
  return reviewWorktreePath(projectDir, feature);
}

/** The feature branches with a panel whose reviewers must not learn of each other. */
const panelFeatures = (store: Store): Feature[] => store.listFeatures().filter((feature) => feature.panel !== null && takesReview(feature));

/** The runs a reviewer's lists leave out: another host's reviewer runs on a branch with a panel, whose ends tell who reported. Empty for any other caller. */
export function runsHiddenFrom(store: Store, actor: Actor): string[] {
  if (actor.kind !== "agent" || actor.role !== REVIEWER) return [];
  return panelFeatures(store).flatMap((feature) => reviewerRunsOf(store, feature).filter((run) => hostOfRun(run) !== actor.host).map((run) => run.id));
}

/** Tells which reviews a reviewer must not see: another's on a branch with a panel, be it a report, an answer, or a verdict that names the hosts that reported, as the planner's ruling does. None for any other caller. */
export function isReviewHiddenFrom(store: Store, actor: Actor): (review: Review) => boolean {
  if (actor.kind !== "agent" || actor.role !== REVIEWER) return () => false;
  const features = new Set<string | null>(panelFeatures(store).map((feature) => feature.id));
  return ({ createdBy, featureId }) => features.has(featureId) && !(createdBy.kind === "agent" && createdBy.role === REVIEWER && createdBy.host === actor.host);
}

/** Refuses a reviewer the history of another host's run or review on a branch with a panel. */
export function requireShownTo(store: Store, actor: Actor, recordId: string): void {
  const review = store.getReview(recordId);
  const theirs = review !== null && isReviewHiddenFrom(store, actor)(review);
  if (theirs || runsHiddenFrom(store, actor).includes(recordId)) throw refused(`${recordId} is another reviewer's work on a branch with a panel review, which its reviewers do not see; feature_brief shows each reviewer what its part takes`);
}
