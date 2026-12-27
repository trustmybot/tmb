// Which base commits `tmb index --commits` compared with a repo's areas and concepts, so that a planner's session
// start says how many are left. A meta row, never an event.
import type { EventLog } from "./event-log.ts";

const COMPARED_COMMITS_KEY = "compared_commits";

/** Commits compared, on the base branch's first-parent line: those that follow `after`, up to `to`. */
export type ComparedRange = { after: string; to: string };

export type RepoCompared = {
  /** The base commit after which commits count: up to it nothing is left to compare for any area. */
  start: string;
  /** What was compared for all areas after `start`, past a gap. */
  all: ComparedRange[];
  /** What was compared after `start` for one area and those nested in it, by the area's name. */
  areas: Record<string, ComparedRange[]>;
};

export class ComparedCommitsRepository {
  constructor(private readonly log: EventLog) {}

  /** What was compared in the repo with this id; null before anything counted its base commits. */
  of(repoId: string): RepoCompared | null {
    return this.byRepo()[repoId] ?? null;
  }

  /** Changes what one repo holds in one transaction, `change` included, so two runs at once never undo each other. */
  change(repoId: string, change: (kept: RepoCompared | null) => RepoCompared): void {
    this.log.transaction(() => {
      const byRepo = this.byRepo();
      const value = JSON.stringify({ ...byRepo, [repoId]: change(byRepo[repoId] ?? null) });
      this.log.write(() => this.log.db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(COMPARED_COMMITS_KEY, value));
    });
  }

  /** Runs `work` with a write that finds the record locked failing at once, for a caller that nothing may hold up. */
  withoutWaiting<T>(work: () => T): T {
    const { timeout } = this.log.db.query("PRAGMA busy_timeout").get() as { timeout: number };
    this.log.db.run("PRAGMA busy_timeout = 0");
    try {
      return work();
    } finally {
      this.log.db.run(`PRAGMA busy_timeout = ${timeout}`);
    }
  }

  private byRepo(): Record<string, RepoCompared> {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(COMPARED_COMMITS_KEY) as { value: string } | null;
    return row === null ? {} : (JSON.parse(row.value) as Record<string, RepoCompared>);
  }
}
