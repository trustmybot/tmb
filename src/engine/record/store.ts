// The record store: one facade over the event log and a repository per record area. Every
// write appends one event and applies it to the projections in the same transaction; reads
// come from the projections and return small pieces.
import type { Database } from "bun:sqlite";
import path from "node:path";
import { AccountRepository } from "./accounts.ts";
import type { Actor, Role, RoleName } from "./actor.ts";
import {
  type ActiveFreeze,
  AuditRepository,
  type FeedbackReport,
  type GateAnswer,
  type GateDecision,
  type ImportEntry,
  type NewFeedbackReport,
  type NewRoleChange,
  type NewProjectRole,
  type NewSettingChange,
  type ProjectRole,
  ProjectRoleRepository,
  type RoleChange,
  RoleChangeRepository,
  type SettingChange,
  SettingChangeRepository,
} from "./audit.ts";
import { ConversationRepository } from "./conversations.ts";
import { DecisionLinkRepository } from "./decision-links.ts";
import { DeliveryRepository } from "./deliveries.ts";
import { BotobDeliveryRepository } from "./botob-delivery.ts";
import { type Doc, type DocChanges, DocRepository, type NewDoc } from "./docs.ts";
import { type EntryDetail, EventLog } from "./event-log.ts";
import { type Extension, type ExtensionFilter, ExtensionRepository, type NewExtensionInstall } from "./extensions.ts";
import { type FailedCheck, FailedCheckRepository, type NewFailedCheck } from "./failed-checks.ts";
import { PassedCheckRepository } from "./passed-checks.ts";
import { PullRequestCommitRepository } from "./pull-request-commits.ts";
import { PullRequestTaskRepository } from "./pull-request-tasks.ts";
import { PullRequestReviewRepository } from "./pull-request-reviews.ts";
import { ReleaseRepository } from "./releases.ts";
import { type Feature, type FeatureChanges, FeatureRepository, type NewFeature, type NewSuiteRun, type RecordedSuiteRun } from "./features.ts";
import {
  type Comment,
  type Issue,
  type IssueChanges,
  type IssueOrder,
  IssueRepository,
  type IssuePage,
  type IssueState,
  type IssueMilestone,
  type IssueSummary,
  type NewComment,
  type NewIssue,
  type SearchHit,
} from "./issues.ts";
import { LabelRepository } from "./labels.ts";
import { MessageRepository } from "./messages.ts";
import { MilestoneRepository } from "./milestones.ts";
import { MirrorRepository } from "./mirror.ts";
import { PriceRepository } from "./prices.ts";
import { type PullRequest, pullRequestById, pullRequestsOfIssue, type UngatedPullRequest, ungatedMergedPullRequests } from "./pull-requests.ts";
import { detailsPending, hasDevelopment, type OpenPullRequest, openPullRequests, repoNameById } from "./required-reads.ts";
import { findRepoIdOfName, recordRepoRoot, renameRepoRow, repoIdOfName, repoRootOfName } from "./repos.ts";
import type { RecordKind, StoredEvent } from "./projections.ts";
import { type RecordFill, recordFill } from "./record-fill.ts";
import { PendingChangeRepository } from "./pending-changes.ts";
import { PendingPostRepository } from "./pending-posts.ts";
import { RemoteEditRepository } from "./remote-edits.ts";
import { LocalRunRepository } from "./local-runs.ts";
import { ModelRequestRepository } from "./model-requests.ts";
import { RequestReportRepository } from "./request-reports.ts";
import { type RequestReading, UsageRecorder } from "./usage-recorder.ts";
import { addModelsNamedBy, ModelRepository } from "./models.ts";
import { QuestionRepository } from "./questions.ts";
import { RemoteGuardRepository } from "./remote-guards.ts";
import { type NewReview, type NewReviewMark, type NewWaiver, type Review, type ReviewMark, ReviewRepository, type WaiverEntry } from "./reviews.ts";
import type { UsualDuration } from "./run-durations.ts";
import type { HostProcess, HostRunReading } from "./host-report.ts";
import { type CallBind, type CheckRun, type CheckRunEnd, type MeasureGaps, type NewCheckRun, type NewRun, type Run, type RunAsked, type RunEnd, type RunFilter, type RunPage, RunRepository, type RunUsage, type StartOptions } from "./runs.ts";
import { type NewSession, type Session, type SessionFacts, SessionRepository } from "./sessions.ts";
import { ComparedCommitsRepository } from "./compared-commits.ts";
import { StartChecksRepository } from "./start-checks.ts";
import { SessionWorkRepository } from "./session-work.ts";
import type { ModelUsage } from "./usage.ts";
import type { Billing, ExtensionKind, IssueLinkKind, IssueLinkStage, IssueStatus } from "./values.ts";
import { type ClosedTaskCommit, type NewTask, type Task, type TaskChanges, TaskRepository } from "./tasks.ts";

