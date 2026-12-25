// A panel review of a feature branch: one reviewer on each host set up judges the whole branch at one tip
// without seeing the others' reports, then a last reviewer, a fresh run, reproduces what they found and gives
// the verdict that alone counts. Which part a reviewer has follows from the record, never from its word or its prompt.
// A blocking finding of a report outlives its panel: the next verdict on the branch, a panel's or not, says what became of it.
import { existsSync } from "node:fs";
import type { Actor, Feature, Panel, Review, Run, Store } from "../../record/index.ts";
import { PANEL_REPORT, panelAt, PLANNER_ROLE, REVIEWER } from "../../record/index.ts";
import { isReviewerHost, openRunsOf, roleCommandOf, STOPPED } from "../../team/index.ts";
import { hostsSetUp, readSettings } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type OperationContext, PANEL_REVIEW } from "./common.ts";
import { featureDir, featureTip } from "./feature-branches.ts";
import { openReviewWorktree, refuseReviewWithOpenTasks, requireTipHoldsBase, reviewLine, reviewWorktreePath, takesReview } from "./review-brief.ts";
import { firstReviewItems, type ReviewItem, reviewItemsOf } from "./review-checklist.ts";
import { type Finding, findingsOf, type MissingReport, type PanelPart, type PanelReplacement, type PanelReportCount, type PanelRole, type PanelStart, type PanelStatus, type ReportedFinding } from "./review-inputs.ts";
import { requireTipTmbMade, type TipRefusal } from "./review-tree.ts";
import { hostStartOf, startOnOf } from "./start-on.ts";

/** The fewest hosts a panel needs, set up at its opening and reported before its last reviewer. */
const MIN_HOSTS = 2;

const REPORT_MEANS =
  "You are one of several reviewers, each on its own host, who judge this same commit apart. Review the whole branch and hand in your findings with feature_review; they are a report, not the branch's verdict. The brief leaves out the branch's earlier reviews, and nothing here shows another reviewer's work: do not look for it.";
const LAST_MEANS =
  "The panel's reports are in, and your verdict alone counts. Judge the checklist, not the whole range again: each panel reviewer already did. Settle each blocking finding in the checklist by a scenario you run or, for a contradiction in text, by the lines you quote. One shown to hold blocks. One shown not to hold is a note. Mark either done, with a note that says what you ran. One you can show neither way is not done, so the branch does not pass. Read each report's notes for one that should block. In your verdict, name with each blocking finding the hosts that found it, or yourself.";

/** One report with the host and model of the run that wrote it. */
type HostReport = { host: string; model: string | null; review: Review; run: Run | null };

/** The open reviewer runs of one host at work on the branch, oldest first. */
type RunningHost = { host: string; runs: Run[] };

/**
 * A panel at its tip, as the record stands: who reported, who did not, and which of those still runs. `settled` is its
 * last verdict, null until one is recorded; `findings` are the blocking findings that verdict has to settle.
 */
type PanelState = { feature: Feature; panel: Panel; settled: Review | null; reports: HostReport[]; reported: string[]; missing: MissingReport[]; running: RunningHost[]; findings: ReportedFinding[] };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

const hostOfRun = (run: Run): string | null => run.host ?? (run.createdBy.kind === "agent" ? run.createdBy.host : null);

const reviewerRunsOf = (store: Store, feature: Feature): Run[] => store.listFeatureRuns(feature.id).filter((run) => run.role === REVIEWER);

/** The hosts set up in the project that tmb can start a reviewer on, in the settings' order. */
const panelHosts = (store: Store): string[] => hostsSetUp(readSettings(store)).filter((host) => roleCommandOf(host) !== null);

/** The branch's open reviewer runs still at work: one that handed in its report or its verdict has nothing left to do. */
const runsAtWork = (store: Store, feature: Feature): Run[] => reviewerRunsOf(store, feature).filter((run) => run.endedAt === null && store.listRunReviews(run.id).length === 0);

/** Whether a panel waits for a reviewer on `host`: one on a host taken out of the project since holds nothing. */
const holdsPanel = (startable: readonly string[], host: string | null): boolean => host === null || startable.includes(host);

