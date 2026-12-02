// A plugin project's records carry over: `tmb migrate` run in a project copies a plugin
// database at schema v76 into the project's new record, and leaves the plugin's file as it was.
// The migration of a multi-repo plugin project into a workspace is in migrate-workspace.test.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmbProcesses } from "../../lib/tmb-processes.ts";
import { pluginFixtures } from "./migrate-plugin.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const t = tmbProcesses("tmb-migrate-");
const { pluginWorkspace, sha256, openRecord } = pluginFixtures(t);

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

  test("tasks carry their branch, commits, kind and spec, not the plugin's status; finished ones are done", () => {
    const store = openRecord(project);
    try {
      const tasks = store.listTasks();
      expect(tasks.map((task) => [task.title, task.state, task.branch, task.kind, task.commitSha, task.baseCommit, task.reviewMode])).toEqual([
        ["Theme variables", "done", "feat/dark-mode", "code", "abc123", "base000", "agile"],
        ["Document the toggle", "done", "docs/dark-mode", "docs", null, null, null],
        ["Index search", "in_progress", "perf/search", "code", null, "base111", null],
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
      const reviews = db
        .query("SELECT t.title, r.feature_id, r.commit_sha, r.verdict, r.findings, r.created_by FROM reviews r LEFT JOIN tasks t ON t.id = r.task_id ORDER BY r.id")
        .all() as Record<string, string | null>[];
      expect(reviews.map((review) => [review.title, review.feature_id, review.commit_sha, review.verdict])).toEqual([
        ["Theme variables", null, "abc000", "fail"],
        ["Theme variables", null, "abc123", "pass"],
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
      const imports = db.query("SELECT source, repos.path AS repo, detail FROM imports LEFT JOIN repos ON repos.id = imports.repo_id").all() as { source: string; repo: string | null; detail: string }[];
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
    // Migrate finds the record above only by the climb, which the test flag turns off.
    const flag = t.env.TMB_TEST;
    delete t.env.TMB_TEST;
    try {
      const refused = t.run(["migrate"], project);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(`the nearest tmb record, ${path.join(outer, ".tmb", "trajectory.db")}, belongs to a folder above this repo`);
      expect(t.tmbJson<{ issues: unknown[] }>(["issue", "list", "--state", "all"], outer).issues).toEqual([]);
      // Once init has made the repo's own record, the records go there.
      t.tmb(["init"], project);
      expect(t.tmb(["migrate"], project)).toContain(`into ${path.join(project, ".tmb", "trajectory.db")}`);
    } finally {
      if (flag !== undefined) t.env.TMB_TEST = flag;
    }
  });
});
