// Reads of the record's trail: agent runs, and one task's history from its start to its end, so an
// agent answers "what ran" and "why did this task fail" with a tool and never with a query of its own.
import type { Actor, AmountLine, AnsweredBy, CandidateTask, CheckPass, CheckRun, FailedCheckEnding, FailedCheckPlace, FailedCheckWork, FailedCheckWorkWithoutRepeats, MissingAmount, ModelUsage, Question, Run, RunState, StoredEvent, Store, Task } from "../../record/index.ts";
import { ABANDONED, APPROVED, DONE, failedChecksOfTask, pageFailedCheckWork, RUN_PAGE_DEFAULT, RUN_PAGE_MAX, RUN_STATES } from "../../record/index.ts";
import { stalledAmong, type StallJudgment } from "../../session/index.ts";
import { IN_REVIEW, type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type CheckCommandResult, keptOutcomesAt, type NamedOutcome, outcomesOfNames, type TestOutcomes } from "../../gates/index.ts";
import { type InputSchema, RECORD_ID, validateInput } from "../input.ts";
import { requireShownTo, runsHiddenFrom } from "./panel-review.ts";
import { periodFields, type PeriodInput, periodOf } from "./period.ts";
import { questionText, type QuestionText, questionView, type QuestionView, shownTexts } from "./questions.ts";
import { requireTask } from "./task-brief.ts";
import { marksOf, storedSpec } from "./task-checklist.ts";
import { TextWithholder } from "./withhold.ts";
import { type HostBilling, loginsByRepo } from "../../workspace/index.ts";

// --- run_list -----------------------------------------------------------------------------