export type { EntryDetail } from "./event-log.ts";
export * from "./accounts.ts";
export * from "./audit.ts";
export * from "./docs.ts";
export * from "./extensions.ts";
export * from "./failed-checks.ts";
export * from "./pull-request-reviews.ts";
export * from "./features.ts";
export * from "./issues.ts";
export * from "./labels.ts";
export * from "./milestones.ts";
export * from "./mirror.ts";
export * from "./prices.ts";
export * from "./reviews.ts";
export * from "./host-report.ts";
export * from "./runs.ts";
export * from "./sessions.ts";
export * from "./tasks.ts";
export * from "./usage.ts";

export { SHAPE_WRITER_KEY, type ShapeWriter } from "./newer-record.ts";
/** The key under which the record keeps the newest event up to which the changes made outside the planners' chats, and those that wait for the remote, were routed to their sessions. */
export const ROUTED_KEY = "routed_through";
/** The key an older tmb kept the newest event under that it told any planner of: the first routing starts there and removes it. */
export const PLANNER_TOLD_KEY = "planner_told_through";
/** The key an older tmb kept the newest event under up to which it told any planner of the changes that wait for the remote: the first routing starts them there and removes it. */
export const PENDING_TOLD_KEY = "pending_told_through";
/**
 * The key under which the record remembers that tmb wrote the project's config file once, so a
 * file deleted since reads as defaults instead of bringing the old setting rows back.
 */
export const CONFIG_FILE_WRITTEN_KEY = "config_file_written";

export class Store {
  private readonly log: EventLog;
  // One list of undos per open transaction, the innermost last; a committed one's pass to its parent.
  private readonly rollbackUndos: (() => void)[][] = [];
  readonly issues: IssueRepository;
  /** The links from decisions and notes to what they concern. */
  readonly decisionLinks: DecisionLinkRepository;
  /** Milestones the record itself makes and changes; `mirror` writes those of the remote. */
  readonly milestones: MilestoneRepository;
  /** The labels of each repo on the remote, with their colors: the syncer writes them. */
  readonly labels: LabelRepository;
  readonly tasks: TaskRepository;
  readonly features: FeatureRepository;
  readonly runs: RunRepository;
  /** The model IDs the runs and sessions name, and the exact builds of the local ones. */
  readonly models: ModelRepository;
  /** The build, server, settings, computer and speed of each run a local server served. */
  readonly localRuns: LocalRunRepository;
  /** The questions roles asked the planner in the middle of a run (trustmybot/tmb#1167). */
  readonly questions: QuestionRepository;
  readonly reviews: ReviewRepository;
  readonly settingChanges: SettingChangeRepository;
  readonly roleChanges: RoleChangeRepository;
  readonly projectRoles: ProjectRoleRepository;
  readonly audit: AuditRepository;
  /** The rows mirrored from the remote and where each poll stopped: the syncer writes them, and a change tmb first made on the remote. */
  readonly mirror: MirrorRepository;
  /** The failed checks of pull requests, base branches and merge queues (trustmybot/tmb#864): the syncer adds them. */
  readonly failedChecks: FailedCheckRepository;
  /** The passed checks of pull requests linked to local work: the syncer adds them. */
  readonly passedChecks: PassedCheckRepository;
  /** The reviews of pull requests on the remote; tmb's own reviewer's are elsewhere. */
  readonly pullRequestReviews: PullRequestReviewRepository;
  /** The commit ids of pull requests on the remote: the syncer writes them. */
  readonly pullRequestCommits: PullRequestCommitRepository;
  /** The tasks each pull request is linked to, and how: the syncer writes them. */
  readonly pullRequestTasks: PullRequestTaskRepository;
  /** The releases and tags of the repos on their remotes: the syncer writes them. */
  readonly releases: ReleaseRepository;
  /** The accounts on the remotes, by login: the syncer writes them. */
  readonly accounts: AccountRepository;
  /** The Human's changes to mirrored issues that the remote did not take yet, and how each was settled. */
  readonly pendingChanges: PendingChangeRepository;
  /** The local issues, notes and decisions to be posted on the remote. */
  readonly pendingPosts: PendingPostRepository;
  /** The edits on the remote of the user's own texts, each asked about before the record takes it. */
  readonly remoteEdits: RemoteEditRepository;
  /** The values of mirrored issues that nothing writes on the remote without the token of the value there. */
  readonly remoteGuards: RemoteGuardRepository;
  /** Host sessions, opened and ended by the host's session hooks (trustmybot/tmb#63). */
  readonly sessions: SessionRepository;
  /** The conversations with a planner, each above its sessions. */
  readonly conversations: ConversationRepository;
  /** Which sessions work on an issue or a pull request, or did before (trustmybot/tmb#1146). */
  readonly sessionWork: SessionWorkRepository;
  /** The claims of outside changes, and the messages an older tmb sent between planner sessions (trustmybot/tmb#1146). */
  readonly messages: MessageRepository;
  /** What each planner session is to be told of, and whether it was. */
  readonly deliveries: DeliveryRepository;
  /** The sessions' verified BoToB bindings, and the wakes for comments sent by them. */
  readonly botobDelivery: BotobDeliveryRepository;
  /** A repo's design documents (trustmybot/tmb#302). */
  readonly docs: DocRepository;
  /** The agents, skills, tool servers and host plugins a project added to its team (trustmybot/tmb#468). */
  readonly extensions: ExtensionRepository;
  /** The copied price file: its rows, its exchange days and when it was read. */
  readonly prices: PriceRepository;
  /** The requests models answered, each held once, and the usage and amounts they add up to. */
  readonly modelRequests: ModelRequestRepository;
  /** What a provider itself reports of each request it served, its real cost among them. */
  readonly requestReports: RequestReportRepository;
  /** The checks that run after a session start: when they were last started, and what they last found. */
  readonly startChecks: StartChecksRepository;
  /** The base commits each repo's `tmb index --commits` runs compared (trustmybot/tmb#1294). */
  readonly comparedCommits: ComparedCommitsRepository;

