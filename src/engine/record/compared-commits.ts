// Which base commits `tmb index --commits` compared with a repo's areas and concepts, so that a planner's session
// start says how many are left. A meta row, never an event.
import type { EventLog } from "./event-log.ts";

const COMPARED_COMMITS_KEY = "compared_commits";

/** Commits compared, on the base branch's first-parent line: those that follow `after`, up to `to`. */
export type ComparedRange = { after: string; to: string };

export type RepoCompared = {
  /** The base commit up to which nothing is left to compare for any area. */
  start: string;
  /** What was compared for all areas after `start`, past a gap. */
  all: ComparedRange[];
  /** What was compared after `start` for one area and those nested in it, by the area's name. */
  areas: Record<string, ComparedRange[]>;
};

export class ComparedCommitsRepository {
  constructor(private readonly log: EventLog) {}

  /** What was compared in the repo with this id; null before the first run that compared a base commit. */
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

  private byRepo(): Record<string, RepoCompared> {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(COMPARED_COMMITS_KEY) as { value: string } | null;
    return row === null ? {} : (JSON.parse(row.value) as Record<string, RepoCompared>);
  }
}