/** The panel's last verdict: the pass or fail recorded at its commit since it opened; null while it has none. */
const lastVerdictOf = (store: Store, feature: Feature, panel: Panel): Review | null =>
  store.listFeatureReviews(feature.id).findLast((review) => review.commitSha === panel.commit && review.createdAt >= panel.at) ?? null;

/**
 * Whether `tip` waits for a verdict because of a panel, whatever verdict or waiver it had before: a panel there has no
 * last verdict yet, or, with none there, a finding one reported is not settled. A verdict at `tip` that left a finding undone is a fail, which waits for rework.
 */
export function panelWaitsAt(store: Store, feature: Feature, tip: string): boolean {
  const panel = panelAt(feature, tip);
  if (panel !== null) return lastVerdictOf(store, feature, panel) === null;
  const last = store.listFeatureReviews(feature.id).at(-1);
  return reportedSince(store, feature, last).length > 0 || (last?.commitSha !== tip && leftBy(last).length > 0);
}

/** The host and model of the run that wrote a report; the host is null when the record names none. */
function writerOf(store: Store, review: Review): { host: string | null; model: string | null; run: Run | null } {
  const run = review.runId === null ? null : store.getRun(review.runId);
  const host = (run === null ? null : hostOfRun(run)) ?? (review.createdBy.kind === "agent" ? review.createdBy.host : null);
  return { host, model: run?.model ?? run?.requestedModel ?? null, run };
}

/** The findings of a panel that the verdict `last` could show neither way. */
const leftBy = (last: Review | undefined): ReportedFinding[] => (last === undefined ? [] : findingsOf(last).flatMap(({ reported }) => reported ?? []));

/** The blocking findings of every panel report recorded since the verdict `last`. */
function reportedSince(store: Store, feature: Feature, last: Review | undefined): ReportedFinding[] {
  const since = store.listPanelReports(feature.id).filter((report) => last === undefined || report.id > last.id);
  return since.flatMap((report) => {
    const { host, model } = writerOf(store, report);
    return findingsOf(report).filter((finding) => finding.blocking).map(({ text }) => ({ by: `${host ?? "a host not known"}, ${modelName(model)}`, text }));
  });
}

/**
 * The blocking findings the next verdict on the branch has to settle, at whatever tip: those of every report recorded
 * since the last pass or fail, and those that one could show neither way.
 */
function findingsToSettle(store: Store, feature: Feature): ReportedFinding[] {
  const last = store.listFeatureReviews(feature.id).at(-1);
  return [...leftBy(last), ...reportedSince(store, feature, last)];
}

const settleItem = (reported: ReportedFinding): ReviewItem => ({
  text: `Shown to hold, by a scenario that ran or, for a contradiction in text, by the quoted lines, or shown not to hold; the note says what you ran (found by ${reported.by}): ${reported.text}`,
  reported,
});

/** The checklist of an ordinary verdict on `feature` at `tip`: first what a panel's reports found and no verdict settled. */
export function ordinaryItemsOf(store: Store, dir: string, feature: Feature, tip: string): ReviewItem[] {
  return [...findingsToSettle(store, feature).map(settleItem), ...reviewItemsOf(store, dir, feature, tip)];
}

export function panelStateOf(store: Store, feature: Feature, panel: Panel): PanelState {
  // A panel opened again at one tip starts over: what an earlier one there was handed is not its own.
  const reports = store.listPanelReports(feature.id).flatMap((review): HostReport[] => {
    if (review.commitSha !== panel.commit || review.createdAt < panel.at) return [];
    const { host, model, run } = writerOf(store, review);
    return host === null || !panel.hosts.includes(host) ? [] : [{ host, model, review, run }];
  });
  const reported = panel.hosts.filter((host) => reports.some((report) => report.host === host));
  const missing = panel.hosts.filter((host) => !reported.includes(host));
  const startable = panelHosts(store);
  const all = reviewerRunsOf(store, feature);
  const atWork = runsAtWork(store, feature);
  const running = missing
    .filter((host) => holdsPanel(startable, host))
    .map((host) => ({ host, runs: atWork.filter((run) => hostOfRun(run) === host) }))
    .filter(({ runs }) => runs.length > 0);
  const whyOf = (host: string): string =>
    holdsPanel(startable, host) ? whyMissing(all.filter((run) => hostOfRun(run) === host), running.find((each) => each.host === host)?.runs.at(-1), panel) : "it is no longer set up in the project";
  return { feature, panel, settled: lastVerdictOf(store, feature, panel), reports, reported, missing: missing.map((host) => ({ host, why: whyOf(host) })), running, findings: findingsToSettle(store, feature) };
}

