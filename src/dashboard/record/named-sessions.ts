// Who a session is to a person: the name its host shows, its address and its host, and what tells it from another session of that name;
// and what the run of an agent that is no planner ran on.
import { type Actor, MINUTE_MS, oneWordName, PLANNER_ROLE, type Session, type Store } from "../../engine/index.ts";
import { type Billed, billedOf, NOT_RECORDED, type RanOn, ranOn } from "./ran-on.ts";

/**
 * A session as the pages name it: by the name its host shows, else by its address, else by its host alone.
 * `told_by` is what tells it from the project's other sessions: its name alone, or beside it its app, which is its host, its address, or both.
 * One with no address is told by `started_at` in its place, to the `second` when another with none started in the same minute. `billed_as` and `api` say how it is billed.
 */
export type NamedSession = { address: string | null; host: string; name: string | null; started_at: string; told_by: "name" | "app" | "address" | "app_and_address" | "second" | "app_and_second" } & Billed;

/** A planner's session behind a piece of work, named as it is now; `host_session_ids` are its host's own ids of the sessions that did the work, more than one when a clear came between. */
export type WorkPlanner = NamedSession & { host_session_ids: string[] };

/** Two names that differ only in case, spaces or marks are one to a reader. */
function nameKey({ hostName, name, host }: Session): string {
  const shown = hostName ?? name ?? host;
  return oneWordName(shown) || shown;
}

const minuteOf = ({ startedAt }: Session): number => Math.floor(Date.parse(startedAt) / MINUTE_MS);

const readsAlikeToTheMinute = (one: Session, other: Session): boolean => one.name === null && other.name === null && minuteOf(one) === minuteOf(other);

function toldBy(session: Session, namesakes: readonly Session[]): NamedSession["told_by"] {
  const { host } = session;
  const onApp = namesakes.filter((other) => other.host === host);
  const isElsewhere = namesakes.some((other) => other.host !== host);
  if (onApp.some((other) => readsAlikeToTheMinute(session, other))) return isElsewhere ? "app_and_second" : "second";
  if (onApp.length > 0) return isElsewhere ? "app_and_address" : "address";
  return isElsewhere ? "app" : "name";
}

const ranOnOfRun = (run: ReturnType<Store["getRun"]>): RanOn => (run === null ? NOT_RECORDED : ranOn({ ...run, requested_model: run.requestedModel }));

export class NamedSessions {
  /** By the id asked for and by its newest one, so an id asked for again runs no query. */
  private readonly known = new Map<string, NamedSession | null>();
  private readonly claimed = new Map<string, RanOn>();
  private readonly held = new Map<string, Session | null>();
  private readonly plannersOver = new Map<string, string | null>();
  private namesakes: ReadonlyMap<string, readonly Session[]> | null = null;

  constructor(private readonly store: Store) {}

  /** The session as it is now: the one that carries it on, once a clear ended it. */
  now(id: string): NamedSession {
    return this.find(id)!;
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

  /** The planners' sessions these ids name, in their order, each clear's chain once; a null and one the record does not hold are left out. */
  behind(ids: ReadonlyArray<string | null>): WorkPlanner[] {
    const idsOf = new Map<NamedSession, Set<string>>();
    for (const id of ids) {
      const named = id === null ? null : this.find(id);
      if (named !== null) idsOf.set(named, (idsOf.get(named) ?? new Set()).add(this.sessionOf(id!)!.hostSessionId));
    }
    return [...idsOf].map(([named, hostSessionIds]) => ({ ...named, host_session_ids: [...hostSessionIds] }));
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
    if (session === null) return null;
    return { address: session.name, host: session.host, name: session.hostName, started_at: session.startedAt, told_by: toldBy(session, this.othersOf(session)), ...billedOf(session) };
  }

  /** The project's other sessions of this name, each clear's chain as its newest one. */
  private othersOf(session: Session): readonly Session[] {
    if (this.namesakes === null) {
      const all = this.store.sessions.plannerSessions();
      const carriedOn = new Set(all.map(({ continuesId }) => continuesId));
      this.namesakes = Map.groupBy(all.filter(({ id }) => !carriedOn.has(id)), nameKey);
    }
    return (this.namesakes.get(nameKey(session)) ?? []).filter(({ id }) => id !== session.id);
  }
}
