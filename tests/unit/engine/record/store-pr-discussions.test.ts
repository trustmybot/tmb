// Schema version 28 (trustmybot/tmb#411): a discussion belongs to an issue or to a pull request,
// exactly one, and a run names the configured agent that ran it and the model it ran on.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { HOST_ID } from "../../../../src/adapters/claude-code/host.ts";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { OPERATIONS } from "../../../../src/engine/tools/handlers/operation-table.ts";
import { search } from "../../../../src/engine/tools/handlers/operations.ts";
import { runList } from "../../../../src/engine/tools/handlers/trail.ts";
import { HUMAN, PLANNER, WORKER, dbPath, expectOnlyRepoRequiredEvents, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/acme/web";
const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

/** Rebuilds the projections from the events and expects every table, and the search index, as it was. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

/** A store with an issue and a pull request the syncer mirrored. */
function withPullRequest(): { s: Store; issueId: string; pullRequestId: string } {
  const s = (store = openTestStore());
  const issueId = s.createIssue(PLANNER, { title: "Goal", body: "the goal" });
  const repoId = s.registerRepo(HUMAN, null);
  const pullRequestId = s.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/7`, repo_id: repoId, state: "open", remote: REMOTE, remote_id: "PR7" });
  return { s, issueId, pullRequestId };
}

describe("an upgrade from v27 (trustmybot/tmb#472)", () => {
  test("keeps every discussion and run with NULL new columns but the source of its effort, events and the search index unchanged, no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 27)) runStep(old, step);
    old.run("PRAGMA user_version = 27");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const issueId = newId();
    event("issue", issueId, "created", { title: "Goal", body: "b", milestone: null }, at(1));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Goal', 'b', 'open', ?, ?, ?)").run(issueId, by, at(1), at(1));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Goal', 'b')").run(issueId, issueId);
    for (const [n, kind, body] of [[2, "note", "a note on the cache"], [3, "decision", "use the cache"]] as const) {
      const id = newId();
      event("discussion", id, "created", { issue_id: issueId, kind, body }, at(n));
      old.query("INSERT INTO discussions (id, issue_id, kind, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, issueId, kind, body, by, at(n));
      old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('discussion', ?, ?, '', ?)").run(id, issueId, body);
    }
    for (const [n, ended] of [[4, true], [5, false]] as const) {
      const id = newId();
      const data = { task_id: null, role: "reviewer", started_at: at(n), ended_at: null, outcome: null, cost: null, feature_id: null, host: "host-a", effort: "high" };
      event("run", id, "created", data, at(n));
      old.query("INSERT INTO runs (id, role, started_at, host, effort, created_by, created_at) VALUES (?, 'reviewer', ?, 'host-a', 'high', ?, ?)").run(id, at(n), by, at(n));
      if (ended) {
        event("run", id, "updated", { ended_at: at(n + 1), outcome: "stopped" }, at(n + 1));
        old.query("UPDATE runs SET ended_at = ?, outcome = 'stopped' WHERE id = ?").run(at(n + 1), id);
      }
    }
    const oldComments = old.query("SELECT * FROM discussions ORDER BY id").all() as Record<string, unknown>[];
    const oldRuns = old.query("SELECT * FROM runs ORDER BY id").all() as Record<string, unknown>[];
    const oldEvents = old.query(EVENTS_SQL).all();
    const oldSearch = old.query("SELECT * FROM search ORDER BY record_id").all();
    const oldIndexes = old.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'discussions' AND sql IS NOT NULL ORDER BY name").all() as { name: string }[];
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 48 });
      expect(db.query("SELECT * FROM comments ORDER BY id").all()).toEqual(oldComments.map((row) => ({ ...row, pull_request_id: null, author_association: null })));
      expect(db.query("SELECT * FROM runs ORDER BY id").all()).toEqual(oldRuns.map((row) => ({ ...row, model: null, runner: null, extension_id: null, requested_model: null, amount: null, effort_source: "transcript" })));
      // No row changed, so no event was written before version 39, and the search index kept its rows.
      expectOnlyRepoRequiredEvents(db, oldEvents);
      // Version 32 names a discussion's search rows a comment.
      expect(db.query("SELECT * FROM search ORDER BY record_id").all()).toEqual((oldSearch as { record_kind: string }[]).map((row) => (row.record_kind === "discussion" ? { ...row, record_kind: "comment" } : row)));
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      // Every index the table had is kept, and the pull request's one is new.
      const indexes = (db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'comments' AND sql IS NOT NULL ORDER BY name").all() as { name: string }[]).map((row) => row.name);
      expect(indexes).toEqual([...oldIndexes.map((row) => row.name.replace("idx_discussions_", "idx_comments_")), "idx_comments_pull_request"].sort());
    });
    // Readers keep their old answers, with pullRequestId null.
    expect(s.listComments(issueId).map((comment) => [comment.kind, comment.issueId, comment.pullRequestId])).toEqual([
      ["note", issueId, null],
      ["decision", issueId, null],
    ]);
    expect(s.newestDecision(issueId)).toMatchObject({ body: "use the cache", pullRequestId: null });
    expect(s.search("cache").map((hit) => hit.issueId)).toEqual([issueId, issueId]);
    expect(s.unendedRuns().map((run) => [run.model, run.runner])).toEqual([[null, null]]);
    expectRebuildEqual(s);
  });

  test("the rebuilt table refuses a row with neither an issue nor a pull request, and one with both", () => {
    const { s, issueId, pullRequestId } = withPullRequest();
    s.close();
    store = undefined;
    const db = new Database(dbPath);
    try {
      const insert = (issue: string | null, pullRequest: string | null) =>
        db.query("INSERT INTO comments (id, issue_id, pull_request_id, kind, body, created_by, created_at) VALUES (?, ?, ?, 'note', 'b', '{}', 'now')").run(newId(), issue, pullRequest);
      expect(() => insert(null, null)).toThrow(/CHECK/);
      expect(() => insert(issueId, pullRequestId)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

describe("a pull request's comment (trustmybot/tmb#411)", () => {
  test("a note or a decision is written on a pull request and listed oldest first; an issue's comments read as before plus pullRequestId null", () => {
    const { s, issueId, pullRequestId } = withPullRequest();
    const onIssue = s.appendComment(PLANNER, { issueId, kind: "note", body: "on the issue" });
    const first = s.appendComment(PLANNER, { pullRequestId, kind: "note", body: "first on the pull request" });
    const second = s.appendComment(HUMAN, { pullRequestId, kind: "decision", body: "merge after the review" });
    expect(s.listPullRequestComments(pullRequestId)).toEqual([
      { id: first, issueId: null, pullRequestId, kind: "note", body: "first on the pull request", remoteAuthor: null, authorAssociation: null, createdBy: PLANNER, createdAt: expect.any(String) },
      { id: second, issueId: null, pullRequestId, kind: "decision", body: "merge after the review", remoteAuthor: null, authorAssociation: null, createdBy: HUMAN, createdAt: expect.any(String) },
    ]);
    expect(s.listComments(issueId)).toEqual([
      { id: onIssue, issueId, pullRequestId: null, kind: "note", body: "on the issue", remoteAuthor: null, authorAssociation: null, createdBy: PLANNER, createdAt: expect.any(String) },
    ]);
    // A pull request's decision is not the issue's.
    expect(s.newestDecision(issueId)).toBeNull();
    expect(s.listPullRequestComments(newId())).toEqual([]);
    expectRebuildEqual(s);
  });

  test("neither an issue nor a pull request, both, or a pull request the record does not hold is refused with a ValueError", () => {
    const { s, issueId, pullRequestId } = withPullRequest();
    expect(() => s.appendComment(PLANNER, { kind: "note", body: "nowhere" })).toThrow(ValueError);
    expect(() => s.appendComment(PLANNER, { issueId, pullRequestId, kind: "note", body: "both" })).toThrow(ValueError);
    expect(() => s.appendComment(PLANNER, { pullRequestId: newId(), kind: "note", body: "lost" })).toThrow(/no pull request/);
    // The syncer's comment is held to the same rule.
    const comment = { kind: "comment", body: "a comment", remote: REMOTE };
    expect(() => s.mirror.createMirrored(SYNCER, "comment", { ...comment, remote_id: "C1" })).toThrow(ValueError);
    expect(() => s.mirror.createMirrored(SYNCER, "comment", { ...comment, remote_id: "C2", issue_id: issueId, pull_request_id: pullRequestId })).toThrow(ValueError);
    expect(peek((db) => db.query("SELECT count(*) AS n FROM comments").get())).toEqual({ n: 0 });
  });

  test("a comment mirrored from the remote may be on a pull request, and follows the remote's edits", () => {
    const { s, pullRequestId } = withPullRequest();
    const id = s.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pullRequestId, kind: "comment", body: "please rename it", remote_author: "teammate", remote: REMOTE, remote_id: "C9" });
    s.mirror.updateMirrored(SYNCER, "comment", id, { body: "please rename the flag" });
    expect(s.listPullRequestComments(pullRequestId)).toEqual([expect.objectContaining({ id, kind: "comment", body: "please rename the flag", remoteAuthor: "teammate", issueId: null })]);
    expect(s.search("flag")).toEqual([{ kind: "comment", id, issueId: null, pullRequestId, title: `https://${REMOTE}/pull/7`, state: "open", snippet: "please rename the flag" }]);
    expectRebuildEqual(s);
  });

  test("search finds a pull request's comment with issueId null, and every other hit reads as before", () => {
    const { s, issueId, pullRequestId } = withPullRequest();
    const onIssue = s.appendComment(PLANNER, { issueId, kind: "note", body: "the widget cache" });
    const onPullRequest = s.appendComment(PLANNER, { pullRequestId, kind: "decision", body: "the widget stays" });
    const hits = s.search("widget");
    expect(hits).toHaveLength(2);
    expect(hits.find((hit) => hit.id === onIssue)).toEqual({ kind: "comment", id: onIssue, issueId, ref: null, title: "Goal", state: "open", snippet: "the widget cache" });
    expect(hits.find((hit) => hit.id === onPullRequest)).toEqual({ kind: "comment", id: onPullRequest, issueId: null, pullRequestId, title: `https://${REMOTE}/pull/7`, state: "open", snippet: "the widget stays" });
    // The search tool answers the same.
    expect(search(s, PLANNER, { query: "widget stays" })).toEqual([hits.find((hit) => hit.id === onPullRequest)!]);
  });
});