  /** Use openStore; it checks the file and its schema version first. */
  constructor(private readonly db: Database) {
    this.log = new EventLog(db, (event) => addModelsNamedBy(db, event));
    this.models = new ModelRepository(this.log);
    this.localRuns = new LocalRunRepository(this.log);
    this.prices = new PriceRepository(this.log);
    this.modelRequests = new ModelRequestRepository(this.log, this.prices);
    this.requestReports = new RequestReportRepository(this.log, this.modelRequests);
    const usage = new UsageRecorder(this.log, this.modelRequests);
    this.issues = new IssueRepository(this.log);
    this.decisionLinks = new DecisionLinkRepository(this.log);
    this.milestones = new MilestoneRepository(this.log);
    this.labels = new LabelRepository(this.log);
    this.tasks = new TaskRepository(this.log);
    this.features = new FeatureRepository(this.log);
    this.runs = new RunRepository(this.log, this.modelRequests, usage);
    this.questions = new QuestionRepository(this.log);
    this.reviews = new ReviewRepository(this.log);
    this.settingChanges = new SettingChangeRepository(this.log);
    this.roleChanges = new RoleChangeRepository(this.log);
    this.projectRoles = new ProjectRoleRepository(this.log);
    this.audit = new AuditRepository(this.log);
    this.mirror = new MirrorRepository(this.log);
    this.failedChecks = new FailedCheckRepository(this.log);
    this.passedChecks = new PassedCheckRepository(this.log);
    this.pullRequestReviews = new PullRequestReviewRepository(this.log);
    this.pullRequestCommits = new PullRequestCommitRepository(this.log);
    this.pullRequestTasks = new PullRequestTaskRepository(this.log);
    this.releases = new ReleaseRepository(this.log);
    this.accounts = new AccountRepository(this.log);
    this.pendingChanges = new PendingChangeRepository(this.log);
    this.pendingPosts = new PendingPostRepository(this.log);
    this.remoteEdits = new RemoteEditRepository(this.log);
    this.remoteGuards = new RemoteGuardRepository(this.log);
    this.sessions = new SessionRepository(this.log, this.modelRequests, usage);
    this.conversations = new ConversationRepository(this.log);
    this.sessionWork = new SessionWorkRepository(this.log);
    this.messages = new MessageRepository(this.log);
    this.deliveries = new DeliveryRepository(this.log);
    this.botobDelivery = new BotobDeliveryRepository(this.log, this.sessions);
    this.docs = new DocRepository(this.log);
    this.extensions = new ExtensionRepository(this.log);
    this.startChecks = new StartChecksRepository(this.log);
    this.comparedCommits = new ComparedCommitsRepository(this.log);
  }

  close(): void {
    this.db.close();
  }

  /** The folder that holds the record's file, where the project's config file sits beside it. */
  get folder(): string {
    return path.dirname(this.db.filename);
  }

