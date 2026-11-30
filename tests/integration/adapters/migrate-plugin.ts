// The plugin database the migrate tests copy from: a schema v76 workspace serving two repos, and
// the readers the tests check the copy with. Each test file passes its own tmb processes.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import type { tmbProcesses } from "../../lib/tmb-processes.ts";

const SCHEMA = readFileSync(path.join(import.meta.dir, "fixtures", "plugin-schema-v76.sql"), "utf8");

/** The plugin fixtures, making their workspaces in the scratch folder of `t`. */
export function pluginFixtures(t: ReturnType<typeof tmbProcesses>) {
  /** A plugin workspace serving two repos, as `.claude/tmb/trajectory.db` above the repos' folders. */
  function pluginWorkspace(): { workspace: string; dbPath: string } {
    const workspace = path.join(t.scratch, `workspace-${crypto.randomUUID().slice(0, 8)}`);
    const dbPath = path.join(workspace, ".claude", "tmb", "trajectory.db");
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath, { create: true });
    db.exec(SCHEMA);
    db.exec(`
      INSERT INTO repos (name, path) VALUES ('app', '/w/app'), ('other', '/w/other');
      INSERT INTO milestones (name, repo) VALUES ('Level 1', 'app');
      INSERT INTO issues (id, objective, description, status, created_at, updated_at, closed_at, gh_iid, repo, milestone) VALUES
        (1, 'Dark mode toggle', 'Users want a dark theme.', 'closed', '2026-01-02T10:00:00.000Z', '2026-01-05T10:00:00.000Z', '2026-01-05T10:00:00.000Z', 41, 'app', 'Level 1'),
        (2, 'Faster search', 'Search is slow on big projects.', 'open', '2026-01-03T10:00:00.000Z', '2026-01-03T10:00:00.000Z', NULL, NULL, 'app', NULL),
        (3, 'Other repo work', 'Not for this project.', 'open', '2026-01-04T10:00:00.000Z', '2026-01-04T10:00:00.000Z', NULL, NULL, 'other', NULL);
      INSERT INTO discussions (issue_id, author, kind, body, repo, created_at) VALUES
        (1, 'bro', 'intent', 'Add a toggle in settings.', 'app', '2026-01-02T10:01:00.000Z'),
        (1, 'bro', 'decision', 'Use CSS variables for the theme.', 'app', '2026-01-02T10:02:00.000Z'),
        (1, 'human', 'note', 'Keep the default light.', 'app', '2026-01-02T10:03:00.000Z'),
        (1, 'code-reviewer', 'question', 'Is the toggle persisted?', 'app', '2026-01-02T10:04:00.000Z'),
        (1, 'bro', 'answer', 'Yes, in local storage.', 'app', '2026-01-02T10:05:00.000Z'),
        (2, 'bro', 'analysis', 'The scan is linear.', 'app', '2026-01-03T10:01:00.000Z'),
        (2, 'bro', 'intent', 'Add an index.', 'app', '2026-01-03T10:02:00.000Z'),
        (3, 'bro', 'question', 'Other repo, not counted.', 'other', '2026-01-04T10:03:00.000Z'),
        (3, 'bro', 'note', 'Not carried.', 'other', '2026-01-04T10:01:00.000Z'),
        (-1, 'bro', 'note', 'System note, not carried.', NULL, '2026-01-04T10:02:00.000Z');
      INSERT INTO tasks (id, issue_id, branch_id, title, description, status, spec_body, commit_sha, created_at, updated_at, completed_at,
                         base_sha, workflow_mode, no_code_class, repo) VALUES
        (10, 1, 'feat/dark-mode', 'Theme variables', 'Add the variables', 'closed', '## Spec\nAdd CSS variables.', 'abc123',
         '2026-01-02T11:00:00.000Z', '2026-01-04T11:00:00.000Z', '2026-01-04T11:00:00.000Z', 'base000', 'agile', NULL, 'app'),
        (11, 1, 'docs/dark-mode', '', 'Document the toggle', 'escalated', '', NULL,
         '2026-01-02T12:00:00.000Z', '2026-01-02T12:00:00.000Z', NULL, NULL, NULL, 'docs', 'app'),
        (12, 2, 'perf/search', 'Index search', 'Add an index', 'running', 'Index it.', NULL,
         '2026-01-03T11:00:00.000Z', '2026-01-03T11:00:00.000Z', NULL, 'base111', NULL, NULL, 'app'),
        (13, 3, 'other/x', 'Other task', 'Elsewhere', 'pending', '', NULL,
         '2026-01-04T11:00:00.000Z', '2026-01-04T11:00:00.000Z', NULL, NULL, NULL, NULL, 'other');
      INSERT INTO validation_attempts (task_id, attempt_n, agent, verdict, feedback, mcp_available, repo, created_at, reviewed_sha, probes_json) VALUES
        (10, 1, 'code-reviewer', 'fail', 'Missing a test.', 1, 'app', '2026-01-03T09:00:00.000Z', 'abc000', 'not json'),
        (10, 2, 'code-reviewer', 'pass', 'All good.', 1, 'app', '2026-01-04T09:00:00.000Z', 'abc123', '[{"target":"t","probe_cmd":"bun test","observed":"ok"}]');
      INSERT INTO review_findings (id, task_id, attempt_n, criterion_id, probe_cmd, expected, observed, status, created_at, severity) VALUES
        ('F10-1', 10, 1, 'SC1', 'bun test', 'a test for the toggle', 'none', 'fixed', '2026-01-03T09:00:00.000Z', 'blocking');
      INSERT INTO verification_runs (id, task_id, commit_sha, source, started_at, finished_at, exit_code, budget_s) VALUES
        (100, 10, 'abc123', 'gate', '2026-01-04T10:00:00.000Z', '2026-01-04T10:01:00.000Z', 0, 600);
      INSERT INTO verification_run_commands (run_id, ordinal, command, exit_code, elapsed_s, output_tail) VALUES
        (100, 0, 'bun test', 0, 12.5, '3 pass');
      INSERT INTO agent_runs (task_id, issue_id, agent_type, tokens_in, tokens_out, started_at, completed_at, host, exit_reason) VALUES
        (10, 1, 'swe', 1000, 200, '2026-01-02T11:05:00.000Z', '2026-01-02T11:30:00.000Z', 'claude', 'completed'),
        (NULL, 2, 'bro', NULL, NULL, '2026-01-03T10:05:00.000Z', NULL, 'claude', NULL),
        (13, 3, 'swe', NULL, NULL, '2026-01-04T11:05:00.000Z', NULL, 'claude', NULL);
      INSERT INTO audit (issue_id, event_type, summary, created_at) VALUES (1, 'hook_call', 'not carried', '2026-01-02T10:00:00.000Z');
      INSERT INTO roundtables (issue_id, topic, created_at) VALUES (1, 'dropped feature', '2026-01-02T10:00:00.000Z');
    `);
    db.close();
    return { workspace, dbPath };
  }

  function sha256(file: string): string {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  }

  function openRecord(project: string): Store {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    return opened.store;
  }

  return { pluginWorkspace, sha256, openRecord };
}
