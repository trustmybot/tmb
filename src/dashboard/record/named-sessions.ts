// Who a session is to a person: the name its host shows, its address and its host, and what tells it from another session of that name.
import { oneWordName, type Session, type Store } from "../../engine/index.ts";

/**
 * A session as the pages name it: by the name its host shows, else by its address, else by its host alone.
 * `told_by` is what tells it from the project's other sessions: its name alone, or beside it its app, which is its host, its address, or both.
 * One with no address is told by `started_at` in its place.
 */
export type NamedSession = { address: string | null; host: string; name: string | null; started_at: string; told_by: "name" | "app" | "address" | "app_and_address" };

/** Two names that differ only in case, spaces or marks are one to a reader. */
function nameKey({ hostName, name, host }: Session): string {
  const shown = hostName ?? name ?? host;
  return oneWordName(shown) || shown;
}

function toldBy({ host }: Session, namesakes: readonly Session[]): NamedSession["told_by"] {
  const isOnApp = namesakes.some((other) => other.host === host);
  const isElsewhere = namesakes.some((other) => other.host !== host);
  if (isOnApp) return isElsewhere ? "app_and_address" : "address";
  return isElsewhere ? "app" : "name";
}

export class NamedSessions {
  /** By the id asked for and by its newest one, so an id asked for again runs no query. */
  private readonly known = new Map<string, NamedSession | null>();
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

  private read(id: string): NamedSession | null {
    const session = this.store.getSession(id);
    if (session === null) return null;
    return { address: session.name, host: session.host, name: session.hostName, started_at: session.startedAt, told_by: toldBy(session, this.othersOf(session)) };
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
