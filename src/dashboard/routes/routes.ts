// The dashboard's API, path by path. Pages are read from the read-only connection; the user's
// changes to an issue go through the engine's own operations, acting as the user, so a change to
// a mirrored issue reaches its remote first, as the planner's does.
import { hostname } from "node:os";
import path from "node:path";
import { type Actor, briefly, HandlerError, type OperationContext, OPERATIONS, type RecordReadListener, type SessionSigns, type Store, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { dispatchBotobWakes, endUserNotice, hearingOf, MESSAGE_TEXT_MAX, reconcileBotobWakes, sendUserNotice, wakeAllFor } from "../../engine/index.ts";
import { type PinKind, pinListRow, unpinListRow } from "../../engine/index.ts";
import { createMilestone, editMilestone, setMilestoneState } from "../../engine/index.ts";
import type { AnsweredRemoteEdits, AnsweredTicks, IssueDetail, NoticeLimits, PinList, RecordVersion, RepoList, WriteToken } from "../answers/index.ts";
import type { GraphReads } from "../graph/index.ts";
import { fail, failure, HttpError, type Json, json, param, pick, readJson, type RouteRequest, type RequestGuard } from "../http/index.ts";
import { checkGranularity, type ComparedWith, type ConnectionReader, type PullRequestRefresher, clampLimit, type InsightFilters, type InsightScope, PAGE_PIN_LISTS, namesComparedWith, parseComparedWith, parseDeliveries, parseFilters, parseGranularity, parseMessageFilters, parsePeriod, parsePivot, parsePivotMeasure, parseRunFilters, parseRunSort, PeriodError, type RecordQueries, type RunFilters, TZ_OFFSET_MAX } from "../record/index.ts";
import { machineName, projectIdentity } from "./identity.ts";
import { issueOptions } from "./issue-options.ts";
import { madeOrKept } from "./kept-edit.ts";
import { labelsInForce, saveLabels } from "./labels.ts";
import { fieldsChangedOnRemote } from "./remote-fields.ts";
import { saveSyncChoice, syncChoice } from "./sync.ts";
import { saveTheme, themeInForce } from "./theme.ts";
import { saveTypes, typesInForce } from "./types.ts";
// web/assets/trustmybot-mark-dark.svg at 16, 32 and 48 pixels, for a browser that asks for /favicon.ico unprompted.
import faviconPath from "./favicon.ico" with { type: "file" };

/** The page's UTC offset in minutes east of UTC, `-new Date().getTimezoneOffset()`; 0 when it sends none. */
function tzOffsetOf(req: Request): number {
  const raw = param(req, "tz_offset");
  if (raw === null || raw === "") return 0;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || Math.abs(offset) > TZ_OFFSET_MAX) {
    throw new HttpError(400, "invalid_input", `tz_offset must be whole minutes east of UTC, from -${TZ_OFFSET_MAX} to ${TZ_OFFSET_MAX}, got ${JSON.stringify(raw)}`);
  }
  return offset;
}

/** What `parse` reads from a request's parameters, a period or a range of days it refuses answered as invalid input. */
function refusingPeriods<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof PeriodError) throw new HttpError(400, "invalid_input", error.message);
    throw error;
  }
}

/** The runs the Runs & Gates reads keep, from the parameters the page's own address names its filters and search by. */
const runFiltersOf = (req: Request): RunFilters => refusingPeriods(() => parseRunFilters(new URL(req.url).searchParams, tzOffsetOf(req)));

/** The deliveries the Tasks read keeps, from `delivery`, repeated. */
const deliveriesOf = (req: Request) => refusingPeriods(() => parseDeliveries(new URL(req.url).searchParams.getAll("delivery")));

/** How many rows of the list the page already shows, 0 when it sends none. */
function offsetOf(req: Request): number {
  const raw = param(req, "offset") || "0";
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, "invalid_input", `offset must be a whole number, 0 or above, got ${JSON.stringify(raw)}`);
  return offset;
}

/** What the New issue form sends to issue_create. */
const NEW_ISSUE_FIELDS = ["title", "body", "form", "fields", "repo", "milestone", "priority", "type", "labels"];

/** The tokens of the values on the remote the user was shown and replaces. */
const KEEP_MINE = "replace_remote";