/** Why a host has no report, from its newest run at work, `open`, else its reviewer `runs` on the branch, oldest first; one that started before the panel opened says nothing of it. */
function whyMissing(runs: readonly Run[], open: Run | undefined, panel: Panel): string {
  if (open !== undefined) return `its reviewer run ${open.id} is still running, since ${open.startedAt}`;
  const last = runs.findLast((run) => run.endedAt !== null && run.startedAt >= panel.at);
  if (last === undefined) return "no reviewer run of it is recorded at this tip";
  const detail = last.stopDetail === null ? "" : `: ${last.stopDetail.replace(/\s+/gu, " ").trim()}`;
  return `its last reviewer run ${last.id} ended, ${last.outcome ?? "with no outcome"}, at ${last.endedAt} with no report${detail}`;
}

/** That the panel had its last verdict, and what another review at its tip takes; null while it has none. */
function settledOf({ settled }: PanelState): string | null {
  if (settled === null) return null;
  return `its last verdict, the ${settled.verdict} ${settled.id} at ${settled.createdAt}, is recorded, so it is settled: no reviewer has a part in it and none starts. Another review at this tip needs the panel ended first: the planner calls feature_brief with review "standard" or "deep"`;
}

/** What the last reviewer waits for; null once one may start, and in a settled panel. */
function waitsForOf({ settled, reported, missing, running }: PanelState): string | null {
  if (settled !== null) return null;
  const which = missing.map(({ host, why }) => `${host} (${why})`).join(", ");
  if (reported.length < MIN_HOSTS) return `reports from at least ${MIN_HOSTS} hosts, and ${reported.length} reported; no report yet from ${which}`;
  return running.length === 0 ? null : `the reviewer still running on ${running.map(({ host }) => host).join(", ")}`;
}

/** What the planner reads that the last reviewer waits for: with the reports in, a base that moved, since tmb would refuse the last verdict; null once one may start, and in a settled panel. */
function lastWaitsFor(store: Store, dir: string, state: PanelState): string | null {
  const { feature, panel, settled } = state;
  const waits = waitsForOf(state);
  if (waits !== null || settled !== null) return waits;
  try {
    requireTipHoldsBase(store, dir, feature, panel.commit, "the base moved since the panel opened and its last verdict would be refused");
    return null;
  } catch (error) {
    if (!(error instanceof HandlerError)) throw error;
    return `${error.message}. The reports are kept: there an ordinary review gets their blocking findings, or a new panel does, with a new yes`;
  }
}

/** The part a reviewer on `host` has in the panel. Refuses a host with none now, saying what the panel waits for, and every host once it is settled. */
export function partOf(state: PanelState, host: string): PanelPart {
  const { feature, panel, reported } = state;
  const at = `the panel review of ${feature.name} at ${panel.commit}`;
  const settled = settledOf(state);
  if (settled !== null) throw refused(`${at} takes no more reviewers: ${settled}`);
  const waits = waitsForOf(state);
  if (!panel.hosts.includes(host)) throw refused(`${at} names the hosts ${panel.hosts.join(", ")}, not ${host}, so a reviewer on ${host} has no part in it; it waits for ${waits ?? `its last reviewer, on ${reported.join(" or ")}`}`);
  if (!reported.includes(host)) return "report";
  if (waits !== null) throw refused(`the reviewer on ${host} has handed in its report, so another one there has no part in ${at} yet; it waits for ${waits}`);
  return "last";
}

/**
 * The run that gives the last verdict: an open reviewer run of `host` that wrote no report and, when it names the
 * branch, started after every report, so it was never briefed to write one; undefined when none is open.
 */
export function lastRunOf(store: Store, { feature, reports }: PanelState, host: string): Run | undefined {
  const newest = reports.at(-1)!.review.id;
  const open = openRunsOf(store, host).filter((run) => !reports.some((report) => report.run?.id === run.id));
  return open.find((run) => run.featureId === feature.id && run.id > newest) ?? open.find((run) => run.featureId === null && run.taskId === null);
}

