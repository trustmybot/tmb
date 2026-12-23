// A repo's milestones as the record itself makes and changes them. The rows the syncer mirrors are
// written in mirror.ts, and a title an issue names makes its row in issues.ts.
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import { selectWithRepoName } from "./repos.ts";
import { ValueError } from "./values.ts";

export type MilestoneState = "open" | "closed";

/** A milestone: `description` is "" when it has none, `dueOn` a day as YYYY-MM-DD or null for none, `repo` its workspace name, null for the project folder. */
export type Milestone = {
  id: string;
  title: string;
  description: string;
  dueOn: string | null;
  state: MilestoneState;
  repoId: string;
  repo: string | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

export type NewMilestone = { title: string; description?: string; dueOn?: string | null; repoId: string };

/** What an update sets; a field left out stays as it is. */
export type MilestoneChanges = { title?: string; description?: string; dueOn?: string | null; state?: MilestoneState };

/** The column each change sets. */
const CHANGED_COLUMNS = { title: "title", description: "description", dueOn: "due_on", state: "state" } as const satisfies Record<keyof MilestoneChanges, string>;

type MilestoneRow = { id: string; title: string; description: string; due_on: string | null; state: MilestoneState; repo_id: string; repo: string | null; created_by: string; created_at: string; updated_at: string };

export class MilestoneRepository {
  constructor(private readonly log: EventLog) {}

  /** Makes an open milestone with no remote; a title its repo's milestones already have is refused. */
  createMilestone(actor: Actor, { title, description = "", dueOn = null, repoId }: NewMilestone): string {
    return this.log.transaction(() => {
      this.assertTitleFree(repoId, title);
      return this.log.create(actor, "milestone", { title, description, due_on: dueOn, state: "open", repo_id: repoId });
    });
  }

  /** Changes a milestone and says which fields differed; with none, no event is written. */
  updateMilestone(actor: Actor, id: string, changes: MilestoneChanges): (keyof MilestoneChanges)[] {
    return this.log.transaction(() => {
      const held = this.getMilestone(id);
      if (held === null) throw new ValueError(`no milestone ${id} in the record`);
      const changed = (["title", "description", "dueOn", "state"] as const).filter((field) => changes[field] !== undefined && changes[field] !== held[field]);
      if (changed.length === 0) return changed;
      if (changed.includes("title")) this.assertTitleFree(held.repoId, changes.title!);
      this.log.update(actor, "milestone", id, Object.fromEntries(changed.map((field) => [CHANGED_COLUMNS[field], changes[field]])));
      return changed;
    });
  }

  /** The milestone with this id, local or mirrored; null for one gone from its remote, which no page shows. */
  getMilestone(id: string): Milestone | null {
    const row = this.log.db.query(`${selectWithRepoName("milestones")} WHERE milestones.id = ? AND milestones.remote_gone_at IS NULL`).get(id) as MilestoneRow | null;
    if (row === null) return null;
    const { title, description, state, repo } = row;
    return { id: row.id, title, description, dueOn: row.due_on, state, repoId: row.repo_id, repo, createdBy: actorOf(row.created_by), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  /** Refuses a blank title, and one a milestone of the repo has already: local, mirrored or gone from its remote. */
  private assertTitleFree(repoId: string, title: string): void {
    if (title.trim() === "") throw new ValueError(`a milestone's title must be non-blank, got ${JSON.stringify(title)}`);
    const holder = this.log.db.query("SELECT remote_gone_at FROM milestones WHERE repo_id = ? AND title = ?").get(repoId, title) as { remote_gone_at: string | null } | null;
    if (holder === null) return;
    // No page shows a gone milestone, so the refusal says why the title is taken.
    const gone = holder.remote_gone_at === null ? "" : ", kept in the record though it is gone from its remote";
    throw new ValueError(`the repo already has a milestone titled ${JSON.stringify(title)}${gone}; choose another title. The record is unchanged.`);
  }
}