/** A project folder of its own, for the tests that go through the gate or Claude Code's hooks. */
let project: string;
const savedProjectDir = process.env.CLAUDE_PROJECT_DIR;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-pr-comments-")));
  delete process.env.CLAUDE_PROJECT_DIR;
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  if (savedProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = savedProjectDir;
});

function withProject<T>(use: (s: Store) => T, create = false): T {
  const opened = openProjectStore(project, { create });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** An open task with a ready worktree, for a worker to start on. */
function openTask(): string {
  const worktree = mkdtempSync(path.join(project, "wt-"));
  return withProject((s) => s.appendTask(PLANNER, { issueId: s.createIssue(PLANNER, { title: "Goal" }), title: "Work", spec: "{}", state: "in_progress", worktree }), true);
}

/** A transcript in Claude Code's JSON lines, one assistant message per model and output tokens given. */
function transcript(models: [string, number][]): string {
  const file = path.join(project, `agent-${newId()}.jsonl`);
  writeFileSync(file, models.map(([model, output], n) => JSON.stringify({ type: "assistant", message: { id: `m${n}`, model, content: [], usage: { input_tokens: 1, output_tokens: output } } })).join("\n"));
  return file;
}

const agentCall = (toolInput: Record<string, unknown>) =>
  adapter.answerHook("pre-tool-use", JSON.stringify({ hook_event_name: "PreToolUse", cwd: project, tool_name: "Agent", tool_input: toolInput }), { unattended: false });
const agentStop = (agentType: string, transcriptFile?: string) =>
  adapter.answerHook("subagent-stop", JSON.stringify({ cwd: project, agent_type: agentType, ...(transcriptFile === undefined ? {} : { agent_transcript_path: transcriptFile }) }), { unattended: false });

describe("a run's runner and model (trustmybot/tmb#411)", () => {
  test("the store keeps a run's runner and model, refuses a blank one, and a rebuild gives the same rows", () => {
    const s = (store = openTestStore());
    const id = s.appendRun(WORKER, { role: "worker", runner: "worker", requestedModel: "opus" });
    expect(s.getRun(id)).toMatchObject({ runner: "worker", model: null, requestedModel: "opus" });
    const bare = s.appendRun(WORKER, { role: "worker" });
    expect(s.getRun(bare)).toMatchObject({ runner: null, model: null });
    for (const blank of ["", "  "]) {
      expect(() => s.appendRun(WORKER, { role: "worker", runner: blank })).toThrow(ValueError);
      expect(() => s.appendRun(WORKER, { role: "worker", requestedModel: blank })).toThrow(ValueError);
      expect(() => s.endRun(WORKER, bare, { outcome: "stopped", model: blank })).toThrow(ValueError);
    }
    // The model a stop resolves is the run's model, and the one the start asked for stays as requested_model; a run that named none gets no requested_model.
    s.endRun(WORKER, id, { outcome: "finished", model: "claude-sonnet-5" });
    s.endRun(WORKER, bare, { outcome: "stopped", model: "claude-sonnet-5" });
    expect(s.getRun(id)).toMatchObject({ model: "claude-sonnet-5", requestedModel: "opus" });
    expect(s.getRun(bare)).toMatchObject({ model: "claude-sonnet-5", requestedModel: null });
    expectRebuildEqual(s);
  });

  test("a worker's run records its runner from subagent_type and the Agent call's model as requested_model when it opens; its model is empty until its transcript names it", () => {
    const taskId = openTask();
    expect(agentCall({ subagent_type: "worker", model: "sonnet", prompt: `task_id=${taskId}` })).toBe("");
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ runner: "worker", model: null, requestedModel: "sonnet", endedAt: null }));
    expect(agentStop("worker", transcript([["claude-opus-5-5", 50]]))).toBe("");
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ runner: "worker", model: "claude-opus-5-5", requestedModel: "sonnet", outcome: "stopped", usageSource: "transcript" }));
  });

  test("a run whose Agent call names no model takes, at its stop, the transcript's model with the most output tokens", () => {
    withProject(() => undefined, true);
    expect(agentCall({ subagent_type: "reviewer", prompt: "review it" })).toBe("");
    withProject((s) => expect(s.openRuns("reviewer")[0]).toMatchObject({ runner: "reviewer", model: null }));
    expect(agentStop("reviewer", transcript([["claude-haiku-5", 10], ["claude-opus-5-5", 40], ["claude-haiku-5", 20]]))).toBe("");
    withProject((s) => expect(s.pageRuns({ role: "reviewer", limit: 1, offset: 0 }).runs[0]).toMatchObject({ runner: "reviewer", model: "claude-opus-5-5", outcome: "stopped" }));
  });

  test("a late stop's transcript gives its model to the run that ended with its task, and a run with a model keeps it", () => {
    const taskId = openTask();
    decide({ type: "before-agent-start", projectDir: project, host: HOST_ID, role: "worker", runner: "worker", action: `task_id=${taskId}` });
    withProject((s) => s.updateTask(PLANNER, taskId, { state: "done", move: { cause: "folded", causeRef: null } }));
    withProject((s) => {
      const [run] = s.listTaskRuns(taskId);
      s.endRun(PLANNER, run!.id, { outcome: "finished", cost: null });
    });
    expect(agentStop("worker", transcript([["claude-opus-5-5", 5]]))).toBe("");
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ runner: "worker", model: "claude-opus-5-5", outcome: "finished" }));
  });

  test("both stay NULL where the host gives neither: no subagent_type in the event, and a stop with no transcript", () => {
    const taskId = openTask();
    decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "worker", action: `task_id=${taskId}` });
    decide({ type: "after-agent-stop", projectDir: project, host: "host-a", role: "worker", action: "worker" });
    withProject((s) => expect(s.listTaskRuns(taskId)[0]).toMatchObject({ runner: null, model: null, outcome: "stopped" }));
    // A cost the host reported itself names no transcript, so it gives no model.
    const second = openTask();
    decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "worker", action: `task_id=${second}` });
    decide({ type: "after-agent-stop", projectDir: project, host: "host-a", role: "worker", action: "worker", task: second, cost: [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
    withProject((s) => expect(s.listTaskRuns(second)[0]).toMatchObject({ model: null, usageSource: "host_report" }));
  });

  test("the runs list gives a run's runner, and its model apart from the one it was asked for", () => {
    const s = (store = openTestStore());
    const ended = s.appendRun(WORKER, { role: "worker", runner: "worker", requestedModel: "opus" });
    s.endRun(WORKER, ended, { outcome: "finished", model: "claude-opus-5-5" });
    s.appendRun(WORKER, { role: "worker", runner: "worker", requestedModel: "opus" });
    s.appendRun(WORKER, { role: "reviewer" });
    expect(runList(s, PLANNER, {}).runs.map((run) => [run.role, run.runner, run.model, run.requestedModel])).toEqual([
      ["reviewer", null, null, null],
      ["worker", "worker", null, "opus"],
      ["worker", "worker", "claude-opus-5-5", "opus"],
    ]);
  });
});

describe("the MCP tools (parallel session constraint)", () => {
  test("no tool name or input schema changed: the runs list and search take the inputs they took", () => {
    expect(Object.keys(OPERATIONS)).toContain("run_list");
    expect(Object.keys(OPERATIONS)).toContain("issue_search");
    expect(Object.keys(OPERATIONS)).toContain("issue_note");
    expect(Object.keys(OPERATIONS.run_list.inputSchema.properties ?? {}).sort()).toEqual(["limit", "offset", "run_role", "state", "task_id"]);
    expect(Object.keys(OPERATIONS.issue_search.inputSchema.properties ?? {}).sort()).toEqual(["limit", "query"]);
    expect(Object.keys(OPERATIONS.issue_note.inputSchema.properties ?? {}).sort()).toEqual(["body", "issue_id", "kind"]);
  });
});
