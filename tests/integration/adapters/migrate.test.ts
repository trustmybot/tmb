// A plugin project's records carry over: `tmb migrate` run in a project copies a plugin
// database at schema v76 into the project's new record, and leaves the plugin's file as it was.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import { workspaceRepos } from "../../../src/engine/workspace/repos.ts";
import { sessionStartContext } from "../../../src/engine/session/start.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { tmbProcesses } from "../../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SCHEMA = readFileSync(path.join(import.meta.dir, "fixtures", "plugin-schema-v76.sql"), "utf8");
const t = tmbProcesses("tmb-migrate-");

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

afterAll(() => t.cleanup());

describe("a plugin project's records carry over", () => {
  let project: string;
  let dbPath: string;
  let hashBefore: string;
  let output: string;

  beforeAll(() => {
    const plugin = pluginWorkspace();
    dbPath = plugin.dbPath;
    hashBefore = sha256(dbPath);
    // The project folder is named like the repo, so the repo is chosen without --repo.
    project = path.join(plugin.workspace, "app");
    mkdirSync(project);
    t.git(project, "init", "-q", "-b", "main");
    t.tmb(["init"], project);
    output = t.tmb(["migrate"], project);
  });

  test("tmb migrate finds the plugin database above the project and says what it copied and what it left behind", () => {
    expect(output).toContain(dbPath);
    expect(output).toContain("(repo app)");
    // It names the record it wrote to: the one init made in the project.
    expect(output).toContain(`into ${path.join(project, ".tmb", "trajectory.db")}`);
    expect(output).toContain("2 issues, 2 notes and decisions, 3 tasks, 2 reviews, 1 check runs, 2 agent runs");
    expect(output).toContain("Left behind, as tmb has no such kind: 1 analysis, 1 answer, 2 intent, 1 question.");
    // Left open, so it holds tmb's updates back (trustmybot/tmb#61).
    expect(output).toContain("1 of the tasks are still open");
  });

  test("the plugin's database is byte for byte unchanged", () => {
    expect(sha256(dbPath)).toBe(hashBefore);
  });

  test("issues keep their title, body, state, milestone and time, with a note naming the plugin and GitHub numbers", () => {
    // Newest first, so reversed to the plugin's order.
    const issues = t.tmbJson<{ issues: { id: string; title: string; state: string; milestone: string | null }[] }>(["issue", "list", "--state", "all"], project).issues.reverse();
    expect(issues.map((issue) => [issue.title, issue.state, issue.milestone])).toEqual([
      ["Dark mode toggle", "closed", "Level 1"],
      ["Faster search", "open", null],
    ]);
    const store = openRecord(project);
    try {
      const dark = store.getIssue(issues[0]!.id)!;
      expect(dark.body).toBe("Users want a dark theme.");
      expect(dark.createdAt).toBe("2026-01-02T10:00:00.000Z");
      expect(dark.updatedAt).toBe("2026-01-05T10:00:00.000Z");
      const bodies = store.listDiscussions(dark.id).map((d) => [d.kind, d.body, d.createdBy.kind === "agent" ? d.createdBy.role : "human"]);
      // The plugin's intent, question, answer and analysis records are left behind, not made notes.
      expect(bodies).toEqual([
        ["decision", "Use CSS variables for the theme.", "planner"],
        ["note", "Keep the default light.", "human"],
        ["note", "Carried over from the plugin's issue 1 (GitHub #41, repo app).", "human"],
      ]);
      expect(store.newestDecision(dark.id)?.body).toBe("Use CSS variables for the theme.");
      expect(store.search("CSS variables").map((hit) => hit.issueId)).toContain(dark.id);
    } finally {
      store.close();
    }
  });

  test("tasks carry their branch, commits, kind and spec, not the plugin's status; finished ones are closed", () => {
    const store = openRecord(project);
    try {
      const tasks = store.listTasks();
      expect(tasks.map((task) => [task.title, task.state, task.branch, task.kind, task.commitSha, task.baseCommit, task.reviewMode])).toEqual([
        ["Theme variables", "closed", "feat/dark-mode", "code", "abc123", "base000", "agile"],
        ["Document the toggle", "closed", "docs/dark-mode", "docs", null, null, null],
        ["Index search", "open", "perf/search", "code", null, "base111", null],
      ]);
      expect(tasks[0]!.spec).toBe("## Spec\nAdd CSS variables.");
      expect(tasks[1]!.spec).toBe("Document the toggle");
      expect(tasks.some((task) => task.spec.includes("status"))).toBe(false);
      expect(tasks[0]!.createdAt).toBe("2026-01-02T11:00:00.000Z");
      expect(tasks.map((task) => task.createdBy)).toEqual(tasks.map(() => ({ kind: "agent", role: "planner", host: "claude-code" })));

      const checks = store.listCheckRuns(tasks[0]!.id);
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ commitSha: "abc123", result: "passed", startedAt: "2026-01-04T10:00:00.000Z" });
      expect(checks[0]!.commands).toEqual([{ command: "bun test", status: "passed", exitCode: 0, elapsedSeconds: 12.5, outputTail: "3 pass" }]);
    } finally {
      store.close();
    }
  });

  test("reviews, agent runs and one import naming the migration carry over; dropped features and other repos do not", () => {
    const db = new Database(path.join(project, ".tmb", "trajectory.db"), { readonly: true });
    try {
      const reviews = db.query("SELECT target_kind, target, verdict, findings, created_by FROM reviews ORDER BY id").all() as Record<string, string>[];
      expect(reviews.map((review) => [review.target_kind, review.target, review.verdict])).toEqual([
        ["commit", "abc000", "fail"],
        ["commit", "abc123", "pass"],
      ]);
      const failFindings = JSON.parse(reviews[0]!.findings!) as Record<string, unknown>[];
      expect(failFindings[0]).toMatchObject({ attempt: 1, feedback: "Missing a test." });
      expect(failFindings[1]).toMatchObject({ criterion: "SC1", probe: "bun test", status: "fixed", severity: "blocking" });
      // A probe list that is not JSON is kept as written rather than stopping the copy.
      expect(failFindings[2]).toEqual({ probe: "not json" });
      expect(JSON.parse(reviews[0]!.created_by!)).toEqual({ kind: "agent", role: "reviewer", host: "claude-code" });

      const runs = db.query("SELECT role, task_id IS NULL AS issue_level, ended_at, outcome, cost FROM runs ORDER BY id").all() as Record<string, unknown>[];
      expect(runs.map((run) => [run.role, run.issue_level, run.outcome])).toEqual([
        ["worker", 0, "completed"],
        ["planner", 1, null],
      ]);
      expect(JSON.parse(runs[0]!.cost as string)).toMatchObject({ tokens_in: 1000, tokens_out: 200 });

      // The migration is one import from the plugin.
      const imports = db.query("SELECT source, repo, detail FROM imports").all() as { source: string; repo: string | null; detail: string }[];
      expect(imports.map((entry) => [entry.source, entry.repo])).toEqual([["plugin", "app"]]);
      const detail = JSON.parse(imports[0]!.detail) as {
        repo: string;
        leftBehind: Record<string, number>;
        ids: { issues: Record<string, string>; tasks: Record<string, string> };
      };
      expect(detail.repo).toBe("app");
      expect(detail.leftBehind).toEqual({ intent: 2, question: 1, answer: 1, analysis: 1 });
      expect(Object.keys(detail.ids.issues)).toEqual(["1", "2"]);
      expect(Object.keys(detail.ids.tasks)).toEqual(["10", "11", "12"]);

      const all = db.query("SELECT body FROM discussions").all() as { body: string }[];
      expect(all.some((row) => row.body.includes("Not carried") || row.body.includes("System note"))).toBe(false);
    } finally {
      db.close();
    }
  });

  test("a rebuild from the events gives the same record", () => {
    const store = openRecord(project);
    try {
      const before = { issues: store.listIssues(), tasks: store.listTasks() };
      store.rebuildProjections();
      expect({ issues: store.listIssues(), tasks: store.listTasks() }).toEqual(before);
    } finally {
      store.close();
    }
  });

  test("a second migration into the same record is refused", () => {
    const again = t.run(["migrate"], project);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("already holds issues or tasks");
  });
});