/** What the issue page sends to issue_update; `labels` and `assignees` each replace the list, and `state` and `status` come from an answer to a conflict over them. */
const EDITED_ISSUE_FIELDS = ["title", "body", "milestone", "labels", "assignees", "type", "priority", "state", "status", "link", "unlink", KEEP_MINE, "take_remote"];

/** Names, by field, the value the page edited a new one from, which the engine merges with what changed since. */
const EDITED_FROM = "base";

/** Whether every field an edit sets names the value it was edited from, so that none replaces a value the user was not shown. */
function isMergedWhole(body: Json): boolean {
  const base = body[EDITED_FROM];
  if (typeof base !== "object" || base === null) return false;
  return EDITED_ISSUE_FIELDS.every((field) => body[field] === undefined || Object.hasOwn(base, field));
}

/** What the Milestones pages send for a new milestone, and for a change to one. */
const NEW_MILESTONE_FIELDS = ["title", "description", "due_on", "repo"];
const EDITED_MILESTONE_FIELDS = ["title", "description", "due_on"];

/** The body as sent, refused where it holds another field: `said` is the planner's to pass, never a page's. */
function onlyWith(field: string, body: Json): Json {
  const others = Object.keys(body).filter((name) => name !== field);
  if (others.length > 0) throw new HttpError(400, "invalid_input", `send ${field} alone, not ${others.join(", ")}`);
  return body;
}

type Handler = (req: RouteRequest) => Response | Promise<Response>;

/**
 * What a change needs: one to an issue, with `fresh`, the `updated_at` the page read, which may be
 * an older one where `mayBeOlder` says so of the change; one to a
 * milestone, always that; a pin names the list in its path, not an issue; a code graph build or update
 * names its repo in the body, a new issue or milestone has no id yet, a setting names no record, `answers` name
 * their records in the body, each with what the engine checks it by, and a notice only ends, which the engine
 * refuses once it is over.
 */
type WriteOptions = { readonly fresh: boolean; readonly mayBeOlder?: (body: Json) => boolean } | { readonly milestone: true } | { readonly create: true } | { readonly pin: true } | { readonly build: true } | { readonly setting: true } | { readonly answers: true } | { readonly notice: true };

/**
 * What a read does about the remote first: `wait` tells the listener and waits briefly for its
 * poll, `start` tells it and answers at once, `none` reads what never comes from the remote.
 */
type Pull = "wait" | "start" | "none";