  /** What fills the record's file. It scans the file; `dbstat` false estimates from the data's length, as where SQLite has no dbstat. */
  filledBy(dbstat?: boolean): RecordFill {
    return recordFill(this.db, dbstat);
  }

  /** The id of the newest event up to which outside changes and those that wait for the remote were routed; null before the first routing. */
  routedThrough(): string | null {
    return this.toldThrough(ROUTED_KEY);
  }

  /** The id of the newest event an older tmb told a planner of; null in a record it never told one from, and once the changes since were routed. */
  plannerToldThrough(): string | null {
    return this.toldThrough(PLANNER_TOLD_KEY);
  }

  /** The id of the newest event up to which an older tmb told a planner of the changes that wait for the remote; null when it never did, and once those since were routed. */
  pendingToldThrough(): string | null {
    return this.toldThrough(PENDING_TOLD_KEY);
  }

  private toldThrough(key: string): string | null {
    const row = this.db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null;
    return row ? (JSON.parse(row.value) as string) : null;
  }

  /** Marks the outside changes and those that wait for the remote as routed up to `eventId`, in place of the positions an older tmb kept. Not an event: it changes nothing in the record. */
  setRoutedThrough(eventId: string): void {
    this.log.write(() => {
      this.setToldThrough(ROUTED_KEY, eventId);
      this.db.query("DELETE FROM meta WHERE key IN (?, ?)").run(PLANNER_TOLD_KEY, PENDING_TOLD_KEY);
    });
  }

