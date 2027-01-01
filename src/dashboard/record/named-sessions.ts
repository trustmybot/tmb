// Who a conversation is to a person: the name its host shows, its address and its host, and what tells it from another conversation of that name;
// and what the run of an agent that is no planner ran on.
import { type Actor, MINUTE_MS, oneWordName, PLANNER_ROLE, plannerSessionsNow, type Session, type SessionSigns, type Store } from "../../engine/index.ts";
import type { NamedSession, RanOn, WorkPlanner } from "../answers/index.ts";
import { billedOf, NOT_RECORDED, ranOn } from "./ran-on.ts";

/** Two names that differ only in case, spaces or marks are one to a reader. */
function nameKey({ hostName, name, host }: Session): string {
  const shown = hostName ?? name ?? host;
  return oneWordName(shown) || shown;
}

const minuteOf = (startedAt: string): number => Math.floor(Date.parse(startedAt) / MINUTE_MS);

function toldBy(session: Session, namesakes: readonly Session[], readsAlike: (other: Session) => boolean): NamedSession["told_by"] {
  const { host } = session;
  const onApp = namesakes.filter((other) => other.host === host);
  const isElsewhere = namesakes.some((other) => other.host !== host);
  if (onApp.some(readsAlike)) return isElsewhere ? "app_and_second" : "second";
  if (onApp.length > 0) return isElsewhere ? "app_and_address" : "address";
  return isElsewhere ? "app" : "name";
}

const ranOnOfRun = (run: ReturnType<Store["getRun"]>): RanOn => (run === null ? NOT_RECORDED : ranOn({ ...run, requested_model: run.requestedModel }));

export class NamedSessions {
  /** By the id asked for and by its newest one, so an id asked for again runs no query. */
  private readonly known = new Map<string, NamedSession | null>();
  private readonly claimed = new Map<string, RanOn>();
  private readonly held = new Map<string, Session | null>();
  private readonly starts = new Map<string, string>();
  private readonly plannersOver = new Map<string, string | null>();
  private current: { byConversation: ReadonlyMap<string, Session>; byName: ReadonlyMap<string, readonly Session[]> } | null = null;
  private sessionsNow: { open: ReadonlyMap<string, Session>; lastEventAt: (session: Session) => string } | null = null;

  constructor(
    private readonly store: Store,
    private readonly signs: SessionSigns,
  ) {}

  /** The current session of each open conversation, by its id, as the engine judges them; read only once something asks. */
  private open(): ReadonlyMap<string, Session> {
    return this.readNow().open;
  }

  private readNow(): NonNullable<NamedSessions["sessionsNow"]> {
    if (this.sessionsNow === null) {
      const { open, lastEventAt } = plannerSessionsNow(this.store, null, this.signs);
      this.sessionsNow = { open: new Map(open.map((session) => [session.id, session])), lastEventAt };
    }
    return this.sessionsNow;
  }

  /** The session as it is now: the current one of its conversation. */
  now(id: string): NamedSession {
    return this.find(id)!;
  }

  /** The conversation as it is now; every one is read at once, so many run no more queries than one. Null for one with no session left. */
  ofConversation(id: string): NamedSession | null {
    const current = this.currentSessions().byConversation.get(id);
    if (current === undefined) return null;
    const named = this.known.get(current.id) ?? this.namedOf(current);
    this.known.set(current.id, named);
    return named;
  }

  /** As `now`, null for a session the record does not hold: an actor may name one. */
  find(id: string): NamedSession | null {
    const held = this.known.get(id);
    if (held !== undefined) return held;
    const newest = this.store.sessions.newestOf(id);
    const named = this.known.get(newest) ?? this.read(newest);
    this.known.set(id, named).set(newest, named);
    return named;
  }

  /** The conversations of the sessions these ids name, in their order, each once; a null and one the record does not hold are left out. */
  behind(ids: ReadonlyArray<string | null>): WorkPlanner[] {
    return [...new Set(ids.map((id) => (id === null ? null : this.find(id))))].filter((named) => named !== null);
  }

