// Which planner sessions hear of a change made outside their chats (trustmybot/tmb#1146): fixed rules over the record, whose
// matches are combined, and the choice is kept as one delivery for each session. The rules are in
// docs/architecture/COMMUNICATION.md, section 4. outside-changes.ts says what is news, and tells a session what was delivered to it.
import { type DeliveryRule, type NewDelivery, placeOfEdit, type SessionFacts, type SessionWork, type Store, type StoredEvent, type WorkItem } from "../record/index.ts";
import { DAY_MS } from "../platform/index.ts";
import { hearsAtTurns, type LoginsByRepo, loginsByRepo, readSettings, type Settings } from "../workspace/index.ts";
import { inAreas, labelReader } from "./areas.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { BEFORE_ANY_EVENT, type Change, eventWriter, fitsName, hasAddress, hearingEnd, isBaseEnd, mayName, namesTyped, outsideNews, pullRequestsConcerned, unheardFailures } from "./outside-changes.ts";
import { pendingNewsSince } from "./pending-news.ts";
import { reviewWriterOf } from "./post-author.ts";
import { lastActive } from "./stalled-runs.ts";
import { WorkflowGroups } from "./workflow-groups.ts";

/** The newest of these works; undefined for none. */
const newestOf = (works: readonly SessionWork[]): SessionWork | undefined => works.reduce<SessionWork | undefined>((held, work) => (held === undefined || work.eventId > held.eventId ? work : held), undefined);

const ofPullRequest = (store: Store, id: string): WorkItem => ({ issueIds: store.sessionWork.issuesOfPullRequest(id), pullRequestId: id });

/** What a change is about: one item, or for a failure on a merge queue's commit one for each of its pull requests; none when the record no longer says, or for a failure on a base branch. */
function itemsOf(store: Store, event: StoredEvent, data: Record<string, unknown> = event.data): WorkItem[] {
  if (event.recordKind === "failed_check") {
    const check = store.getFailedCheck(event.recordId);
    return check === null ? [] : pullRequestsConcerned(store, check).map((id) => ofPullRequest(store, id));
  }
  const item = itemOf(store, event, data);
  return item === null ? [] : [item];
}

/** What a change of any other kind is about, read from its record; null when the record no longer says. */
function itemOf(store: Store, event: StoredEvent, data: Record<string, unknown>): WorkItem | null {
  const ofIssue = (id: unknown): WorkItem | null => (typeof id === "string" ? { issueIds: [id], pullRequestId: null } : null);
  const ofPull = (id: unknown): WorkItem | null => (typeof id === "string" ? ofPullRequest(store, id) : null);
  switch (event.recordKind) {
    case "issue":
      return ofIssue(event.recordId);
    case "comment": {
      const row = store.mirror.rowOf("comment", event.recordId);
      return ofPull(row?.pull_request_id) ?? ofIssue(row?.issue_id);
    }
    case "pull_request":
      return ofPull(event.recordId);
    case "pull_request_review":
      return ofPull(data.pull_request_id);
    case "pending_change":
      return ofIssue(store.pendingChanges.get(event.recordId)?.issueId);
    case "remote_edit": {
      const place = placeOfEdit(store, store.remoteEdits.get(event.recordId)!);
      return "issueId" in place ? ofIssue(place.issueId) : ofPull(place.pullRequestId);
    }
    default:
      return null;
  }
}

/** The rules in the order in which the first that fits a session names its delivery. */
const RULE_ORDER: readonly DeliveryRule[] = ["only_open", "named", "doing", "worked", "label", "waits_for_other", "all"];

/** The rules over one set of news, with the sessions as they are now. */
class Router {
  readonly open: readonly SessionFacts[];
  private readonly closed: readonly SessionFacts[];
  private readonly lastEventAt: (session: SessionFacts) => string;
  private readonly countedLabels: ReturnType<typeof labelReader>;
  /** The item each claimed change is about, with its holder. */
  private readonly held: readonly (SessionWork & { item: WorkItem })[];

  constructor(
    private readonly store: Store,
    asking: string | null,
    private readonly signs: SessionSigns,
    settings: Settings,
    private readonly logins: LoginsByRepo,
    private readonly groups: WorkflowGroups,
  ) {
    ({ open: this.open, closed: this.closed, lastEventAt: this.lastEventAt } = plannerSessionsNow(store, asking, signs));
    this.countedLabels = labelReader(store, settings);
    this.held = store.messages.openClaims().flatMap(({ id, heldBy, aboutEvent }) => {
      const [about] = store.eventsById([aboutEvent!]);
      const items = heldBy === null || about === undefined ? [] : itemsOf(store, about, { ...store.history(about.recordId)[0]?.data, ...about.data });
      return items.map((item) => ({ sessionId: heldBy!, eventId: id, item }));
    });
  }