  private setToldThrough(key: string, eventId: string): void {
    this.log.write(() => this.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, JSON.stringify(eventId)));
  }

  /** Whether tmb wrote the project's config file once from this record. */
  configFileWritten(): boolean {
    return this.db.query("SELECT 1 FROM meta WHERE key = ?").get(CONFIG_FILE_WRITTEN_KEY) !== null;
  }

  /**
   * Remembers that tmb wrote the project's config file. Not an event: a meta row, so a transaction
   * around it that rolls back forgets it with the file it put back.
   */
  markConfigFileWritten(): void {
    this.log.write(() => this.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(CONFIG_FILE_WRITTEN_KEY, JSON.stringify(true)));
  }

  /** The pull requests tasks and feature branches opened, by their URLs. */
  pullRequestUrls(): string[] {
    const rows = this.db.query("SELECT url FROM pull_requests WHERE link_source = 'tmb' ORDER BY url").all() as { url: string }[];
    return rows.map((row) => row.url);
  }

  repoNameById(repoId: string): string | null { return repoNameById(this.log, repoId); }
  openPullRequests(): OpenPullRequest[] { return openPullRequests(this.log); }
  detailsPending(remoteId: string): boolean { return detailsPending(this.log, remoteId); }
  hasDevelopment(issueId: string, repoId: string, number: number | null): boolean { return hasDevelopment(this.log, issueId, repoId, number); }

  /** Merged pull requests whose head commit holds no passing review and no waiver: a skipped review gate. */
  ungatedMergedPullRequests(): UngatedPullRequest[] {
    return ungatedMergedPullRequests(this.log);
  }

  recordFailedChecks(actor: Actor, pullRequestId: string, checks: readonly NewFailedCheck[]): number { return this.failedChecks.recordFailedChecks(actor, pullRequestId, checks); }
  getFailedCheck(id: string): FailedCheck | null { return this.failedChecks.getFailedCheck(id); }
  listFailedChecks(pullRequestId: string, headCommit?: string): FailedCheck[] { return this.failedChecks.listFailedChecks(pullRequestId, headCommit); }

  // --- the event log --------------------------------------------------------------------

  history(recordId: string): StoredEvent[] { return this.log.history(recordId); }
  recentEventKinds(limit: number): string[] { return this.log.recentEventKinds(limit); }
  firstEntryAt(): string | null { return this.log.firstEntryAt(); }
  outsideEvents(afterId: string, kinds: readonly RecordKind[]): StoredEvent[] { return this.log.outsideEvents(afterId, kinds); }
  workTitleEvents(): StoredEvent[] { return this.log.workTitleEvents(); }
  setSpawnAlias(actor: Actor, kind: "task" | "feature", id: string, alias: string): void {
    this.log.update(actor, kind, id, { spawn_alias: alias });
  }
  createdRecordIds(kind: RecordKind): string[] { return this.log.createdRecordIds(kind); }
  eventsById(ids: readonly string[]): StoredEvent[] { return this.log.eventsById(ids); }
  newestEventId(): string | null { return this.log.newestEventId(); }
  /** Folds every event again, and adds the models that the requests and their reports, which no event holds, name. */
  rebuildProjections(): void {
    this.log.transaction(() => {
      this.log.rebuildProjections();
      this.models.addModelsOfRequests();
    });
  }
  /**
   * Runs `work` in one transaction. When it throws, the undos registered with onRollback inside it
   * run, newest first, so a file written beside the record stands or falls with the rows.
   */
  transaction<T>(work: () => T): T {
    const undos: (() => void)[] = [];
    this.rollbackUndos.push(undos);
    try {
      const result = this.log.transaction(work);
      this.rollbackUndos.pop();
      this.rollbackUndos.at(-1)?.push(...undos);
      return result;
    } catch (error) {
      this.rollbackUndos.pop();
      for (const undo of undos.reverse()) undo();
      throw error;
    }
  }

  /** Registers `undo` to run if the innermost open transaction rolls back. Throws outside a transaction. */
  onRollback(undo: () => void): void {
    const undos = this.rollbackUndos.at(-1);
    if (undos === undefined) throw new Error("onRollback is called inside store.transaction only");
    undos.push(undo);
  }
  backdated<T>(at: string, work: () => T): T { return this.log.backdated(at, work); }

  // --- issues and comments -----------------------------------------------------------

  createIssue(actor: Actor, issue: NewIssue): string { return this.issues.createIssue(actor, issue); }
  updateIssue(actor: Actor, id: string, changes: IssueChanges): void { this.issues.updateIssue(actor, id, changes); }
  getIssue(id: string): Issue | null { return this.issues.getIssue(id); }
  milestoneOf(issueId: string): IssueMilestone | null { return this.issues.milestoneOf(issueId); }
  parentsOf(issueId: string, depth: number): Issue[] { return this.issues.parentsOf(issueId, depth); }
  listIssues(filter: { state?: IssueState; order?: IssueOrder } = {}): IssueSummary[] { return this.issues.listIssues(filter); }
  pageIssues(filter: { state?: IssueState; status?: IssueStatus; limit: number; offset: number; order?: IssueOrder; repo?: string | null; milestone?: string }): IssuePage { return this.issues.pageIssues(filter); }
  linkIssues(issueId: string, kind: IssueLinkKind, targetId: string, actor: Actor, stage?: IssueLinkStage): string { return this.issues.linkIssues(issueId, kind, targetId, actor, stage); }
  unlinkIssues(issueId: string, kind: IssueLinkKind, targetId: string, actor: Actor): void { this.issues.unlinkIssues(issueId, kind, targetId, actor); }
  appendComment(actor: Actor, comment: NewComment): string { return this.issues.appendComment(actor, comment); }
  listComments(issueId: string): Comment[] { return this.issues.listComments(issueId); }
  listPullRequestComments(pullRequestId: string): Comment[] { return this.issues.listPullRequestComments(pullRequestId); }
  /** The issue's pull requests, the newest first. */
  pullRequestsOf(issueId: string): PullRequest[] { return pullRequestsOfIssue(this.log, issueId); }
  /** One pull request by its id, tied to an issue or not; null when the record holds none. */
  getPullRequest(id: string): PullRequest | null { return pullRequestById(this.log, id); }
  newestDecision(issueId: string): Comment | null { return this.issues.newestDecision(issueId); }
  search(query: string | readonly string[], limit?: number): SearchHit[] { return this.issues.search(query, limit); }

  // --- repos ------------------------------------------------------------------------------

  /** The repo row for a repo by its workspace name, or null for the project folder; made when it has none (trustmybot/tmb#466). */
  registerRepo(actor: Actor, name: string | null): string { return repoIdOfName(this.log, actor, name); }
  /** The repo row of a repo by its workspace name, or null for the project folder; null when the record holds none, and none is made. */
  findRepo(name: string | null): string | null { return findRepoIdOfName(this.log, name); }
  /**
   * The repo row for a repo by its workspace name, or null for the project folder, made when it has none; it
   * takes `rootCommit` while it holds no root commit, so a renamed folder is known by it later.
   */
  registerRepoRoot(actor: Actor, name: string | null, rootCommit: string | null): string { return recordRepoRoot(this.log, actor, name, rootCommit); }
  /** The root commit the repo row of a repo by its workspace name holds, or null for the project folder's; null when none is known. */
  repoRootCommit(name: string | null): string | null { return repoRootOfName(this.log, name); }
  /** Moves a workspace repo's row to its new name, keeping its id; refused when no row has `from` or one has `to`. */
  renameRepo(actor: Actor, from: string, to: string): string { return renameRepoRow(this.log, actor, from, to); }
  /** How many repos the record holds. */
  repoCount(): number { return (this.db.query("SELECT count(*) AS n FROM repos").get() as { n: number }).n; }

  // --- design documents -------------------------------------------------------------------

  addDoc(actor: Actor, doc: NewDoc): string { return this.docs.addDoc(actor, doc); }
  updateDoc(actor: Actor, id: string, changes: DocChanges): void { this.docs.updateDoc(actor, id, changes); }
  retireDoc(actor: Actor, id: string): void { this.docs.retireDoc(actor, id); }
  getDoc(id: string): Doc | null { return this.docs.getDoc(id); }
  listDocs(repoId: string, options: { retired?: boolean } = {}): Doc[] { return this.docs.listDocs(repoId, options); }

  // --- extensions -----------------------------------------------------------------------

  recordExtensionInstall(install: NewExtensionInstall, actor: Actor): Extension { return this.extensions.recordExtensionInstall(install, actor); }
  markExtensionBroken(id: string, detail: string | null | undefined, actor: Actor): void { this.extensions.markExtensionBroken(id, detail, actor); }
  markExtensionRemoved(id: string, actor: Actor): void { this.extensions.markExtensionRemoved(id, actor); }
  setExtensionAttachments(id: string, attachments: unknown[], actor: Actor): void { this.extensions.setExtensionAttachments(id, attachments, actor); }
  getExtension(id: string): Extension | null { return this.extensions.getExtension(id); }
  findExtension(kind: ExtensionKind, name: string, source: string | null): Extension | null { return this.extensions.findExtension(kind, name, source); }
  listExtensions(filter: ExtensionFilter = {}): Extension[] { return this.extensions.listExtensions(filter); }

  // --- host sessions --------------------------------------------------------------------

  openSession(session: NewSession): string { return this.sessions.openSession(session); }
  endSession(host: string, hostSessionId: string, cost?: ModelUsage[] | null, cleared?: boolean, reading?: RequestReading): void { this.sessions.endSession(host, hostSessionId, cost, cleared, reading); }
  endSessionTurn(host: string, hostSessionId: string, cost?: ModelUsage[] | null, reading?: RequestReading): void { this.sessions.endTurn(host, hostSessionId, cost, reading); }
  sessionOf(host: string, hostSessionId: string): Session | null { return this.sessions.sessionOf(host, hostSessionId); }
  getSession(id: string): Session | null { return this.sessions.getSession(id); }
  setSessionAreas(actor: Actor, id: string, areas: readonly string[]): boolean { return this.sessions.setAreas(actor, id, areas); }
  previousSession(role: string, current: string | null): SessionFacts | null { return this.sessions.previousSession(role, current); }
  unendedSessions(): SessionFacts[] { return this.sessions.unendedSessions(); }
  setSessionProvider(host: string, hostSessionId: string, provider: string | null | undefined): void { this.sessions.setProvider(host, hostSessionId, provider); }
  setSessionBilling(host: string, hostSessionId: string, billing: Billing | null | undefined): void { this.sessions.setBilling(host, hostSessionId, billing); }
  setSessionRole(actor: Actor, id: string, role: string): void { this.sessions.setRole(actor, id, role); }
  sessionStartedInTask(id: string): string | null { return this.sessions.startedInTask(id); }
  sessionStartedInReview(id: string): string | null { return this.sessions.startedInReview(id); }
  sessionsEndedWithoutCost(since: string): { recent: number; older: number } { return this.sessions.endedWithoutCost(since); }
  sessionOfTask(taskId: string): SessionFacts | null { return this.sessions.sessionOfTask(taskId); }

  // --- tasks and feature branches -------------------------------------------------------

  appendTask(actor: Actor, task: NewTask): string { return this.tasks.appendTask(actor, task); }
  updateTask(actor: Actor, id: string, changes: TaskChanges): void { this.tasks.updateTask(actor, id, changes); }
  getTask(id: string): Task | null { return this.tasks.getTask(id); }
  listTasks(state?: string): Task[] { return this.tasks.listTasks(state); }
  listFeatureTasks(featureId: string): Task[] { return this.tasks.listFeatureTasks(featureId); }
  listClosedTaskCommits(repo: string | null, limit: number): ClosedTaskCommit[] { return this.tasks.listClosedTaskCommits(repo, limit); }
  createFeature(actor: Actor, feature: NewFeature): string { return this.features.createFeature(actor, feature); }
  updateFeature(actor: Actor, id: string, changes: FeatureChanges, detail?: EntryDetail): void { this.features.updateFeature(actor, id, changes, detail); }
  startSuiteRun(actor: Actor, featureId: string, run: NewSuiteRun): string { return this.features.startSuiteRun(actor, featureId, run); }
  endSuiteRun(actor: Actor, featureId: string, id: string, problem: string | null): void { this.features.endSuiteRun(actor, featureId, id, problem); }
  listSuiteRuns(featureId: string): RecordedSuiteRun[] { return this.features.listSuiteRuns(featureId); }
  getFeature(id: string): Feature | null { return this.features.getFeature(id); }
  findFeature(name: string): Feature | null { return this.features.findFeature(name); }
  listFeatures(state?: string): Feature[] { return this.features.listFeatures(state); }

  // --- runs and check runs --------------------------------------------------------------

  appendRun(actor: Actor, run: NewRun): string { return this.runs.appendRun(actor, run); }
  endRun(actor: Actor, id: string, end: RunEnd = {}): void { this.runs.endRun(actor, id, end); }
  setRunFeature(actor: Actor, id: string, featureId: string, asked?: RunAsked): void { this.runs.setRunFeature(actor, id, featureId, asked); }
  getRun(id: string): Run | null { return this.runs.getRun(id); }
  agentStoppedRun(role: RoleName, host: string, hostAgentId: string): Run | null { return this.runs.agentStoppedRun(role, host, hostAgentId); }
  agentRun(role: RoleName, host: string, hostAgentId: string): Run | null { return this.runs.agentRun(role, host, hostAgentId); }
  agentRuns(role: RoleName, host: string, hostAgentId: string): Run[] { return this.runs.agentRuns(role, host, hostAgentId); }
  boundAgentRun(role: RoleName, host: string, hostAgentId: string): Run | null { return this.runs.boundAgentRun(role, host, hostAgentId); }
  unboundOpenRun(role: RoleName, host: string, sessionId: string): Run | null { return this.runs.unboundOpenRun(role, host, sessionId); }
  boundAgentId(id: string): string | null { return this.runs.boundAgentId(id); }
  unmeasuredAgentRuns(host: string, sessionId: string): { run: Run; hostAgentId: string }[] { return this.runs.unmeasuredAgentRuns(host, sessionId); }
  bindRunAgent(actor: Actor, id: string, hostAgentId: string, startId?: string, options?: StartOptions, byCall?: CallBind): void { this.runs.bindRunAgent(actor, id, hostAgentId, startId, options, byCall); }
  runOfStart(startId: string): Run | null { return this.runs.runOfStart(startId); }
  setHostReport(actor: Actor, id: string, reading: HostRunReading, process: HostProcess, workOpen?: boolean): void { this.runs.setHostReport(actor, id, reading, process, workOpen); }
  hasLaterRun(run: Run): boolean { return this.runs.hasLaterRun(run); }
  reopenRun(actor: Actor, id: string, hostAgentId: string): void { this.runs.reopenRun(actor, id, hostAgentId); }
  openRuns(role: RoleName, taskId?: string): Run[] { return this.runs.openRuns(role, taskId); }
  claimedRun(sessionId: string): Run | null { return this.runs.claimedRun(sessionId); }
  openSessionRun(role: string, sessionId: string): string | null { return this.runs.openSessionRun(role, sessionId); }
  runsEndedSince(role: RoleName, since: string): Run[] { return this.runs.runsEndedSince(role, since); }
  unendedRuns(): Run[] { return this.runs.unendedRuns(); }
  latestHostRun(role: RoleName, host: string, taskId?: string, sessionId?: string, featureId?: string): Run | null { return this.runs.latestHostRun(role, host, taskId, sessionId, featureId); }
  setRunProvider(actor: Actor, id: string, provider: string | null | undefined): void { this.runs.setRunProvider(actor, id, provider); }
  setRunBilling(actor: Actor, id: string, billing: Billing | null | undefined): void { this.runs.setRunBilling(actor, id, billing); }
  setRunCost(actor: Actor, id: string, cost: ModelUsage[], usage?: RunUsage, model?: string | null, hostAgentId?: string, effort?: string | null, reading?: RequestReading): void { this.runs.setRunCost(actor, id, cost, usage, model, hostAgentId, effort, reading); }
  pageRuns(filter: RunFilter): RunPage { return this.runs.pageRuns(filter); }
  listFeatureRuns(featureId: string): Run[] { return this.runs.listFeatureRuns(featureId); }
  listTaskRuns(taskId: string): Run[] { return this.runs.listTaskRuns(taskId); }
  runsWithHostCost(since: string): Run[] { return this.runs.runsWithHostCost(since); }
  measureGaps(since: string): { recent: MeasureGaps; older: MeasureGaps } { return this.runs.measureGaps(since); }
  runOpenSince(run: Run): string { return this.runs.runOpenSince(run); }
  usualDuration(role: RoleName, now: Date): UsualDuration { return this.runs.usualDuration(role, now); }
  runningAgentId(run: Run): string | null { return this.runs.runningAgentId(run); }
  tasksWithRuns(): Set<string> { return this.runs.tasksWithRuns(); }
  appendCheckRun(actor: Actor, check: NewCheckRun): string { return this.runs.appendCheckRun(actor, check); }
  endCheckRun(actor: Actor, id: string, end: CheckRunEnd): void { this.runs.endCheckRun(actor, id, end); }
  listCheckRuns(taskId: string): CheckRun[] { return this.runs.listCheckRuns(taskId); }
  unendedCheckRuns(): CheckRun[] { return this.runs.unendedCheckRuns(); }

  // --- reviews, waivers and review marks ------------------------------------------------

  appendReview(actor: Actor, review: NewReview): string { return this.reviews.appendReview(actor, review); }
  listRunReviews(runId: string): Review[] { return this.reviews.listRunReviews(runId); }
  listFeatureReviews(featureId: string): Review[] { return this.reviews.listFeatureReviews(featureId); }
  listPanelReports(featureId: string): Review[] { return this.reviews.listPanelReports(featureId); }
  listTaskReviews(taskId: string): Review[] { return this.reviews.listTaskReviews(taskId); }
  listCommitReviews(commitSha: string): Review[] { return this.reviews.listCommitReviews(commitSha); }
  getReview(id: string): Review | null { return this.reviews.getReview(id); }
  listReviews(): Review[] { return this.reviews.listReviews(); }
  recordWaiver(actor: Actor, waiver: NewWaiver): string { return this.reviews.recordWaiver(actor, waiver); }
  listWaivers(): WaiverEntry[] { return this.reviews.listWaivers(); }
  getWaiver(id: string): WaiverEntry | null { return this.reviews.getWaiver(id); }
  recordReviewMark(actor: Actor, mark: NewReviewMark): string { return this.reviews.recordReviewMark(actor, mark); }
  markSent(actor: Actor, id: string, at: string): void { this.reviews.markSent(actor, id, at); }
  listReviewMarks(): ReviewMark[] { return this.reviews.listReviewMarks(); }

  // --- settings history and the audit trail ---------------------------------------------

  recordSettingChange(actor: Actor, change: NewSettingChange): string { return this.settingChanges.recordSettingChange(actor, change); }
  newestSettingChange(key: string, repo: string | null = null, valued = false): SettingChange | null { return this.settingChanges.newestSettingChange(key, repo, valued); }
  listSettingChanges(key?: string): SettingChange[] { return this.settingChanges.listSettingChanges(key); }
  recordRoleChange(actor: Actor, change: NewRoleChange): string { return this.roleChanges.recordRoleChange(actor, change); }
  listRoleChanges(): RoleChange[] { return this.roleChanges.listRoleChanges(); }
  createRole(actor: Actor, role: NewProjectRole): string { return this.projectRoles.createRole(actor, role); }
  deleteRole(actor: Actor, id: string): void { this.projectRoles.deleteRole(actor, id); }
  listRoles(): ProjectRole[] { return this.projectRoles.listRoles(); }
  recordFreeze(actor: Actor, freeze: { reason: string; sessionId?: string | null }): string { return this.audit.recordFreeze(actor, freeze); }
  liftFreeze(actor: Actor, id: string, at: string): void { this.audit.liftFreeze(actor, id, at); }
  activeFreeze(): ActiveFreeze | null { return this.audit.activeFreeze(); }
  recordFeedbackReport(actor: Actor, report: NewFeedbackReport): string { return this.audit.recordFeedbackReport(actor, report); }
  listFeedbackReports(): FeedbackReport[] { return this.audit.listFeedbackReports(); }
  listImports(source: string): ImportEntry[] { return this.audit.listImports(source); }
  askGateDecision(actor: Actor, event: string): string { return this.audit.askGateDecision(actor, event); }
  answerGateDecision(actor: Actor, id: string, decision: GateAnswer, reason: string, runId: string | null = null, event?: string, keepReason?: boolean): void { this.audit.answerGateDecision(actor, id, decision, reason, runId, event, keepReason); }
  unansweredGateDecisions(askedBefore: string): GateDecision[] { return this.audit.unansweredGateDecisions(askedBefore); }
  hasSessionDecision(sessionId: string, type: string): boolean { return this.audit.hasSessionDecision(sessionId, type); }
  gateDenialsNaming(taskId: string): GateDecision[] { return this.audit.gateDenialsNaming(taskId); }
}