  /** The planner's session that work in the session `id` ran under: itself when it is a planner's, else its parent when that is; null for neither. */
  plannerOver(id: string): string | null {
    const held = this.plannersOver.get(id);
    if (held !== undefined) return held;
    const over = [id, this.sessionOf(id)?.parentId ?? null].find((one) => one !== null && this.store.sessions.isPlannerSession(one)) ?? null;
    this.plannersOver.set(id, over);
    return over;
  }

  /** What the agent that acted ran on: its own run's, `runId` when the entry names one, else the run its session claimed; null for a planner and for whoever is no agent. */
  ranOnOf(actor: Actor | null, runId: string | null): RanOn | null {
    if (actor?.kind !== "agent" || actor.role === PLANNER_ROLE) return null;
    if (runId !== null) return ranOnOfRun(this.store.getRun(runId));
    return actor.session === undefined ? NOT_RECORDED : this.ranOnOfClaimed(actor.session);
  }

  /** What the run a session claimed as its own ran on. */
  ranOnOfClaimed(sessionId: string): RanOn {
    const held = this.claimed.get(sessionId) ?? ranOnOfRun(this.store.claimedRun(sessionId));
    this.claimed.set(sessionId, held);
    return held;
  }

  private sessionOf(id: string): Session | null {
    const held = this.held.get(id);
    if (held !== undefined) return held;
    const session = this.store.getSession(id);
    this.held.set(id, session);
    return session;
  }

  private read(id: string): NamedSession | null {
    const session = this.sessionOf(id);
    return session === null ? null : this.namedOf((session.conversationId && this.currentSessions().byConversation.get(session.conversationId)) || session);
  }

  private namedOf(session: Session): NamedSession {
    return { address: session.name, host: session.host, name: session.hostName, started_at: this.firstStartOf(session), told_by: toldBy(session, this.othersOf(session), (other) => this.readsAlikeToTheMinute(session, other)), ...billedOf(session) };
  }

  private readsAlikeToTheMinute(one: Session, other: Session): boolean {
    return one.name === null && other.name === null && minuteOf(this.firstStartOf(one)) === minuteOf(this.firstStartOf(other));
  }

  /** When the first session of the session's conversation started, looked up only for a conversation that is shown or told apart by it; its own start for a session of none. */
  private firstStartOf({ id, conversationId, startedAt }: Session): string {
    if (conversationId === null) return startedAt;
    const held = this.starts.get(conversationId);
    if (held !== undefined) return held;
    const [first] = this.store.conversations.get(conversationId)!.sessionIds;
    const start = first === id ? startedAt : this.sessionOf(first!)!.startedAt;
    this.starts.set(conversationId, start);
    return start;
  }

  /**
   * The current sessions of the project's other conversations of this name; none for a session of no conversation, such as a worker's own.
   * An open one is told only from the other open ones: one of its name that is not open is no longer there to mistake it for. A quiet one,
   * neither open nor ended, is told from the open ones and from the quiet ones whose last event is no earlier than its own, so the one used
   * last keeps its plain name however long nobody uses it. An ended one is told from all, so its work still says who acted.
   */
  private othersOf(session: Session): readonly Session[] {
    if (session.conversationId === null) return [];
    const namesakes = (this.currentSessions().byName.get(nameKey(session)) ?? []).filter(({ conversationId }) => conversationId !== session.conversationId);
    if (namesakes.length === 0 || session.endedAt !== null) return namesakes;
    if (this.isOpenForName(session)) return namesakes.filter((other) => this.isOpenForName(other));
    const { lastEventAt } = this.readNow();
    return namesakes.filter((other) => this.isOpenForName(other) || (other.endedAt === null && lastEventAt(other) >= lastEventAt(session)));
  }

  /** Whether a conversation, by its current session, is open for its name: the engine counts one as open for a while after its end, a name does not. */
  private isOpenForName({ id, endedAt }: Session): boolean {
    return endedAt === null && this.open().has(id);
  }

  /** The current session of each conversation. */
  private currentSessions(): NonNullable<NamedSessions["current"]> {
    if (this.current === null) {
      const sessions = this.store.sessions.currentPlannerSessions();
      this.current = { byConversation: new Map(sessions.map((session) => [session.conversationId!, session])), byName: Map.groupBy(sessions, nameKey) };
    }
    return this.current;
  }
}