  /** Old items a whole read brought in, which the open session active last counts. */
  counted(): NewDelivery[] {
    const activeAt = (session: SessionFacts): string => [this.lastEventAt(session), lastActive(this.signs.activity, session, null)?.toISOString() ?? ""].toSorted().at(-1)!;
    const at = new Map(this.open.map((session) => [session, activeAt(session)]));
    return [{ sessionId: this.open.reduce((held, session) => (at.get(session)! >= at.get(held)! ? session : held)).id, rule: "counted" }];
  }

  /** The deliveries of one change. The end of a failure on a base branch goes only to the sessions that know of the failure. A failure on a merge queue's commit goes to the sessions of each of its pull requests, but for those that heard of that commit and check already. */
  pick(change: Change): NewDelivery[] {
    const { event } = change;
    if (isBaseEnd(this.store, event)) {
      const hearing = hearingEnd(this.store, event, this.groups);
      return this.pickFor(change, null).filter(({ sessionId }) => hearing.has(this.store.sessions.newestOf(sessionId)));
    }
    const items = itemsOf(this.store, event, change.data);
    const picked = items.length < 2 ? this.pickFor(change, items[0] ?? null) : this.combined(items.map((item) => this.pickFor(change, item)));
    const same = event.recordKind === "failed_check" ? this.store.failedChecks.sameQueueFailure(event.recordId) : [];
    const heard = new Set(this.store.deliveries.ofEvents(same.flatMap((id) => this.store.history(id)).map(({ id }) => id)).map(({ sessionId }) => sessionId));
    return picked.filter(({ sessionId }) => !heard.has(sessionId));
  }

  /** One delivery for each session picked for any of several items, under the first rule in their order; one that no rule fits adds nobody when another has its sessions. */
  private combined(each: readonly NewDelivery[][]): NewDelivery[] {
    const all = RULE_ORDER.flatMap((rule) => each.flat().filter((delivery) => delivery.rule === rule));
    const fitted = all.filter(({ rule }) => rule !== "all");
    const picked = fitted.length > 0 ? fitted : all;
    return picked.filter(({ sessionId }, at) => picked.findIndex((other) => other.sessionId === sessionId) === at);
  }

  /** The deliveries of a change about one item, or about none: one for each open session that a rule picks, under the first rule in their order that does; with none, for a closed one the change waits for, else for all. */
  private pickFor(change: Change, item: WorkItem | null): NewDelivery[] {
    if (this.open.length === 1) return this.each("only_open", this.open);
    const named = this.named(change);
    const doing = item === null ? [] : this.doing(item);
    const worked = item === null ? [] : this.store.sessionWork.worked(item.issueIds);
    const among = (works: readonly SessionWork[], sessions: readonly SessionFacts[]) => works.filter(({ sessionId }) => sessions.some(({ id }) => id === sessionId));

    const picked = [...this.each("named", named.open), ...this.each("doing", this.open.filter(({ id }) => doing.some(({ sessionId }) => sessionId === id)))];
    // Past work counts only when nobody open is named or at work on it.
    const openWorked = picked.length > 0 ? undefined : newestOf(among(worked, this.open));
    if (openWorked !== undefined) picked.push({ sessionId: openWorked.sessionId, rule: "worked" });
    if (item !== null) picked.push(...this.each("label", this.labeled(item)));

    const waiting = this.each("named", named.closed);
    if (picked.length > 0) return [...picked.filter(({ sessionId }, at) => picked.findIndex((other) => other.sessionId === sessionId) === at), ...waiting];
    if (waiting.length > 0) return [...waiting, ...this.each("waits_for_other", this.open)];
    const closedDoing = newestOf(among(doing, this.closed));
    if (closedDoing !== undefined) return this.waitingFor(closedDoing.sessionId, "doing");
    const closedWorked = newestOf(among(worked, this.closed));
    if (closedWorked !== undefined) return this.waitingFor(closedWorked.sessionId, "worked");
    return this.each("all", this.open);
  }

  /** The work now under way on the item, with the claims held on it. */
  private doing(item: WorkItem): SessionWork[] {
    const isOnItem = ({ item: held }: { item: WorkItem }): boolean => (item.pullRequestId === null ? held.pullRequestId === null && held.issueIds[0] === item.issueIds[0] : held.pullRequestId === item.pullRequestId);
    return [...this.store.sessionWork.doing(item), ...this.held.filter(isOnItem)];
  }

