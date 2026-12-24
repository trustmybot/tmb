// The tasks a pull request is linked to, each with how the link was made: written by the syncer as one list. They
// only trace (docs/architecture/TRAJECTORY.md, "A pull request is linked to its work by evidence").
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { assertOneOf, PULL_REQUEST_TASK_LINK_SOURCES, type PullRequestTaskLinkSource } from "./values.ts";

/** A task a pull request is linked to: `tmb` on one it delivers, `commit` on one whose commit it holds. */
export type LinkedTask = { task: string; linkSource: PullRequestTaskLinkSource };

export class PullRequestTaskRepository {
  constructor(private readonly log: EventLog) {}

  /** The tasks a pull request is linked to, oldest first. */
  list(pullRequestId: string): LinkedTask[] {
    return this.log.db.query("SELECT task_id AS task, link_source AS linkSource FROM pull_request_tasks WHERE pull_request_id = ? ORDER BY task_id").all(pullRequestId) as LinkedTask[];
  }

  /** The links a pull request has once `found` takes the place of those held: a `tmb` link held is never removed. */
  after(pullRequestId: string, found: readonly LinkedTask[]): LinkedTask[] {
    const delivered = this.list(pullRequestId).filter(({ linkSource }) => linkSource === "tmb");
    const links = new Map([...found, ...delivered].map((link) => [link.task, link]));
    return [...links.values()].sort((a, b) => (a.task < b.task ? -1 : 1));
  }

  /** Puts `found` in the place of the links held, by one event, as `after` says, and returns them. Writes nothing when the record holds just those. */
  recordTasks(actor: Actor, pullRequestId: string, found: readonly LinkedTask[]): LinkedTask[] {
    for (const { linkSource } of found) assertOneOf("a pull request's link to a task", PULL_REQUEST_TASK_LINK_SOURCES, linkSource);
    return this.log.transaction(() => {
      const links = this.after(pullRequestId, found);
      if (JSON.stringify(links) !== JSON.stringify(this.list(pullRequestId))) {
        this.log.update(actor, "pull_request", pullRequestId, { linked_tasks: links.map(({ task, linkSource }) => ({ task_id: task, link_source: linkSource })) });
      }
      return links;
    });
  }
}
