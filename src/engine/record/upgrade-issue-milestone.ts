// Schema version 37: a local issue names its milestone by `milestone_id`, a foreign key to `milestones`,
// in place of the title in its `milestone` text column, which goes (decision 01M902CCS99MF4A471FYVSQSQA).
// Each issue with a non-blank `milestone` and no `milestone_id` gets the `milestones` row of its repo with
// that title, made by a `milestone` event with no remote when there is none; an issue that names no repo
// takes the project folder's, as a NULL repo meant at version 18. Each such issue gets an updated event
// setting its `milestone_id`, stamped at the row's own last change, so a rebuild from events gives the
// same rows: the fold skips the retired `milestone` of older events. An issue whose older events changed
// only its `milestone` gets an event restating its `milestone_id` at its last change, so a rebuild keeps
// its `updated_at`. Nothing here reads today's projection code, so a later change to a table never
// changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });
/** The path of the project folder's own `repos` row, as at version 37. */
const PROJECT_FOLDER_PATH = ".";

type IssueRow = { id: string; title: string; repo_id: string | null; updated_at: string };
type RestatedRow = { id: string; milestone_id: string | null; updated_at: string };

/** Moves each issue's milestone title into a `milestones` row and its `milestone_id`, then drops `issues.milestone`. */
export function upgradeIssueMilestone(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const event = (kind: string, recordId: string, type: "created" | "updated", data: Record<string, unknown>, at: string): void => {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, kind, recordId, type, JSON.stringify(data), at);
  };

  const projectFolderRepo = (at: string): string => {
    const known = (db.query("SELECT id FROM repos WHERE path = ?").get(PROJECT_FOLDER_PATH) as { id: string } | null)?.id;
    if (known !== undefined) return known;
    const id = newId(lastEvent);
    event("repo", id, "created", { path: PROJECT_FOLDER_PATH }, at);
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, PROJECT_FOLDER_PATH, UPGRADE_ACTOR, at);
    return id;
  };

  const milestoneOf = (repoId: string, title: string, at: string): string => {
    const known = (db.query("SELECT id FROM milestones WHERE repo_id = ? AND title = ?").get(repoId, title) as { id: string } | null)?.id;
    if (known !== undefined) return known;
    const id = newId(lastEvent);
    event("milestone", id, "created", { title, state: "open", repo_id: repoId }, at);
    db.query("INSERT INTO milestones (id, title, description, state, repo_id, created_by, created_at, updated_at) VALUES (?, ?, '', 'open', ?, ?, ?, ?)").run(
      id,
      title,
      repoId,
      UPGRADE_ACTOR,
      at,
      at,
    );
    return id;
  };

  const moved = db
    .query("SELECT id, milestone AS title, repo_id, updated_at FROM issues WHERE milestone_id IS NULL AND milestone IS NOT NULL AND trim(milestone) <> '' ORDER BY id")
    .all() as IssueRow[];
  for (const issue of moved) {
    const milestoneId = milestoneOf(issue.repo_id ?? projectFolderRepo(issue.updated_at), issue.title, issue.updated_at);
    event("issue", issue.id, "updated", { milestone_id: milestoneId }, issue.updated_at);
    db.query("UPDATE issues SET milestone_id = ? WHERE id = ?").run(milestoneId, issue.id);
  }

  const movedIds = new Set(moved.map((issue) => issue.id));
  const restated = db
    .query(
      `SELECT issues.id, issues.milestone_id, issues.updated_at FROM issues WHERE EXISTS (
         SELECT 1 FROM events WHERE events.record_kind = 'issue' AND events.record_id = issues.id AND events.type = 'updated'
           AND json_type(events.data, '$.milestone') IS NOT NULL AND (SELECT count(*) FROM json_each(events.data)) = 1
       ) ORDER BY issues.id`,
    )
    .all() as RestatedRow[];
  for (const issue of restated) {
    if (!movedIds.has(issue.id)) event("issue", issue.id, "updated", { milestone_id: issue.milestone_id }, issue.updated_at);
  }

  db.run("ALTER TABLE issues DROP COLUMN milestone");
}