  private each(rule: DeliveryRule, sessions: readonly SessionFacts[]): NewDelivery[] {
    return sessions.map(({ id }) => ({ sessionId: id, rule }));
  }

  /** The delivery a closed session gets, with one to each open session that says so. */
  private waitingFor(sessionId: string, rule: DeliveryRule): NewDelivery[] {
    return [{ sessionId, rule }, ...this.each("waits_for_other", this.open)];
  }

  /** The sessions the change's own text names, when its writer may name one: for each name the open ones it fits, else the closed one that has it as its address. */
  private named({ event, data }: Change): { open: SessionFacts[]; closed: SessionFacts[] } {
    const typed = namesTyped([event.data.title, event.recordKind === "pull_request_review" ? data.body : event.data.body]);
    if (typed.length === 0 || !this.mayName(event, data)) return { open: [], closed: [] };
    const notOpen = typed.filter((word) => !this.open.some((session) => fitsName(session, word)));
    return {
      open: this.open.filter((session) => typed.some((word) => fitsName(session, word))),
      closed: this.closed.filter((session) => notOpen.some((word) => hasAddress(session, word))),
    };
  }

  /** Whether the text is the user's, the project's account's or a member's: nobody else steers who is told. */
  private mayName(event: StoredEvent, data: Record<string, unknown>): boolean {
    if (event.actor.kind === "human") return true;
    return mayName(event.recordKind === "pull_request_review" ? reviewWriterOf(this.store, data, this.logins) : eventWriter(this.store, event, this.logins));
  }

  /** The open sessions that own a label one of the item's issues carries. */
  private labeled({ issueIds }: WorkItem): SessionFacts[] {
    const owners = this.open.filter(({ areas }) => areas.length > 0);
    if (owners.length === 0) return [];
    const issues = issueIds.flatMap((id) => {
      const repoId = this.store.mirror.rowOf("issue", id)?.repo_id;
      return typeof repoId === "string" ? [{ repoId, labels: this.countedLabels(repoId, this.store.getIssue(id)!.labels) }] : [];
    });
    return owners.filter(({ areas }) => issues.some(({ repoId, labels }) => inAreas(labels, this.countedLabels(repoId, areas))));
  }
}

/**
 * Picks the sessions that hear of each change made outside every chat, and of each of the user's that GitHub did not take, since the last routing, as the session `askedBy` asks for its conversation for its news,
 * and keeps their deliveries. One write transaction reads the changes and moves the position, so two sessions that ask at once route each
 * change once. Nothing for a session the record has no id of, one that is no planner's, or one whose chat is open in another project: the changes wait for the next that asks. The
 * first time in a record nothing old is routed but what became of the user's changes, and one an older tmb told from goes on where that one stopped.
 * Then the changes that no session given them, picked or offered, can be counted on to hear of are offered to the others, and
 * the session asking is given the failures it missed on a base branch that is still red.
 */
export function routeOutsideChanges(store: Store, askedBy: string | null, signs: SessionSigns = {}): void {
  if (askedBy === null) return;
  const asking = store.sessions.newestOf(askedBy);
  const groups = new WorkflowGroups(store);
  const routed = store.routedThrough();
  const isRouted = routed !== null && (store.newestEventId() ?? BEFORE_ANY_EVENT) <= routed;
  if (isRouted && store.deliveries.toldToNone().length === 0 && unheardFailures(store, asking, groups).length === 0) return;
  if (!store.sessions.isPlannerSession(asking) || store.sessions.isOver(asking)) return;
  if (!isRouted) routeNew(store, asking, signs, groups);
  offerOn(store, asking, signs, groups);
  giveUnheard(store, asking, signs, groups);
}

/** Gives a session the failure that began each red stretch other sessions were told of, by the rule that holds for it now; most asks find none and take no write lock. */
function giveUnheard(store: Store, asking: string, signs: SessionSigns, groups: WorkflowGroups): void {
  if (unheardFailures(store, asking, groups).length === 0) return;
  store.transaction(() => {
    // Read again inside the transaction: the same session may have asked twice at once.
    const unheard = unheardFailures(store, asking, groups);
    if (unheard.length === 0) return;
    const settings = readSettings(store);
    const router = new Router(store, asking, signs, settings, loginsByRepo(store, settings), groups);
    for (const change of unheard) store.deliveries.add(change.event.id, router.pick(change).filter(({ sessionId }) => sessionId === asking));
  });
}

/**
 * Routes the news nobody routed yet while no session asks, so that a comment can wake an idle one. With no news, or with no planner
 * session open, nothing is routed and the position stays, so the news waits for the next that asks; so does all in a record nothing was routed in yet.
 */