export const runListSchema: InputSchema = {
  type: "object",
  properties: {
    state: {
      type: "string",
      description: "running: no end, task open or none; stale: every run with no end, those past their role's usual time judged slow, quiet or unknown; ended. All when left out.",
      enum: RUN_STATES,
    },
    task_id: { type: "string", description: "Only this task's runs.", pattern: RECORD_ID },
    run_role: { type: "string", description: "Only this role's runs.", pattern: "^[a-z][a-z0-9-]*$" },
    limit: { type: "integer", description: `At most this many runs; ${RUN_PAGE_DEFAULT} when left out.`, minimum: 1, maximum: RUN_PAGE_MAX },
    offset: { type: "integer", description: "How many to skip, for the next page.", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  required: [],
  additionalProperties: false,
};

/** One agent run as the list shows it: who ran, on what, on which models, and how it ended. */
export type RunView = {
  id: string;
  role: string;
  taskId: string | null;
  featureId: string | null;
  /** The host that started it; null when tmb itself or the Human recorded it. */
  host: string | null;
  /** The models the host reported for it; empty when it reported none. */
  models: string[];
  startedAt: string;
  endedAt: string | null;
  /** finished or stopped once it ended; null while it has no end. */
  outcome: string | null;
  /** Each model's totals and times, without the parts they split into, which would only lengthen the answer. */
  cost: Omit<ModelUsage, "parts">[] | null;
  /** How many agents started inside it have requests that `cost` and `amount` may leave out, per cause; null when none is known. */
  missingRequests: Run["missingRequests"];
  /** What `cost` comes to at list prices, per model and UTC day, without the ids of the price rows, and the tokens with no price; null when not measured or not priced yet. */
  amount: { lines: Omit<AmountLine, "prices">[]; missing: MissingAmount[] } | null;
  /** `computed` when billed by the token, else `estimate`; null when `amount` holds no figure (trustmybot/tmb#949). */
  amountSource: Run["amountSource"];
  /** The cost its host reported itself, never part of `amount`; null when it reported none. */
  vendorReportedCost: Run["vendorReportedCost"];
  /** The effort its host's transcript says it ran at; until that is known, the one its start asked for (trustmybot/tmb#256). */
  effort: string | null;
  /** Where `effort` came from, such as `backfilled` for one tmb filled in later; null when `effort` is. */
  effortSource: Run["effortSource"];
  /** The stopped run it resumes. */
  resumedFrom: string | null;
  /** Why a stopped run stopped, when tmb knows, and in what words. */
  stopCause: Run["stopCause"];
  stopDetail: string | null;
  /** The question it asked, with its answer or what it waits for; absent when it asked none. */
  question?: QuestionView;
  /** Where its tokens came from; null on a run that ended without a stop, or before tmb measured it. */
  usageSource: Run["usageSource"];
  toolCalls: number | null;
  tools: Run["tools"];
  /** The model it ran on, exactly as its host reported it; null until the host reports one (trustmybot/tmb#834). */
  model: string | null;
  /** The model its start asked for, often an alias; null when the start named none, and on older runs. */
  requestedModel: string | null;
  /** The configured agent that ran it, as its host named it; null when the host named none (trustmybot/tmb#411). */
  runner: string | null;
  /** How it was billed: as its host's own session file says, else as tmb's own start or the Human's answer said when it started; `unknown` with none (trustmybot/tmb#838). */
  billing: HostBilling;
  /** Who served its model, in the host's own word; `unknown` when the host names none. */
  provider: string;
  /** Only in the stale list, on a run past its role's threshold: whether it still shows signs of life. */
  stall?: StallView;
};

/** Why a run may have stalled: a judgment, with the figures it rests on; `lastActiveAt` is null when its host cannot tell. */
export type StallView = { judgment: StallJudgment; ranMinutes: number; thresholdMinutes: number; lastActiveAt: string | null };

export type RunList = { runs: RunView[]; total: number; more?: string; nextOffset?: number };

/** Each open run past its role's threshold, by its id. */
function stallViews(store: Store, runs: readonly Run[], context: OperationContext | undefined): Map<string, StallView> {
  const source = context?.activity === undefined ? undefined : { projectDir: context.projectDir, probe: context.activity };
  const minutes = (ms: number) => Math.round(ms / 60_000);
  return new Map(
    stalledAmong(store, runs, new Date(), source).map(({ run, judgment, ranMs, usual, lastActiveAt }) => [
      run.id,
      { judgment, ranMinutes: minutes(ranMs), thresholdMinutes: minutes(usual.thresholdMs), lastActiveAt },
    ]),
  );
}

function runView(store: Store, run: Run, tmbCommand?: readonly string[]): RunView {
  const { cost } = run;
  const question = store.questions.ofRun(run.id);
  return {
    id: run.id,
    role: run.role,
    taskId: run.taskId,
    featureId: run.featureId,
    host: run.host ?? (run.createdBy.kind === "agent" ? run.createdBy.host : null),
    models: cost?.map((usage) => usage.model) ?? [],
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    outcome: run.outcome,
    cost: cost?.map(({ parts: _parts, ...totals }) => totals) ?? null,
    missingRequests: run.missingRequests,
    amount: run.amount === null ? null : { lines: run.amount.lines.map(({ prices: _prices, ...line }) => line), missing: run.amount.missing },
    amountSource: run.amountSource,
    vendorReportedCost: run.vendorReportedCost,
    effort: run.effort,
    effortSource: run.effortSource,
    resumedFrom: run.resumedFrom,
    stopCause: run.stopCause,
    stopDetail: run.stopDetail,
    ...(question === null ? {} : { question: questionView(store, question, tmbCommand) }),
    usageSource: run.usageSource,
    toolCalls: run.toolCalls,
    tools: run.tools,
    model: run.model,
    requestedModel: run.requestedModel,
    runner: run.runner,
    billing: run.billing ?? "unknown",
    provider: run.provider ?? "unknown",
  };
}

export function runList(store: Store, actor: Actor, input: unknown, context?: OperationContext): RunList {
  const { state, task_id, run_role, limit = RUN_PAGE_DEFAULT, offset = 0 } = validateInput<{
    state?: RunState;
    task_id?: string;
    run_role?: string;
    limit?: number;
    offset?: number;
  }>("run_list", runListSchema, input);
  if (task_id !== undefined) requireTask(store, task_id);
  const page = store.pageRuns({ state, taskId: task_id, role: run_role, without: runsHiddenFrom(store, actor), limit, offset });
  const stalls = state === "stale" ? stallViews(store, page.runs, context) : null;
  const runs = page.runs.map((run) => {
    const stall = stalls?.get(run.id);
    const view = runView(store, run, context?.tmbCommand);
    return stall === undefined ? view : { ...view, stall };
  });
  const next = offset + runs.length;
  if (next >= page.total) return { runs, total: page.total };
  return { runs, total: page.total, more: `${page.total - next} more runs are not shown; list again with offset ${next} for the next ones.`, nextOffset: next };
}

// --- failed_check_list --------------------------------------------------------------------

const FAILED_CHECKS_PAGE = 20;
const FAILED_CHECKS_PAGE_MAX = 100;
/** A candidate's title is cut here: a branch can hold dozens of tasks, each listed under each failure. */
const CANDIDATE_TITLE_MAX = 80;
/** The most other pull requests and base branches listed under one failure, the newest; `total` counts them all. */
const REPEATS_MAX = 5;
/** The most tied pull requests listed under a failure on a base branch or a merge queue, the last merged; `total` counts them all. */
const TIED_MAX = 5;

export const failedCheckListSchema: InputSchema = {
  type: "object",
  properties: {
    pull_request: { type: "string", description: "Only this pull request's, those tied to it included: its number, or its address.", pattern: "^(#?[0-9]+|https?://\\S+)$" },
    id: { type: "string", description: "Only this failed check.", pattern: RECORD_ID },
    escaped_review: { type: "boolean", description: "true: only those whose commit the branch's latest review of it before the failure had passed, with or without a task in fixedBy." },
    ...periodFields("those that ended"),
    limit: { type: "integer", description: `At most this many; ${FAILED_CHECKS_PAGE} when left out.`, minimum: 1, maximum: FAILED_CHECKS_PAGE_MAX },
    offset: { type: "integer", description: "How many to skip, for the next page.", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  required: [],
  additionalProperties: false,
};

type RunRef = { id: string; outcome: string | null };
/** `kind` tells a docs task, which the planner writes with no worker run, from a code task. */
type TaskRef = { task: string; kind: string | null; title: string; workerRuns: RunRef[] };

/**
 * How the review's own tests (`pr_tests`) ended, at the failed commit, or at the head commits of the pull requests tied to a failure on a base branch or a merge queue, for each name in `failures`: the ending most of them share as
 * `rest`, the other names under theirs. `no_result`: no result of that commit is kept; `no_names`: `failures` holds none.
 */
export type ReviewTestsOfFailures = "no_result" | "no_names" | ({ rest: NamedOutcome } & { [ending in NamedOutcome]?: string[] });

function reviewTestsOf(failures: readonly string[] | null, keptResults: () => readonly TestOutcomes[]): ReviewTestsOfFailures {
  if (failures === null || failures.length === 0) return "no_names";
  const results = keptResults();
  if (results.length === 0) return "no_result";
  const byEnding = [...Map.groupBy(outcomesOfNames(results, failures), ([, ending]) => ending)].sort(([, a], [, b]) => b.length - a.length);
  const others = byEnding.slice(1).map(([ending, tests]) => [ending, tests.map(([name]) => name)]);
  return { rest: byEnding[0]![0], ...Object.fromEntries(others) };
}

/** Where a failure ran; one on a base branch or a merge queue has that branch, and its tied pull requests' addresses. */
type RanOn = { pullRequest: string | null; ranOn: FailedCheckPlace; branch?: string | null; pullRequests?: { total: number; addresses: string[] } };

const ranOnOf = ({ check, pullRequestUrl, pullRequests }: FailedCheckWorkWithoutRepeats): RanOn => ({
  pullRequest: pullRequestUrl,
  ranOn: check.ranOn,
  ...(check.pullRequestId === null ? { branch: check.branch, pullRequests: { total: pullRequests.length, addresses: pullRequests.slice(0, TIED_MAX).map(({ url }) => url) } } : {}),
});

/** One failed check with the local work it belongs to; its candidates are where it may come from, never who is to blame. */
export type FailedCheckView = RanOn & {
  id: string;
  name: string;
  /** Said, with the writer of the pull request, when a stranger opened it, or one of a merge queue's: `name`, `failures` and the names shared with other pull requests are then left out, as the stranger's code chose them. */
  textWithheld?: string;
  remoteAuthor?: string | null;
  authorAssociation?: string;
  conclusion: string;
  commit: string;
  endedAt: string | null;
  url: string | null;
  /** What failed inside it: its failed tests, or a code scan's alert titles. Null: not read yet; empty: it names none, or can no longer be read. */
  failures: string[] | null;
  reviewTests: ReviewTestsOfFailures;
  /** Whether the pull request, or one tied to it, is linked to a feature branch or a task, or the project's `account` opened it; null when that is not known. Apart from `linked`. */
  ours: boolean | null;
  linked: boolean;
  mayComeFrom: TaskRef[];
  passedAt: string | null;
  passedReviews: { id: string; at: string; reviewerRun: RunRef | null }[];
  /** The tasks started or reopened with this failure as their cause. */
  fixedBy: TaskRef[];
  /** How it ended; null when its pull requests ended and the syncer has not read them since. */
  ending: FailedCheckEnding | null;
  /** The first later pass of the same check on the pull request or the base branch, and the last one before the failure. */
  nextPass: CheckPass | null;
  lastPass: CheckPass | null;
  /** The other pull requests of the repo on which the same check failed on one of the same names, however it ended there; where either names none, those merged red or still red. Newest first. One with no `pullRequest` is a base branch, `branch`, while the check stayed red there. */
  repeats: { total: number; pullRequests: { failedCheck: string; pullRequest: string | null; branch?: string; ending: FailedCheckEnding | null; endedAt: string | null; sharedFailures: string[] }[] };
};

export type FailedCheckList = { failedChecks: FailedCheckView[]; total: number; more?: string; nextOffset?: number };

/** Whose a failure is: ours when one of its pull requests is linked to a feature branch or a task, by evidence too, or its author is one of the `account` setting's `logins`; not known with no account set, no pull request, or no author on a row. */
function isOurs(linked: boolean, authors: readonly (string | null)[], logins: ReadonlySet<string> | null): boolean | null {
  if (linked) return true;
  if (logins === null) return null;
  if (authors.some((author) => author !== null && logins.has(author.toLowerCase()))) return true;
  return authors.length === 0 || authors.includes(null) ? null : false;
}

function failedCheckView(work: FailedCheckWork, logins: ReadonlySet<string> | null, withholder: TextWithholder, keptResults: () => readonly TestOutcomes[]): FailedCheckView {
  const { check, pullRequests, linked, mayComeFrom, passedAt, passedReviews, fixedBy, ending, repeats } = work;
  const runRef = (run: CandidateTask["workerRuns"][number]): RunRef => ({ id: run.id, outcome: run.outcome });
  const clipped = (title: string): string => {
    const chars = Array.from(title);
    return chars.length <= CANDIDATE_TITLE_MAX ? title : `${chars.slice(0, CANDIDATE_TITLE_MAX - 1).join("")}…`;
  };
  const taskRef = ({ task, workerRuns }: CandidateTask): TaskRef => ({ task: task.id, kind: task.kind, title: clipped(task.title), workerRuns: workerRuns.map(runRef) });
  const names = withholder.checkNames(check);
  return {
    id: check.id,
    ...ranOnOf(work),
    ...names,
    conclusion: check.conclusion,
    commit: check.headCommit,
    endedAt: check.endedAt,
    url: check.url,
    reviewTests: reviewTestsOf(names.failures, keptResults),
    ours: isOurs(linked, pullRequests.map(({ author }) => author), logins),
    linked,
    mayComeFrom: mayComeFrom.map(taskRef),
    passedAt,
    passedReviews: passedReviews.map(({ id, at, run }) => ({ id, at, reviewerRun: run === null ? null : runRef(run) })),
    fixedBy: fixedBy.map(taskRef),
    ending,
    nextPass: check.nextPass,
    lastPass: check.lastPass,
    repeats: {
      total: repeats.length,
      pullRequests: repeats.slice(0, REPEATS_MAX).map((each) => ({ failedCheck: each.id, pullRequest: each.pullRequestUrl, ...(each.branch === null ? {} : { branch: each.branch }), ending: each.ending, endedAt: each.endedAt, sharedFailures: names.textWithheld === undefined ? each.sharedFailures : [] })),
    },
  };
}

/** The pull requests an agent named by number, which several repos can share, or by address; refuses one the record does not hold. */
function pullRequestsNamed(store: Store, named: string): string[] {
  const address = named.startsWith("http");
  const atAddress = address ? store.mirror.pullRequestAt(named.replace(/\/+$/, "")) : null;
  const ids = address ? (atAddress === null ? [] : [atAddress.id]) : store.mirror.pullRequestsNumbered(Number(named.replace("#", "")));
  if (ids.length === 0) throw new HandlerError("not_found", `the record holds no pull request ${named}; leave pull_request out to list the failed checks of all`);
  return ids;
}

export function failedCheckList(store: Store, _actor: Actor, input: unknown): FailedCheckList {
  const { pull_request, id, escaped_review, since, until, limit = FAILED_CHECKS_PAGE, offset = 0 } = validateInput<PeriodInput & { pull_request?: string; id?: string; escaped_review?: boolean; limit?: number; offset?: number }>("failed_check_list", failedCheckListSchema, input);
  if (id !== undefined && store.getFailedCheck(id) === null) throw new HandlerError("not_found", `no failed check ${id} in the record; failed_check_list with no id lists them`);
  const page = pageFailedCheckWork(store, { id, escapedReview: escaped_review, ...periodOf({ since, until }), pullRequestIds: pull_request === undefined ? undefined : pullRequestsNamed(store, pull_request), limit, offset });
  const logins = loginsByRepo(store);
  const withholder = new TextWithholder(store);
  // Several failures share a commit, and a result can be large, so each commit's are read once.
  const results = new Map<string, TestOutcomes[]>();
  const resultsAt = (commit: string): TestOutcomes[] => {
    const read = results.get(commit) ?? keptOutcomesAt(store.folder, commit);
    results.set(commit, read);
    return read;
  };
  // The review's tests ran at a pull request's head commit, never at a merge or a queue's combined commit.
  const failedChecks = page.checks.map((work) => failedCheckView(work, logins(work.check.repoId), withholder, () => work.pullRequests.flatMap(({ headCommit }) => (headCommit === null ? [] : resultsAt(headCommit)))));
  const next = offset + failedChecks.length;
  if (next >= page.total) return { failedChecks, total: page.total };
  return { failedChecks, total: page.total, more: `${page.total - next} more failed checks are not shown; list again with offset ${next} for the next ones.`, nextOffset: next };
}

// --- task_history -------------------------------------------------------------------------

export const taskHistorySchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id; or a question's, for its text and answer whole.", pattern: RECORD_ID },
    offset: { type: "integer", description: "How many entries of the trail to skip, or characters of the question's text, to read on.", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  required: ["id"],
  additionalProperties: false,
};

/** One command of a check run, as the trail shows it. */
export type CheckCommandView = {
  command: string;
  status: string;
  exitCode: number | null;
  /** How long it ran, in milliseconds; null when it never ran or never ended. */
  durationMs: number | null;
  /** The end of its output, as much as the record keeps. */
  outputTail: string;
  reason: string | null;
};

/**
 * One step of a task's trail. `what` says which: its start; a change (with the unfinished items of
 * the checklist, when a close was refused for them), a close (its state then,
 * with the commit) or an abandon (with the reason); the backup push after a close; a check run, which
 * is a close attempt; an agent run on it; a question such a run asked, with its answer once it has one; a review verdict or a waiver of its commit; a denial by
 * the gate that names it; a task started to replace it.
 */
export type TrailEntry =
  | { what: "start" | "change" | "close" | "abandon" | "push"; at: string; by: Actor; detail: Record<string, unknown> }
  | {
      what: "check_run";
      at: string;
      by: Actor;
      id: string;
      commit: string;
      endedAt: string | null;
      /** passed, failed or not_run; null while it has no end. */
      result: string | null;
      /** Why the close was refused, from the first command that did not pass; null when it passed or has no end. */
      refusal: string | null;
      commands: CheckCommandView[];
    }
  | { what: "run"; at: string; by: Actor; id: string; role: string; endedAt: string | null; outcome: string | null }
  | { what: "question"; at: string; by: Actor; id: string; run: string; question: string; options?: string[]; recommended?: string; answer: string | null; answeredBy: AnsweredBy | null; answeredAt: string | null; cut?: string }
  | { what: "review"; at: string; by: Actor; id: string; verdict: string; commit: string | null; findings: unknown[] }
  | { what: "waiver"; at: string; by: Actor; id: string; commit: string; reason: string }
  | { what: "gate_denial"; at: string; by: Actor; id: string; event: string; reason: string }
  | { what: "replaced_by"; at: string; by: Actor; task: string; title: string };

/** The most failed checks each list of a task's history names, the newest. */
const HISTORY_FAILED_CHECKS_MAX = 10;
type FailedCheckRef = RanOn & { id: string; name: string; conclusion: string; commit: string; failures: string[] | null; textWithheld?: string };
/** The failed checks of a task: those it was started or reopened to fix, and those it may have caused, a candidate and not blame. */
export type TaskFailedChecks = { startedToFix: FailedCheckRef[]; mayHaveCaused: FailedCheckRef[]; more: string };

/** `total` counts the whole trail's entries, and `nextOffset` is there when an answer's cap cut the trail; `failedChecks` is left out when the task has none. */
export type TaskHistory = { id: string; title: string; state: string; trail: TrailEntry[]; total: number; nextOffset?: number; failedChecks?: TaskFailedChecks };

const CLOSE_STATES: readonly string[] = [DONE, IN_REVIEW, APPROVED];

/** The checklist items a refused close left unfinished in the spec it stored, each by number and note; absent when there are none. */
function unfinishedOf(spec: unknown): { unfinished?: { item: number; note: string }[] } {
  if (typeof spec !== "string") return {};
  const { checklist = [] } = marksOf(storedSpec({ spec }).checklist);
  const unfinished = checklist.filter((mark) => !mark.done).map(({ item, note }) => ({ item, note }));
  return unfinished.length === 0 ? {} : { unfinished };
}

/** A task's own events: the start without its spec, which task_brief shows, then each change by what it did. */
function eventEntry(event: StoredEvent): TrailEntry {
  const { spec, ...detail } = event.data;
  if (event.type === "created") return { what: "start", at: event.at, by: event.actor, detail };
  const state = typeof event.data.state === "string" ? event.data.state : null;
  if (state === ABANDONED) return { what: "abandon", at: event.at, by: event.actor, detail };
  if (state !== null && CLOSE_STATES.includes(state)) return { what: "close", at: event.at, by: event.actor, detail };
  if (event.data.push_result !== undefined) return { what: "push", at: event.at, by: event.actor, detail };
  return { what: "change", at: event.at, by: event.actor, detail: { ...detail, ...unfinishedOf(spec) } };
}

function durationOf(startedAt: unknown, endedAt: unknown): number | null {
  if (typeof startedAt !== "string" || typeof endedAt !== "string") return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) ? ms : null;
}

function commandView(stored: unknown): CheckCommandView {
  const command = (typeof stored === "object" && stored !== null ? stored : {}) as Partial<CheckCommandResult>;
  return {
    command: typeof command.command === "string" ? command.command : "",
    status: typeof command.status === "string" ? command.status : "unknown",
    exitCode: typeof command.exitCode === "number" ? command.exitCode : null,
    durationMs: durationOf(command.startedAt, command.endedAt),
    outputTail: typeof command.outputTail === "string" ? command.outputTail : "",
    reason: typeof command.reason === "string" ? command.reason : null,
  };
}

function refusalOf(result: string | null, commands: readonly CheckCommandView[]): string | null {
  if (result === null || result === "passed") return null;
  const failed = commands.find((command) => command.status !== "passed");
  if (failed === undefined) return `the checks did not pass (${result})`;
  const how = failed.exitCode !== null ? `exited ${failed.exitCode}` : (failed.reason ?? "did not pass");
  return `\`${failed.command}\` ${how}`;
}

function checkRunEntry(check: CheckRun): TrailEntry {
  const commands = check.commands.map(commandView);
  return {
    what: "check_run",
    at: check.startedAt,
    by: check.createdBy,
    id: check.id,
    commit: check.commitSha,
    endedAt: check.endedAt,
    result: check.result,
    refusal: refusalOf(check.result, commands),
    commands,
  };
}

function questionEntry(asked: Question, by: Actor): TrailEntry {
  const { id, runId, options, recommended, askedAt, answeredBy, answeredAt } = asked;
  const { question, answer, cut } = shownTexts(asked);
  return { what: "question", at: askedAt, by, id, run: runId, question, ...(options === null ? {} : { options }), ...(recommended === null ? {} : { recommended }), answer, answeredBy, answeredAt, ...(cut === undefined ? {} : { cut }) };
}

/** The task's failed checks in a few fields each, with how to read the rest; null when it has none. */
function taskFailedChecks(store: Store, task: Task): TaskFailedChecks | null {
  const { startedToFix, mayHaveCaused } = failedChecksOfTask(store, task, { repeats: false });
  if (startedToFix.length + mayHaveCaused.length === 0) return null;
  const withholder = new TextWithholder(store);
  const refs = (works: readonly FailedCheckWorkWithoutRepeats[]): FailedCheckRef[] =>
    works.slice(0, HISTORY_FAILED_CHECKS_MAX).map((work) => ({ id: work.check.id, ...ranOnOf(work), ...withholder.checkNames(work.check), conclusion: work.check.conclusion, commit: work.check.headCommit }));
  const left = [startedToFix, mayHaveCaused].reduce((sum, works) => sum + Math.max(0, works.length - HISTORY_FAILED_CHECKS_MAX), 0);
  return {
    startedToFix: refs(startedToFix),
    mayHaveCaused: refs(mayHaveCaused),
    more: `${left === 0 ? "" : `${left} older ones are not shown. `}failed_check_list with id gives one's link, tasks, runs and review; with pull_request, every failure of that pull request.`,
  };
}

/** What task_history answers: a task's history, or the whole text of the question `id` names. */
export function taskOrQuestionHistory(store: Store, actor: Actor, input: unknown): TaskHistory | QuestionText {
  const { id, offset = 0 } = validateInput<{ id: string; offset?: number }>("task_history", taskHistorySchema, input);
  const question = store.questions.get(id.toUpperCase());
  if (question === null) return taskHistory(store, actor, input);
  requireShownTo(store, actor, question.runId);
  return questionText(question, offset);
}

/** The task's trail from `offset` on, oldest first, and its failed checks; refuses a task the record does not hold. */
export function taskHistory(store: Store, actor: Actor, input: unknown): TaskHistory {
  const { id, offset = 0 } = validateInput<{ id: string; offset?: number }>("task_history", taskHistorySchema, input);
  const task = requireTask(store, id);
  const hidden = runsHiddenFrom(store, actor);
  const runs = store.listTaskRuns(id).filter((run) => !hidden.includes(run.id));
  const askers = new Map(runs.map((run) => [run.id, run.createdBy]));
  const trail: TrailEntry[] = [
    ...store.history(id).map(eventEntry),
    ...store.listCheckRuns(id).map(checkRunEntry),
    ...runs.map((run): TrailEntry => ({ what: "run", at: run.startedAt, by: run.createdBy, id: run.id, role: run.role, endedAt: run.endedAt, outcome: run.outcome })),
    ...store.questions.ofTask(id).flatMap((question): TrailEntry[] => {
      const by = askers.get(question.runId);
      return by === undefined ? [] : [questionEntry(question, by)];
    }),
    ...store.listTaskReviews(id).map((review): TrailEntry => ({ what: "review", at: review.createdAt, by: review.createdBy, id: review.id, verdict: review.verdict, commit: review.commitSha, findings: review.findings })),
    ...store
      .listWaivers()
      .filter((waiver) => waiver.taskId === id)
      .map((waiver): TrailEntry => ({ what: "waiver", at: waiver.createdAt, by: waiver.createdBy, id: waiver.id, commit: waiver.commitSha, reason: waiver.reason })),
    ...store.gateDenialsNaming(id).map((denial): TrailEntry => ({ what: "gate_denial", at: denial.createdAt, by: denial.createdBy, id: denial.id, event: denial.event, reason: denial.reason ?? "" })),
    ...store
      .listTasks()
      .filter((other) => other.replaces === id)
      .map((other): TrailEntry => ({ what: "replaced_by", at: other.createdAt, by: other.createdBy, task: other.id, title: other.title })),
  ];
  // Stable: entries at the same moment keep the order above, the task's own event first.
  trail.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const failedChecks = taskFailedChecks(store, task);
  return { id: task.id, title: task.title, state: task.state, trail: trail.slice(offset), total: trail.length, ...(failedChecks === null ? {} : { failedChecks }) };
}