/** The refusal of a last verdict by a run that wrote a report or was started for one. */
export function notFresh({ feature, panel }: PanelState): HandlerError {
  return refused(`the last reviewer of the panel review of ${feature.name} at ${panel.commit} is a fresh run, started once every report was in, and this one wrote a report or started before; the planner starts a new reviewer with the ${reviewLine(feature.name)} line in its prompt`);
}

/** Refuses the last part to a reviewer whose run, or on a host set up as the reviewer whose session, is not a fresh one. */
export function requireFresh(store: Store, actor: Actor & { kind: "agent" }, state: PanelState): void {
  // Only a reviewer host's session is the reviewer itself; elsewhere a planner's session holds each subagent's run.
  if (actor.session !== undefined && isReviewerHost(store, actor.host) && state.reports.some((report) => report.run?.sessionId === actor.session)) throw notFresh(state);
  const mayBeIts = openRunsOf(store, actor.host).some((run) => run.featureId === state.feature.id || (run.featureId === null && run.taskId === null));
  if (mayBeIts && lastRunOf(store, state, actor.host) === undefined) throw notFresh(state);
}

/** The checklist of one part: a first review's for a report, which carries nothing of an earlier round, and for the last what the reports found. */
export function panelItemsOf(state: PanelState, part: PanelPart): ReviewItem[] {
  if (part === "report") return firstReviewItems();
  const own = [
    "Each report's findings that do not block read for one that should block",
    "Findings that say the same merged into one that names every host that found it",
    "Each blocking finding of the verdict names the hosts that found it, or this reviewer",
  ];
  return [...state.findings.map(settleItem), ...own.map((text) => ({ text }))];
}

const modelName = (model: string | null): string => model ?? "model not known";

const countOf = ({ host, model, review }: HostReport): PanelReportCount => ({ host, model, blocking: findingsOf(review).filter((finding) => finding.blocking).length });

/** The panel as the reviewer of `part` reads it; for `report`, nothing of any other host. */
export function panelRoleOf(state: PanelState, part: PanelPart): PanelRole {
  if (part === "report") return { part, means: REPORT_MEANS };
  const reports = state.reports.map((report) => ({ ...countOf(report), notes: findingsOf(report.review).filter((finding) => !finding.blocking).map((finding) => finding.text) }));
  return { part, means: LAST_MEANS, reports, missing: state.missing };
}

/** The note tmb adds to the last verdict: which hosts reported, with which model and how many blocking findings, and which did not and why. */
export function panelNote({ panel, reports, missing }: PanelState): Finding {
  const names = reports.map(countOf).map(({ host, model, blocking }) => `${host} (${modelName(model)}, ${blocking} blocking)`).join(", ");
  const without = missing.length === 0 ? "every host reported" : missing.map(({ host, why }) => `no report from ${host}: ${why}`).join("; ");
  return { text: `Panel review at ${panel.commit.slice(0, 12)}: reports from ${names}; ${without}.`, blocking: false };
}

/** What an agent may start in a panel now, and what it may start in place of a run that is dead. */
type PanelStarts = Pick<PanelStatus, "starts" | "replacements">;

/** The panel as the planner reads it, with what it may start now: nothing, for a reader that starts none; `dir` is its repo's folder. */
export function panelStatusOf(store: Store, dir: string, state: PanelState, { starts, replacements }: PanelStarts = { starts: [], replacements: [] }): PanelStatus {
  const { panel, reports, missing } = state;
  return { hosts: panel.hosts, approval: panel.approval, at: panel.at, reports: reports.map(countOf), missing, settled: settledOf(state), waitsFor: lastWaitsFor(store, dir, state), starts, replacements };
}

/**
 * The starts an agent may make now: one per missing host with no run open, and the last reviewer's, with the
 * `review` the branch's tasks picked, once that part is open; and apart, one per missing host with a run open, for
 * when that run is dead, which tmb cannot tell. The folder each command runs in is made here. A settled panel has none.
 */