export function routeUnasked(store: Store, signs: SessionSigns): void {
  const routed = store.routedThrough();
  if (routed !== null && (store.newestEventId() ?? BEFORE_ANY_EVENT) > routed) routeNew(store, null, signs, new WorkflowGroups(store));
}

function routeNew(store: Store, asking: string | null, signs: SessionSigns, groups: WorkflowGroups): void {
  store.transaction(() => {
    const newest = store.newestEventId() ?? BEFORE_ANY_EVENT;
    // Read again inside the transaction: another session may have routed since.
    const from = store.routedThrough();
    const { events, old, settings, logins } = outsideNews(store, from ?? store.plannerToldThrough() ?? newest);
    const pending = pendingNewsSince(store, from ?? store.pendingToldThrough() ?? BEFORE_ANY_EVENT);
    const changes = [...events, ...pending.map((event) => ({ event, data: event.data, words: [] }))];
    if (asking === null && changes.length + old.length === 0) return;
    if (changes.length + old.length > 0) {
      // Which sessions are open is read only here, as it is the slow part.
      const router = new Router(store, asking, signs, settings, logins, groups);
      if (router.open.length === 0) return;
      for (const change of changes) store.deliveries.add(change.event.id, router.pick(change));
      const counted = old.length === 0 ? [] : router.counted();
      for (const { event } of old) store.deliveries.add(event.id, counted);
    }
    store.setRoutedThrough(newest);
  });
}

/** Gives a session a change that waits for others, whose line says for whom and to claim it first; one it has a delivery of stays as it is. */
export const offerTo = (store: Store, sessionId: string, eventId: string): void => store.deliveries.add(eventId, [{ sessionId, rule: "waits_for_other" }]);

/** How long an open session may leave a change untold before the others are offered it. */
export const OFFER_ON_AFTER_MS = DAY_MS;

/** Offers each stranded change to the open sessions that have no delivery of it; most asks find none and take no write lock. A pass follows the failure it ends, so the changes are read again until none is left. */
function offerOn(store: Store, asking: string, signs: SessionSigns, groups: WorkflowGroups): void {
  while (stranded(store, asking, signs, groups).length > 0) {
    store.transaction(() => {
      // Read again inside the transaction: another session may have offered them since.
      for (const { eventId, to } of stranded(store, asking, signs, groups)) store.deliveries.add(eventId, to.map((sessionId) => ({ sessionId, rule: "waits_for_other" })));
    });
  }
}

/**
 * The changes that no request holds, one about another check of their group included, and that every session given them, picked or offered, leaves untold: each is closed, is on a host that tells it nothing at a turn, or had OFFER_ON_AFTER_MS to hear of it.
 * The one asking is told now. `to` are the open sessions without a delivery, the one asking among them; the end of a failure on a base branch is only for those that know of the failure.
 */
function stranded(store: Store, asking: string, signs: SessionSigns, groups: WorkflowGroups): { eventId: string; to: string[] }[] {
  const waiting = Map.groupBy(store.deliveries.toldToNone().map((delivery) => ({ ...delivery, sessionId: store.sessions.newestOf(delivery.sessionId) })), ({ eventId }) => eventId);
  for (const [eventId, given] of waiting) if (given.some(({ sessionId }) => sessionId === asking)) waiting.delete(eventId);
  if (waiting.size === 0) return [];
  const events = store.eventsById([...waiting.keys()]);
  for (const event of events) if (groups.requestAbout(event) !== null) waiting.delete(event.id);
  // Which sessions are open is read last, as it is the slow part, and not for the end of a failure that the one asking has no use for.
  const hearings = new Map(events.filter((event) => waiting.has(event.id) && isBaseEnd(store, event)).map((event) => [event.id, hearingEnd(store, event, groups)]));
  const hears = (eventId: string, id: string): boolean => hearings.get(eventId)?.has(store.sessions.newestOf(id)) ?? true;
  for (const eventId of waiting.keys()) if (!hears(eventId, asking)) waiting.delete(eventId);
  if (waiting.size === 0) return [];
  const { open } = plannerSessionsNow(store, asking, signs);
  const hearing = new Set(open.filter(({ id, host }) => id === asking || hearsAtTurns(host)).map(({ id }) => id));
  const lateBefore = new Date(Date.now() - OFFER_ON_AFTER_MS).toISOString();
  return [...waiting].flatMap(([eventId, given]) => {
    if (given.some(({ sessionId, createdAt }) => hearing.has(sessionId) && createdAt > lateBefore)) return [];
    return [{ eventId, to: open.map(({ id }) => id).filter((id) => hears(eventId, id) && !given.some(({ sessionId }) => sessionId === id)) }];
  });
}