describe("tmb migrate refuses", () => {
  test("a plugin database serving several repos when the project is none of them, until --repo names one", () => {
    const plugin = pluginWorkspace();
    const project = path.join(plugin.workspace, "elsewhere");
    mkdirSync(project);
    t.tmb(["init"], project);
    const refused = t.run(["migrate"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("several repos (app, other); name one with --repo");
    expect(t.tmb(["migrate", "--repo", "other"], project)).toContain("1 issues, 1 notes and decisions, 1 tasks");
  });

  test("a database at another plugin schema version, and touches nothing", () => {
    const plugin = pluginWorkspace();
    const db = new Database(plugin.dbPath);
    db.run("UPDATE plugin_meta SET schema_version = 75");
    db.close();
    const hash = sha256(plugin.dbPath);
    const project = path.join(plugin.workspace, "app");
    mkdirSync(project);
    t.tmb(["init"], project);
    const refused = t.run(["migrate"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("plugin schema version 75; the migration reads version 76");
    expect(sha256(plugin.dbPath)).toBe(hash);
  });

  test("a file that is not a plugin database", () => {
    const project = path.join(t.scratch, "plain");
    mkdirSync(project);
    t.tmb(["init"], project);
    const file = path.join(t.scratch, "not-plugin.db");
    writeFileSync(file, "");
    new Database(file).close();
    const refused = t.run(["migrate", "--from", file], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("not a tmb plugin database");
  });

  test("a project with no plugin database above it", () => {
    const project = path.join(t.scratch, "lonely");
    mkdirSync(project);
    const refused = t.run(["migrate"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("no plugin database");
  });

  // trustmybot/tmb#161: run before init, the records went into a new record in another folder.
  test("before tmb init, naming tmb init, and creates no record anywhere", () => {
    const plugin = pluginWorkspace();
    const project = path.join(plugin.workspace, "app");
    mkdirSync(project);
    t.git(project, "init", "-q", "-b", "main");
    const refused = t.run(["migrate"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("run tmb init here first, then tmb migrate");
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
    expect(existsSync(path.join(plugin.workspace, ".tmb"))).toBe(false);
  });

  test("into a record in a folder above the repo that does not serve it, and names it", () => {
    const plugin = pluginWorkspace();
    // A single-repo project above, whose record the nearest-record rule would find.
    const outer = plugin.workspace;
    t.git(outer, "init", "-q", "-b", "main");
    t.tmb(["init"], outer);
    const project = path.join(outer, "app");
    mkdirSync(project);
    t.git(project, "init", "-q", "-b", "main");
    const refused = t.run(["migrate"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`the nearest tmb record, ${path.join(outer, ".tmb", "trajectory.db")}, belongs to a folder above this repo`);
    expect(t.tmbJson<{ issues: unknown[] }>(["issue", "list", "--state", "all"], outer).issues).toEqual([]);
    // Once init has made the repo's own record, the records go there.
    t.tmb(["init"], project);
    expect(t.tmb(["migrate"], project)).toContain(`into ${path.join(project, ".tmb", "trajectory.db")}`);
  });
});

// trustmybot/tmb#193: a multi-repo plugin project goes into one workspace record.
describe("a multi-repo plugin project into a workspace", () => {
  /** A workspace (not a git work tree) holding a git repo per name, set up by tmb init, over the plugin database. */
  function workspaceOver(repoNames: string[], options: { repoless?: boolean } = {}): { workspace: string } {
    const plugin = pluginWorkspace();
    if (options.repoless) {
      const db = new Database(plugin.dbPath);
      db.exec(`INSERT INTO issues (id, objective, description, status, created_at, updated_at, repo) VALUES
        (4, 'Shared docs', 'For every repo.', 'open', '2026-01-05T10:00:00.000Z', '2026-01-05T10:00:00.000Z', NULL)`);
      db.close();
    }
    for (const name of repoNames) {
      const repo = path.join(plugin.workspace, name);
      mkdirSync(repo);
      t.git(repo, "init", "-q", "-b", "main");
      writeFileSync(path.join(repo, "README.md"), name);
      t.git(repo, "add", ".");
      t.git(repo, "commit", "-q", "-m", "first");
    }
    t.tmb(["init"], plugin.workspace);
    return { workspace: plugin.workspace };
  }

  function tasksByRepo(workspace: string): Record<string, string[]> {
    const store = openRecord(workspace);
    try {
      const byRepo: Record<string, string[]> = {};
      for (const task of store.listTasks()) (byRepo[task.repo ?? "."] ??= []).push(task.branch ?? "");
      for (const branches of Object.values(byRepo)) branches.sort();
      return byRepo;
    } finally {
      store.close();
    }
  }

  test("with no --repo, every plugin repo of the same name is copied in one run, each task naming its repo", () => {
    const { workspace } = workspaceOver(["app", "other"], { repoless: true });
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("(repo app)");
    expect(output).toContain("(repo other)");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
    // The plugin's issue of no repo is copied once.
    const titles = t.tmbJson<{ issues: { title: string }[] }>(["issue", "list", "--state", "all"], workspace).issues.map((issue) => issue.title);
    expect(titles.filter((title) => title === "Shared docs")).toHaveLength(1);
    expect(titles).toHaveLength(4);

    // A re-run copies nothing twice.
    const again = t.run(["migrate"], workspace);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("app: already migrated into this record");
    const named = t.run(["migrate", "--repo", "app"], workspace);
    expect(named.status).toBe(1);
    expect(named.stderr).toContain("the plugin's repo app is already migrated into this record");
  });

  test("one repo at a time: a second repo is no longer refused, and shared issues come only with the first", () => {
    const { workspace } = workspaceOver(["app", "other"], { repoless: true });
    expect(t.tmb(["migrate", "--repo", "app"], workspace)).toContain("3 issues");
    const second = t.tmb(["migrate"], workspace);
    expect(second).toContain("(repo other)");
    expect(second).toContain("1 issues, 1 notes and decisions, 1 tasks");
    expect(second).toContain("Not copied: the plugin's repo app: already migrated into this record.");
    expect(t.tmbJson<{ issues: unknown[] }>(["issue", "list", "--state", "all"], workspace).issues).toHaveLength(4);
  });

  test("a plugin repo with no workspace repo of its name is named with the flag that maps it, and --into maps it", () => {
    const { workspace } = workspaceOver(["web", "other"]);
    mkdirSync(path.join(workspace, "notes"));
    t.tmb(["init"], workspace);
    const first = t.tmb(["migrate"], workspace);
    expect(first).toContain("(repo other)");
    expect(first).toContain("Not copied: the plugin's repo app: the workspace has no repo of that name; map it with --repo app --into <workspace repo>.");

    // No fallback: --repo alone does not guess.
    const unmapped = t.run(["migrate", "--repo", "app"], workspace);
    expect(unmapped.status).toBe(1);
    expect(unmapped.stderr).toContain("name where its rows go with --repo app --into <workspace repo>");
    expect(unmapped.stderr).toContain("the plugin's repos are app, other; the workspace's are notes, other, web");

    const folder = t.run(["migrate", "--repo", "app", "--into", "notes"], workspace);
    expect(folder.status).toBe(1);
    expect(folder.stderr).toContain("notes is a folder that is not a repo");

    expect(t.tmb(["migrate", "--repo", "app", "--into", "web"], workspace)).toContain("(repo app, into web)");
    expect(tasksByRepo(workspace)).toEqual({ web: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
  });

  /** Whether the workspace's settings still hold the repo as exempt. */
  function isExempt(workspace: string, name: string): boolean {
    const store = openRecord(workspace);
    try {
      return workspaceRepos(store)?.[name]?.exempt === true;
    } finally {
      store.close();
    }
  }

  test("an exempt repo named with --repo takes its plugin repo's history and stays exempt", () => {
    const { workspace } = workspaceOver(["app", "other"]);
    t.tmb(["onboard", "--repo", "app", "--exempt", "--yes"], workspace);
    const before = t.run(["doctor"], workspace).stdout;
    expect(before).toContain("migrate --repo app");

    const migrated = t.run(["migrate", "--repo", "app"], workspace);
    expect(migrated.status).toBe(0);
    expect(migrated.stdout).toContain("(repo app)");
    expect(migrated.stdout).toContain("2 issues, 2 notes and decisions, 3 tasks, 2 reviews, 1 check runs, 2 agent runs");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"] });
    expect(isExempt(workspace, "app")).toBe(true);

    // doctor no longer offers the migrate that is done.
    expect(t.run(["doctor"], workspace).stdout).not.toContain("migrate --repo app");

    const again = t.run(["migrate", "--repo", "app"], workspace);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("the plugin's repo app is already migrated into this record");
  });

  test("with no --repo, an exempt repo of the same name is copied and not listed as left out", () => {
    const { workspace } = workspaceOver(["app", "other"]);
    t.tmb(["onboard", "--repo", "app", "--exempt", "--yes"], workspace);
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("(repo app)");
    expect(output).toContain("(repo other)");
    expect(output).not.toContain("Not copied");
    expect(tasksByRepo(workspace)).toEqual({ app: ["docs/dark-mode", "feat/dark-mode", "perf/search"], other: ["other/x"] });
    expect(isExempt(workspace, "app")).toBe(true);
  });

  test("an exempt repo takes another plugin repo's history with --into", () => {
    const { workspace } = workspaceOver(["web", "other"]);
    t.tmb(["onboard", "--repo", "web", "--exempt", "--yes"], workspace);
    expect(t.tmb(["migrate", "--repo", "app", "--into", "web"], workspace)).toContain("(repo app, into web)");
    expect(tasksByRepo(workspace)).toEqual({ web: ["docs/dark-mode", "feat/dark-mode", "perf/search"] });
    expect(isExempt(workspace, "web")).toBe(true);
  });

  /**
   * A linked worktree of `repo` on a new branch that holds one commit the base branch does not, and
   * the plugin task of that branch given the worktree and `status`, as the plugin left a task's work.
   */
  function pluginCheckout(workspace: string, repo: string, pluginTask: number, branch: string, status: string): { worktree: string; commit: string } {
    const repoDir = path.join(workspace, repo);
    const worktree = path.join(workspace, ".claude", "worktrees", branch.replace("/", "-"));
    t.git(repoDir, "worktree", "add", "-q", "-b", branch, worktree, "main");
    writeFileSync(path.join(worktree, "work.md"), `the work of ${branch}`);
    t.git(worktree, "add", ".");
    t.git(worktree, "commit", "-q", "-m", `work on ${branch}`);
    const db = new Database(path.join(workspace, ".claude", "tmb", "trajectory.db"));
    db.query("UPDATE tasks SET worktree_path = ?, status = ? WHERE id = ?").run(worktree, status, pluginTask);
    db.close();
    return { worktree, commit: t.git(worktree, "rev-parse", "HEAD") };
  }

  /** Whether the branch still holds the commit, unmerged, and git still lists its worktree with the work in it. */
  function checkoutIntact(repoDir: string, branch: string, checkout: { worktree: string; commit: string }): boolean {
    const branchAt = t.git(repoDir, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
    const listed = t.git(repoDir, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${checkout.worktree}`);
    return branchAt === checkout.commit && listed && existsSync(path.join(checkout.worktree, "work.md"));
  }

  function taskOfBranch(workspace: string, branch: string) {
    const store = openRecord(workspace);
    try {
      return store.listTasks().find((task) => task.branch === branch)!;
    } finally {
      store.close();
    }
  }

  // A migrated task is history: tmb did not make its branch or its worktree, so it never removes them.
  for (const exempt of [true, false]) {
    test(`a session start with no task open leaves a migrated closed task's unmerged branch and worktree in ${exempt ? "an exempt" : "a managed"} repo`, () => {
      const { workspace } = workspaceOver(["app", "other"]);
      const repoDir = path.join(workspace, "app");
      // The plugin's escalated and failed tasks are closed in the record, so no task is open after the migration.
      const escalated = pluginCheckout(workspace, "app", 11, "docs/dark-mode", "escalated");
      const failed = pluginCheckout(workspace, "app", 12, "perf/search", "failed");
      if (exempt) t.tmb(["onboard", "--repo", "app", "--exempt", "--yes"], workspace);
      t.tmb(["migrate", "--repo", "app"], workspace);
      expect(isExempt(workspace, "app")).toBe(exempt);

      // The copied task still shows its branch and its worktree, as history.
      const task = taskOfBranch(workspace, "docs/dark-mode");
      expect(task).toMatchObject({ state: "closed", repo: "app", branch: "docs/dark-mode", worktree: escalated.worktree });
      const store = openRecord(workspace);
      try {
        expect(store.listTasks("open")).toEqual([]);
      } finally {
        store.close();
      }

      sessionStartContext(workspace, false);

      expect(checkoutIntact(repoDir, "docs/dark-mode", escalated)).toBe(true);
      expect(checkoutIntact(repoDir, "perf/search", failed)).toBe(true);
      expect(t.git(repoDir, "status", "--porcelain")).toBe("");
      // doctor does not offer to remove them either.
      const doctor = t.run(["doctor"], workspace).stdout;
      expect(doctor).not.toContain(escalated.worktree);
      expect(doctor).not.toContain("the branch docs/dark-mode");
      expect(taskOfBranch(workspace, "docs/dark-mode")).toMatchObject({ branch: "docs/dark-mode", worktree: escalated.worktree });
    });
  }

  for (const exempt of [true, false]) {
    test(`task_drop on a migrated open task in ${exempt ? "an exempt" : "a managed"} repo ends it in the record and leaves its worktree and branch`, () => {
      const { workspace } = workspaceOver(["app", "other"]);
      const repoDir = path.join(workspace, "app");
      const running = pluginCheckout(workspace, "app", 12, "perf/search", "running");
      if (exempt) t.tmb(["onboard", "--repo", "app", "--exempt", "--yes"], workspace);
      t.tmb(["migrate", "--repo", "app"], workspace);
      const task = taskOfBranch(workspace, "perf/search");
      expect(task).toMatchObject({ state: "open", worktree: running.worktree });

      const dropped = t.tool(workspace, "task_drop", { id: task.id, reason: "nobody will finish it" });
      expect(dropped.leftAlone).toBe(`task ${task.id} was migrated from the plugin, so tmb did not make its branch or its worktree and leaves them as they are`);
      expect(dropped).toMatchObject({ cleanupProblems: [], cleanedUp: [], keptBranch: null });
      expect(dropped.brief).toMatchObject({ state: "dropped", dropReason: "nobody will finish it", branch: "perf/search", worktree: running.worktree });
      expect(checkoutIntact(repoDir, "perf/search", running)).toBe(true);

      // With no task open now, a session start leaves the dropped task's checkout too.
      sessionStartContext(workspace, false);
      expect(checkoutIntact(repoDir, "perf/search", running)).toBe(true);
    });
  }

  test("a folder that is not a repo is refused as a target, and left out with no --repo", () => {
    const { workspace } = workspaceOver(["other"]);
    mkdirSync(path.join(workspace, "app"));
    t.tmb(["init"], workspace);
    const named = t.run(["migrate", "--repo", "app"], workspace);
    expect(named.status).toBe(1);
    expect(named.stderr).toContain("the plugin's repo app cannot go to app: app is a folder that is not a repo, so tmb does no work in it");
    const output = t.tmb(["migrate"], workspace);
    expect(output).toContain("Not copied: the plugin's repo app: app is a folder that is not a repo, so tmb does no work in it; map it with --repo app --into <workspace repo>.");
    expect(tasksByRepo(workspace)).toEqual({ other: ["other/x"] });
  });

  test("--into is refused in a single-repo project", () => {
    const plugin = pluginWorkspace();
    const project = path.join(plugin.workspace, "app");
    mkdirSync(project);
    t.git(project, "init", "-q", "-b", "main");
    t.tmb(["init"], project);
    const refused = t.run(["migrate", "--repo", "app", "--into", "web"], project);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--into names a workspace repo, and this project is a single repo");
  });
});