export function panelStartsOf(store: Store, actor: Actor & { kind: "agent" }, context: OperationContext, state: PanelState, review: string): PanelStarts {
  const { feature, panel, missing, running } = state;
  if (state.settled !== null) return { starts: [], replacements: [] };
  const line = reviewLine(feature.name);
  const folderOf = (reportHost?: string) => openReviewWorktree(store, context.projectDir, feature, panel.commit, reportHost).worktree;
  // The run to replace may be alive and at work in its folder, so one that stands is left as it is; the new reviewer's own brief makes it anew when a tracked file changed there, and leaves untracked files.
  const folderKept = (host: string): string => {
    const folder = reviewWorktreePath(context.projectDir, feature, host);
    return existsSync(folder) ? folder : folderOf(host);
  };
  const spawnName = context.spawnName === undefined ? {} : { spawnName: context.spawnName("feature", feature.id) };
  const on = (part: PanelPart, host: string, folder: () => string): PanelStart =>
    host === actor.host
      ? { part, host, startLine: line, ...spawnName }
      : { part, startOn: startOnOf(host, REVIEWER, line, folder(), ["--review", PANEL_REVIEW, "--host", host], context.tmbCommand) };
  // A host taken out of the project since the panel opened starts nothing.
  const startable = panelHosts(store);
  const starts = missing.filter(({ host }) => !running.some((each) => each.host === host) && startable.includes(host)).map(({ host }) => on("report", host, () => folderOf(host)));
  const replacements = running.map(({ host, runs }): PanelReplacement => {
    const which = runs.map((run) => run.id);
    return { ...on("report", host, () => folderKept(host)), runs: which, when: `Only when ${which.length === 1 ? `run ${which[0]} is` : `runs ${which.join(", ")} are`} dead: this start ends ${which.length === 1 ? "it" : "them"}, and a reviewer still at work there may have its report taken as the new run's, or refused` };
  });
  if (lastWaitsFor(store, featureDir(store, context.projectDir, feature), state) !== null) return { starts, replacements };
  // The last reviewer starts as any does, unless the host it would run on wrote no report and so has no last part.
  const usual = readSettings(store).role_hosts?.[REVIEWER] ?? actor.host;
  const reported = state.reported.filter((host) => startable.includes(host));
  const host = [usual, actor.host].find((each) => reported.includes(each)) ?? reported[0];
  if (host === undefined) return { starts, replacements };
  const start = host === usual ? hostStartOf(store, actor, REVIEWER, context.tmbCommand) : null;
  return { starts: [...starts, start === null ? on("last", host, folderOf) : { part: "last", startOn: start(line, folderOf(), review) }], replacements };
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
export type PanelRequest = { review?: string; approval?: string };

/**
 * Opens or ends the branch's panel at `tip` as `asked`, and returns the feature branch as it then stands. Only the
 * planner, or the Human, does either; a reviewer that names a review changes nothing at a tip that holds a panel.
 * `closed` is why the branch takes no review now, when it takes none.
 */
export function settlePanel(store: Store, projectDir: string, actor: Actor, feature: Feature, tip: string, { review, approval }: PanelRequest, closed?: string): Feature {
  if (approval !== undefined && review !== PANEL_REVIEW) throw new HandlerError("invalid_input", `approval is the Human's yes to a panel review, so it goes with review ${JSON.stringify(PANEL_REVIEW)}`);
  const holds = takesReview(feature) && panelAt(feature, tip) !== null;
  if (review === undefined || (review === PANEL_REVIEW) === holds) return feature;
  const settles = actor.kind !== "agent" || actor.role === PLANNER_ROLE;
  if (!settles && holds) return feature;
  if (!holds) {
    if (!settles) throw refused(`no panel review of ${feature.name} is open at ${tip}, and only the planner opens one, with the Human's yes`);
    store.updateFeature(actor, feature.id, { panel: newPanel(store, projectDir, feature, tip, approval, closed) });
  } else {
    const startable = panelHosts(store);
    const running = runsAtWork(store, feature).filter((run) => holdsPanel(startable, hostOfRun(run)));
    if (running.length > 0) {
      throw refused(`the panel review of ${feature.name} at ${tip} cannot end for a ${review} review while a reviewer runs on the branch: ${running.map((run) => `run ${run.id} on ${hostOfRun(run) ?? "an unnamed host"}`).join(", ")}. Wait for each to end, then ask again; when one is dead, start that host's reviewer again, which ends it`);
    }
    store.updateFeature(actor, feature.id, { panel: null });
  }
  return store.getFeature(feature.id)!;
}

const PANEL_NOT_OPENED: TipRefusal = {
  notDone: "no panel review of it opens",
  remedy: "The planner settles the commit, through a task or by putting the branch back at the tip tmb made, then asks for the panel again",
};

function newPanel(store: Store, projectDir: string, feature: Feature, tip: string, approval: string | undefined, closed: string | undefined): Panel {
  if (closed !== undefined) throw refused(`no panel review of ${feature.name} opens: ${closed}`);
  const dir = featureDir(store, projectDir, feature);
  // Its last verdict would be refused for any of these, and every report for the tip, once each reviewer had done its work.
  refuseReviewWithOpenTasks(store, feature, PANEL_NOT_OPENED.notDone, "asks for the panel again");
  requireTipTmbMade(store, dir, feature, tip, PANEL_NOT_OPENED);
  requireTipHoldsBase(store, dir, feature, tip, PANEL_NOT_OPENED.notDone);
  if (approval === undefined) {
    throw refused(`a panel review of ${feature.name} runs a reviewer on every host set up and then a last one, so it opens only once the Human said yes to it: ask the Human first, then call feature_brief again with review ${JSON.stringify(PANEL_REVIEW)} and approval, their yes in one line`);
  }
  const hosts = panelHosts(store);
  if (hosts.length < MIN_HOSTS) {
    throw refused(`a panel review needs at least ${MIN_HOSTS} hosts set up in the project that tmb has an adapter for, and ${hosts.length === 0 ? "none is" : `only ${hosts.join(", ")} is`}; the Human sets up another with init, or the branch takes a standard or deep review`);
  }
  return { commit: tip, hosts, approval: approval.replace(/\s+/gu, " ").trim(), at: new Date().toISOString() };
}

/**
 * The review worktree a reviewer on `host` starts in: its own while it reports to the panel at the tip, else the
 * branch's ordinary one. `asked` is a start of the panel by name, refused with no panel at the tip or on a host it does not name.
 */
export function reviewFolderOn(store: Store, projectDir: string, feature: Feature, host: string, asked: boolean): string {
  const tip = feature.panel === null && !asked ? null : featureTip(featureDir(store, projectDir, feature), feature);
  const panel = tip === null ? null : panelAt(feature, tip);
  if (panel !== null) return reviewWorktreePath(projectDir, feature, partOf(panelStateOf(store, feature, panel), host) === "report" ? host : undefined);
  if (asked) throw refused(`no panel review of ${feature.name} is open at its tip ${tip}, so --review ${PANEL_REVIEW} starts nothing; the planner opens one with feature_brief, with the Human's yes`);
  return reviewWorktreePath(projectDir, feature);
}

/** The feature branches with a panel whose reviewers must not learn of each other. */
const panelFeatures = (store: Store): Feature[] => store.listFeatures().filter((feature) => feature.panel !== null && takesReview(feature));

/** The runs a reviewer's lists leave out: another host's reviewer runs on a branch with a panel, whose ends tell who reported. Empty for any other caller. */
export function runsHiddenFrom(store: Store, actor: Actor): string[] {
  if (actor.kind !== "agent" || actor.role !== REVIEWER) return [];
  return panelFeatures(store).flatMap((feature) => reviewerRunsOf(store, feature).filter((run) => hostOfRun(run) !== actor.host).map((run) => run.id));
}

/** Refuses a reviewer the history of another host's run or review on a branch with a panel: a report, or a verdict that names the hosts that reported. */
export function requireShownTo(store: Store, actor: Actor, recordId: string): void {
  if (actor.kind !== "agent" || actor.role !== REVIEWER) return;
  const review = store.getReview(recordId);
  const theirs = review !== null && !(review.createdBy.kind === "agent" && review.createdBy.host === actor.host) && panelFeatures(store).some((feature) => feature.id === review.featureId);
  if (theirs || runsHiddenFrom(store, actor).includes(recordId)) throw refused(`${recordId} is another reviewer's work on a branch with a panel review, which its reviewers do not see; feature_brief shows each reviewer what its part takes`);
}
