// What a planner's session start says doctor found (docs/architecture/COMMUNICATION.md "When the syncer runs"):
// kept from the last check, so the start itself runs none. A meta row, never an event.
import type { EventLog } from "./event-log.ts";

/** The key under which the record keeps the state of the checks that run after a session start. */
const START_CHECKS_KEY = "start_checks";

export type StartChecksState = {
  /** When a session start last started the checks, which holds back the next start's; null before the first. */
  startedAt: string | null;
  /** The record's id of the session whose start that was; null when it opened none. */
  startingSession: string | null;
  /** When the checks last ended, and how many things they found that need a look; null before the first time. */
  found: { at: string; things: number } | null;
};

export class StartChecksRepository {
  constructor(private readonly log: EventLog) {}

  state(): StartChecksState {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(START_CHECKS_KEY) as { value: string } | null;
    return { startedAt: null, startingSession: null, found: null, ...(row === null ? {} : (JSON.parse(row.value) as Partial<StartChecksState>)) };
  }

  /** Changes the state's named parts in one transaction, so a start's claim and a check's result never undo each other. */
  setState(changes: Partial<StartChecksState>): void {
    this.log.transaction(() => {
      const value = JSON.stringify({ ...this.state(), ...changes });
      this.log.write(() => this.log.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(START_CHECKS_KEY, value));
    });
  }
}