export class DashboardRoutes {
  private readonly machine = machineName(hostname());

  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly queries: RecordQueries,
    private readonly guard: RequestGuard,
    private readonly graph: GraphReads,
    private readonly pullRequests: PullRequestRefresher,
    /** Where the operations run, and how a change reaches a mirrored issue's remote. */
    private readonly context: OperationContext,
    /** Told before a page's data is read: the command line hands it the syncer's trigger. */
    private readonly onRecordRead?: RecordReadListener,
    /** Reads the sessions whose tool server runs on this machine: the command line hands it the updater's leases. */
    private readonly connections?: ConnectionReader,
  ) {}

  /** Every route, with `page` served at the root. */
  table<Page>(page: Page) {
    const q = this.queries;
    const refreshed = <T>(read: () => T) => (this.pullRequests.refresh(), read());
    const limit = (req: Request) => clampLimit(param(req, "limit"));
    // A post one of these queues starts a poll that is due, and never waits for it.
    const issueWrites: OperationContext = { ...this.context, onPostQueued: () => void this.recordRead(false) };
    const update = async (id: string, input: Record<string, unknown>) => madeOrKept(input, await OPERATIONS.issue_update.run(this.store, this.actor, { id, ...input }, issueWrites));
    const answered = async <T>(answer: Promise<T>): Promise<T> => {
      const result = await answer;
      void this.recordRead(false);
      return result;
    };
    const pinRepo = (kind: PinKind, id: string) => q.pinRepo(kind, id);
    return {
      "/": page,
      "/favicon.ico": () => new Response(Bun.file(faviconPath), { headers: { "content-type": "image/x-icon" } }),
      "/api/token": this.read((): WriteToken => ({ token: this.guard.token }), "none"),
      // The open page asks this again and again: it starts a poll that is due and never waits for
      // it, and the page reads its data again once the poll has changed the record.
      "/api/version": this.read((): RecordVersion => ({ data_version: q.dataVersion() }), "start"),
      "/api/summary": this.read((req) => q.attention.summary(this.repoOf(req))),
      "/api/issues": this.read((req) => q.issues(this.repoOf(req))),
      // What the New issue form offers for its repo, and the issue it saves, recorded as the user's.
      "/api/issues/new": {
        GET: this.read((req) => issueOptions(this.store, this.actor, this.context, q, this.repoOf(req), param(req, "account"))),
        POST: this.write((_, body) => OPERATIONS.issue_create.run(this.store, this.actor, pick(body, NEW_ISSUE_FIELDS), issueWrites), { create: true }),
      },
      "/api/issues/:id": this.read(async (req): Promise<IssueDetail | null> => {
        const detail = refreshed(() => q.issueDetail(req.params.id!));
        return detail && { ...detail, changed_on_remote: await fieldsChangedOnRemote(q, this.actor, this.context, detail.issue) };
      }),
      "/api/milestones": this.read((req) => q.milestones(this.repoOf(req))),
      "/api/milestones/:id": this.read((req) => q.milestoneDetail(req.params.id!)),
      "/api/milestones/new": { POST: this.write((_, body) => createMilestone(this.store, this.actor, pick(body, NEW_MILESTONE_FIELDS), this.context), { create: true }) },
      "/api/milestones/:id/edit": { POST: this.write((id, body) => editMilestone(this.store, this.actor, { ...pick(body, EDITED_MILESTONE_FIELDS), id }), { milestone: true }) },
      "/api/milestones/:id/close": { POST: this.write((id) => setMilestoneState(this.store, this.actor, { id, state: "closed" }), { milestone: true }) },
      "/api/milestones/:id/reopen": { POST: this.write((id) => setMilestoneState(this.store, this.actor, { id, state: "open" }), { milestone: true }) },
      // The project's one label list and the user's edit of it; the repo filter counts only where each repo follows its own remote.
      "/api/labels": {
        GET: this.read((req) => labelsInForce(this.store, this.context.projectDir, q, this.repoOf(req))),
        POST: this.write((_, body) => saveLabels(this.store, this.actor, body), { setting: true }),
      },
      // The project's issue types and the user's edit of them, as the labels are.
      "/api/types": {
        GET: this.read((req) => typesInForce(this.store, q, this.repoOf(req))),
        POST: this.write((_, body) => saveTypes(this.store, this.actor, body), { setting: true }),
      },
      // What tmb sends to the remote and what waits to go, the same whatever repo is chosen, and the user's edit of it.
      "/api/sync": {
        GET: this.read(() => syncChoice(this.store)),
        POST: this.write((_, body) => saveSyncChoice(this.store, this.actor, body), { setting: true }),
      },
      // The page's Theme settings, the project's own, and the user's change of one.
      "/api/theme": {
        GET: this.read(() => themeInForce(this.store), "none"),
        POST: this.write((_, body) => saveTheme(this.store, this.actor, body), { setting: true }),
      },
      "/api/identity": this.read((req) => projectIdentity(this.store, this.machine, param(req, "account")), "none"),
      "/api/tasks": this.read((req) => refreshed(() => q.tasks(this.repoOf(req), deliveriesOf(req)))),
      "/api/tasks/:id": this.read((req) => refreshed(() => q.taskDetail(req.params.id!))),
      // The pull requests as the syncer mirrors them: read only, whatever they are tied to.
      "/api/pull-requests": this.read((req) => refreshed(() => q.pullRequests(this.repoOf(req)))),
      "/api/pull-requests/:id": this.read((req) => refreshed(() => q.pullRequestDetail(req.params.id!))),
      "/api/runs": this.read((req) => q.runs(limit(req), this.repoOf(req), runFiltersOf(req))),
      "/api/run-list": this.read((req) => q.runList({ filters: runFiltersOf(req), sort: parseRunSort(new URL(req.url).searchParams), offset: offsetOf(req) }, this.repoOf(req))),
      "/api/run-totals": this.read((req) => q.runTotals(tzOffsetOf(req), this.repoOf(req), runFiltersOf(req))),
      "/api/needs-attention": this.read((req) => q.attention.needsAttention(this.context.projectDir, this.repoOf(req))),
      "/api/live-activity": this.read((req) => q.attention.liveActivity(this.repoOf(req))),
      "/api/live": this.read((req) => {
        const { projectDir, activity } = this.context;
        return q.attention.liveWork(path.basename(projectDir), this.repoOf(req), activity && { projectDir, probe: activity }, this.connections?.());
      }),
      // What planner sessions and the user tell each other, never from the remote.
      "/api/messages": this.read((req) => q.messageThreads(this.sessionSigns(), parseMessageFilters(new URL(req.url).searchParams), offsetOf(req)), "none"),
      "/api/messages/:id": this.read((req) => this.readMessageThread(req.params.id!), "none"),
      // The user's notice to every planner session, and its end.
      "/api/broadcasts": {
        GET: this.read((): NoticeLimits => ({ text_max: MESSAGE_TEXT_MAX }), "none"),
        POST: this.write((_, body) => this.sendNotice(body), { create: true }),
      },
      "/api/broadcasts/:id/end": { POST: this.write((id) => endUserNotice(this.store, this.actor, id), { notice: true }) },
      "/api/run-measures/sessions": this.read((req) => q.sessionMeasures(limit(req), this.repoOf(req), runFiltersOf(req))),
      "/api/run-measures/days": this.read((req) => q.dayMeasures(tzOffsetOf(req), limit(req), this.repoOf(req), runFiltersOf(req))),
      "/api/insights/tokens": this.read((req) => q.insights.insightTokens(this.insightScopeOf(req))),
      "/api/insights/time": this.read((req) => q.insights.insightTime(this.insightScopeOf(req))),
      "/api/insights/quality": this.read((req) => q.insights.insightQuality(this.insightScopeOf(req))),
      "/api/insights/flow": this.read((req) => refreshed(() => q.insights.insightFlow(this.context.projectDir, this.insightScopeOf(req), param(req, "milestone") || undefined))),
      "/api/insights/throughput": this.read((req) => q.insights.insightThroughput(this.insightScopeOf(req))),
      "/api/insights/task-tokens": this.read((req) => {
        const scope = this.insightScopeOf(req);
        return q.insights.insightTaskTokens(scope, this.namedComparedWith(req, scope.tzOffset));
      }),
      "/api/insights/tools": this.read((req) => q.insights.insightTools(this.insightScopeOf(req))),
      "/api/insights/outcomes": this.read((req) => q.insights.insightOutcomes(this.insightScopeOf(req))),
      "/api/insights/checks": this.read((req) => q.insights.insightChecks(this.insightScopeOf(req))),
      "/api/insights/work-mix": this.read((req) => q.insights.insightWorkMix(this.insightScopeOf(req), param(req, "label_group") || undefined)),
      "/api/insights/models": this.read((req) => {
        const scope = this.insightScopeOf(req);
        return q.insights.insightModels(scope, this.namedComparedWith(req, scope.tzOffset));
      }),
      "/api/insights/explore": this.read((req) => {
        const scope = this.insightScopeOf(req);
        return q.insights.insightExplore(scope, this.chosenOf(req, parsePivot), this.namedComparedWith(req, scope.tzOffset));
      }),
      "/api/insights/change-impact": this.read((req) => q.insights.insightChangeImpact(this.insightScopeOf(req), this.chosenOf(req, parsePivotMeasure))),
      "/api/insights/hosts": this.read((req) => q.insights.insightHosts(this.insightScopeOf(req))),
      "/api/insights/cost": this.read((req) => q.insights.insightCost(this.insightScopeOf(req))),
      "/api/insights/summary": this.read((req) => {
        const scope = this.insightScopeOf(req);
        const compared = this.namedComparedWith(req, scope.tzOffset);
        return refreshed(() => q.insights.insightSummary(this.context.projectDir, scope, compared));
      }),
      "/api/insights/prompts": this.read((req) => q.insights.insightPrompts(this.insightScopeOf(req))),
      "/api/insights/filters": this.read((req) => q.insights.insightFilterOptions(this.insightScopeOf(req))),
      "/api/insights/compare": this.read((req) => {
        const scope = this.insightScopeOf(req);
        return q.insights.insightCompare(scope, this.comparedWith(req, scope.tzOffset));
      }),
      "/api/checks": this.read((req) => q.checkRuns(limit(req), this.repoOf(req))),
      "/api/failed-checks": this.read((req) => q.failedChecks(limit(req), this.repoOf(req))),
      "/api/gate-decisions": this.read((req) => q.gateDecisions({ search: (param(req, "q") ?? "").trim(), sort: param(req, "sort") ?? "", desc: param(req, "order") !== "asc", offset: offsetOf(req) }, this.repoOf(req))),
      // The repos whose graphs the Code page can show: none in a project of one repo, which opens
      // straight on its graph.
      "/api/graph/repos": this.read((): RepoList => {
        const repos = workspaceRepos(this.store);
        return { repos: repos === null ? [] : workingRepos(repos) };
      }),
      // The commit the graph is at and whether a build of it runs, so the page can say what it waits for.
      "/api/graph/status": (req: RouteRequest) => this.graph.status(req),
      // Each repo's card on the Code Graph's first screen, from its graph as last indexed: asks for no build.
      "/api/graph/repo-cards": (req: RouteRequest) => this.graph.repoCards(req),
      // Each repo's build here, whoever asked for it: queued, running since when, or how it ended.
      "/api/graph/builds": (req: RouteRequest) => this.graph.buildList(req),
      "/api/graph/build": { POST: this.write((_, body) => this.graph.builds.start(body), { build: true }) },
      // Each repo's `tmb index` that its Update button started: running since when, or how it ended.
      "/api/graph/updates": (req: RouteRequest) => this.graph.updateList(req),
      "/api/graph/update": { POST: this.write((_, body) => this.graph.updates.start(body), { build: true }) },
      "/api/graph/update/stop": { POST: this.write((_, body) => this.graph.updates.stop(body), { build: true }) },
      "/api/graph/tree": this.graph.route((graph, req) => graph.tree(param(req, "path") ?? ".")),
      // The named parts of the code, which the page's search limits itself to; asks for no build.
      "/api/graph/areas": this.graph.route((graph) => graph.areas(), { asksForBuild: false }),
      // The top areas with the links between them, where the page opens.
      "/api/graph/area-map": this.graph.route((graph) => graph.areaMap()),
      // One area and one concept with what is around it; neither asks for a build.
      "/api/graph/area": this.graph.route((graph, req) => graph.area(param(req, "name")?.trim() ?? ""), { asksForBuild: false }),
      "/api/graph/concept": this.graph.route((graph, req) => graph.concept(param(req, "name")?.trim() ?? ""), { asksForBuild: false }),
      // The whole layer's files and the proven edges between them, which the page lays out itself.
      "/api/graph/files": this.graph.route((graph) => graph.files()),
      "/api/graph/file": this.graph.route((graph, req) => graph.file(param(req, "path") ?? "")),
      "/api/graph/function": this.graph.route((graph, req) => graph.functionByName(param(req, "path") ?? "", param(req, "name") ?? "")),
      "/api/graph/function/:id": this.graph.route((graph, req) => (/^\d+$/.test(req.params.id!) ? graph.functionView(Number(req.params.id)) : null)),
      "/api/graph/search": this.graph.route((graph, req) => graph.search(param(req, "q") ?? "", param(req, "area")?.trim() || undefined)),
      // The named SQL databases, and one database's entity-relationship diagram; no name, or a
      // blank one, reads the tables in no named database.
      "/api/graph/databases": this.graph.route((graph) => graph.databases()),
      "/api/graph/database": this.graph.route((graph, req) => graph.diagram(param(req, "name")?.trim() || undefined)),
      "/api/issues/:id/edit": {
        POST: this.write((id, body) => update(id, pick(body, [...EDITED_ISSUE_FIELDS, EDITED_FROM])), { fresh: true, mayBeOlder: isMergedWhole }),
      },
      "/api/issues/:id/comment": {
        POST: this.write((id, body) => OPERATIONS.issue_note.run(this.store, this.actor, { issue_id: id, kind: body.kind ?? "note", body: body.body }, issueWrites), { fresh: false }),
      },
      "/api/issues/:id/close": { POST: this.write((id, body) => update(id, { ...pick(body, [KEEP_MINE]), state: "closed" }), { fresh: true }) },
      "/api/issues/:id/reopen": { POST: this.write((id, body) => update(id, { ...pick(body, [KEEP_MINE]), state: "open" }), { fresh: true }) },
      // The user's answers to what somebody else did on the remote to their texts: whose text stays, and which ticks count.
      "/api/remote-edits": this.read((req) => q.editedTitles(this.repoOf(req))),
      "/api/remote-edits/answer": { POST: this.write((_, body): Promise<AnsweredRemoteEdits> => answered(OPERATIONS.issue_answer_edits.run(this.store, this.actor, onlyWith("answers", body), issueWrites)), { answers: true }) },
      "/api/ticks/confirm": { POST: this.write((_, body): Promise<AnsweredTicks> => answered(OPERATIONS.issue_confirm_ticks.run(this.store, this.actor, onlyWith("ids", body), issueWrites)), { answers: true }) },
      "/api/pins/:list": this.read((req) => q.pins(this.pinListOf(req.params.list!), this.repoOf(req)), "none"),
      "/api/pins/:list/pin": { POST: this.write((list, body) => pinListRow(this.store, this.actor, this.pinListOf(list), body, pinRepo), { pin: true }) },
      "/api/pins/:list/unpin": { POST: this.write((list, body) => unpinListRow(this.store, this.actor, this.pinListOf(list), body, pinRepo), { pin: true }) },
    };
  }

  /**
   * An Insights read's period, filters, offset and repo from its parameters: `days` (7, 30, 90 or
   * all) or `from` and `to`, today being today at `tz_offset`; `role`, `vendor`, `family`, `model`, `model_id`
   * and `effort`, each repeated, `~none` for runs that name none, `billing`, by its name, and `intent`, an issue id, `~none` for
   * what belongs to no intent; `by`, week, day or, for a period
   * of three days at most, hour, for what a chart over time draws a column for, by the period's length when left out. What they cannot name is refused, never widened.
   */
  private insightScopeOf(req: Request): InsightScope {
    const tzOffset = tzOffsetOf(req);
    const params = new URL(req.url).searchParams;
    return refusingPeriods(() => {
      const period = parsePeriod({ days: params.get("days"), from: params.get("from"), to: params.get("to") }, this.queries.insights.today(tzOffset));
      const granularity = parseGranularity(params.get("by"));
      checkGranularity(granularity, [period]);
      return { period, filters: this.filtersOf(req), tzOffset, repo: this.repoOf(req), granularity };
    });
  }

  /** What tells which sessions are open now. */
  private sessionSigns(): SessionSigns {
    const { projectDir, activity } = this.context;
    return { ...(activity && { activity: { projectDir, probe: activity } }), ...(this.connections && { connections: this.connections }) };
  }

  private readMessageThread(id: string) {
    const signs = this.sessionSigns();
    const { projectDir, sessionWakers, botobService } = this.context;
    if (botobService !== undefined) {
      const messageIds = new Set(this.store.messages.thread(id).map((message) => message.id));
      if (messageIds.size > 0 && this.store.botobDelivery.pendingReceipts().some((route) => messageIds.has(route.messageId))) {
        reconcileBotobWakes(this.store, projectDir, signs, botobService, { messageIds });
      }
    }
    return this.queries.messageThread(signs, (session) => hearingOf(projectDir, session, sessionWakers), id);
  }

  private sendNotice({ text, replaces }: Json) {
    const signs = this.sessionSigns();
    const { projectDir, sessionWakers, botobService } = this.context;
    const dispatch = botobService === undefined ? undefined : { projectDir, provider: botobService };
    const sent = sendUserNotice(this.store, this.actor, signs, text, replaces, dispatch);
    const evidence = botobService === undefined ? [] : dispatchBotobWakes(this.store, sent.id, projectDir, signs, botobService);
    wakeAllFor(this.store, projectDir, sent.id, signs, sessionWakers);
    return evidence.length === 0 ? sent : { ...sent, botob_delivery: evidence };
  }

  /** The runs a read keeps, from `role`, `vendor`, `family`, `model`, `model_id`, `effort`, `billing` and `intent`, each repeated, `~none` for runs that name none. */
  private filtersOf(req: Request): InsightFilters {
    const params = new URL(req.url).searchParams;
    return parseFilters((name) => params.getAll(name));
  }

  /** What `parse` reads of the request's parameters, a name it does not allow refused with 400. */
  private chosenOf<T>(req: Request, parse: (params: URLSearchParams) => T): T {
    return refusingPeriods(() => parse(new URL(req.url).searchParams));
  }

  /** The periods compared with the read's own, from their parameters: Period 1, the 30 days before the last 30 when none names it, and Periods 3 and on. */
  private comparedWith(req: Request, tzOffset: number): ComparedWith {
    return this.chosenOf(req, (params) => {
      const compared = parseComparedWith(params, this.queries.insights.today(tzOffset));
      checkGranularity(parseGranularity(params.get("by")), [compared.baseline, ...compared.later]);
      return compared;
    });
  }

  /** The same for a read that compares only when its parameters name a period to compare with. */
  private namedComparedWith(req: Request, tzOffset: number): ComparedWith | undefined {
    return namesComparedWith(new URL(req.url).searchParams) ? this.comparedWith(req, tzOffset) : undefined;
  }

  /**
   * The repo a page's read narrows to, by its name in the workspace, from the `repo` parameter; none
   * reads every repo. A name that is no working repo of the workspace is refused, never ignored.
   */
  private repoOf(req: Request): string | undefined {
    const named = param(req, "repo");
    if (named === null || named === "") return undefined;
    const repos = workspaceRepos(this.store);
    if (repos === null) throw new HttpError(404, "not_found", `no repo ${JSON.stringify(named)}: this project is one repo, so its reads name none`);
    const working = workingRepos(repos);
    if (!working.includes(named)) throw new HttpError(404, "not_found", `no repo ${JSON.stringify(named)} in this workspace; its repos are ${working.join(", ")}`);
    return named;
  }

  /** The list a pin read or change names in its path; one that is no list with pins is refused. */
  private pinListOf(named: string): PinList {
    const list = PAGE_PIN_LISTS.find((candidate) => candidate === named);
    if (list === undefined) throw new HttpError(404, "not_found", `no list ${JSON.stringify(named)} to pin rows on; the lists are ${PAGE_PIN_LISTS.join(", ")}`);
    return list;
  }

  /** A read of the record, after the remote's changes when its poll ends within the wait; null is a 404. */
  private read(handler: (req: RouteRequest) => unknown, pull: Pull = "wait"): Handler {
    return async (req) => {
      try {
        this.guard.checkHost(req);
        if (pull !== "none") await this.recordRead(pull === "wait");
        const body = await handler(req);
        return body === null ? fail(404, "not_found", "no such record") : json(body);
      } catch (error) {
        return failure(error);
      }
    };
  }

  /** Tells the listener the record is read; a poll that is slow or fails never holds up or fails the page. */
  private async recordRead(wait: boolean): Promise<void> {
    try {
      const work = this.onRecordRead?.(this.context.projectDir);
      if (wait) await briefly(work);
      else if (work !== undefined) void work.catch(() => undefined);
    } catch {
      // The record answers as it is.
    }
  }

  /**
   * A new issue, milestone or notice, a change to one or a pin, run through the engine's operation, a code
   * graph build or update, or a setting; a change to an issue or a milestone is refused when it moved on since
   * the page read it.
   */
  private write(change: (id: string, body: Json) => unknown, options: WriteOptions): Handler {
    return async (req) => {
      try {
        this.guard.checkHost(req);
        this.guard.checkToken(req);
        const body = await readJson(req);
        if ("pin" in options) return json(await change(req.params.list!, body));
        if ("build" in options || "create" in options || "setting" in options || "answers" in options) return json(await change("", body));
        const id = req.params.id!;
        if ("notice" in options) return json(await change(id, body));
        const kind = "milestone" in options ? "milestone" : "issue";
        const held = "milestone" in options ? this.store.milestones.getMilestone(id) : this.store.getIssue(id);
        if (!held) throw new HandlerError("not_found", `no ${kind} ${id} in the record`);
        const fresh = "milestone" in options || options.fresh;
        if (fresh && typeof body.updated_at !== "string") {
          throw new HttpError(400, "invalid_input", `send the ${kind}'s updated_at as the page read it`);
        }
        const mayBeOlder = "fresh" in options && options.mayBeOlder?.(body) === true;
        if (fresh && !mayBeOlder && body.updated_at !== held.updatedAt) {
          throw new HttpError(409, "stale", `the ${kind} changed since this page read it; reload to see the change`);
        }
        return json(await change(id, body));
      } catch (error) {
        return failure(error);
      }
    };
  }
}
