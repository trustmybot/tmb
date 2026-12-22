// A feature branch's or task's pull request is a `pull_requests` row linked to it, and features and
// tasks keep no `pr_url` (trustmybot/tmb#405).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { type RecordKind, applyEvent } from "../../../../src/engine/record/projections.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "../../../../src/engine/record/schema.ts";
import { Folder } from "../../../../src/syncer/index.ts";
import { changes } from "../../syncer/sync-fixtures.ts";
import { PLANNER, WORKER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const TMB = "github.com/trustmybot/tmb";
const pr = (n: number) => `https://github.com/trustmybot/tmb/pull/${n}`;
const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

const pullRequests = (db: Database) =>
  db.query("SELECT url, feature_id, task_id, state, author, head_commit, remote, remote_id FROM pull_requests ORDER BY url").all() as Record<string, string | null>[];
const pullRequestEvents = (db: Database) => (db.query("SELECT count(*) AS n FROM events WHERE record_kind = 'pull_request'").get() as { n: number }).n;
const columnsOf = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);

describe("a pull request is a pull_requests row linked to its feature branch or task (trustmybot/tmb#405)", () => {
  /**
   * Leaves a version-20 database as tmb at version 20 wrote it: features and tasks that kept their
   * pull request's address in `pr_url`, one of them already mirrored by the syncer and linked to
   * nothing, one mirrored and linked to its task, and the rest not mirrored at all.
   */
  function version20Database() {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 20)) runStep(old, step);
    old.run("PRAGMA user_version = 20");
    const write = (actor: Actor, kind: RecordKind, data: Record<string, unknown>, n: number, type: "created" | "updated" = "created", id = newId()): string => {
      const event = { id: newId(), recordKind: kind, recordId: id, type, data, actor, at: at(n) };
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(event.id, kind, id, type, JSON.stringify(data), actor.kind, actor.kind === "agent" ? actor.role : null, actor.kind === "agent" ? actor.host : null, actor.kind === "tmb" ? actor.source : null, event.at);
      applyEvent(old, event);
      return id;
    };
    // tmb at version 20 kept the address on the feature or task, by an updated event that set it.
    const keepUrl = (kind: "feature" | "task", id: string, data: { state: string; pr_url: string }, n: number) => {
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, 'updated', ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, JSON.stringify(data), at(n));
      old.query(`UPDATE ${kind}s SET state = ?, pr_url = ?, updated_at = ? WHERE id = ?`).run(data.state, data.pr_url, at(n), id);
    };
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const repo = write(PLANNER, "repo", { path: "." }, 0);
    const remote = write(syncer, "remote", { repo_id: repo, url: TMB }, 1);
    const issue = write(PLANNER, "issue", { title: "Work", body: "" }, 2);
    const feature = (name: string, n: number) => write(PLANNER, "feature", { name, base_branch: "dev", base_commit: "abc1234", repo_id: repo }, n);
    const task = (n: number) => write(PLANNER, "task", { issue_id: issue, title: `Task ${n}`, spec: "", state: "pending", repo_id: repo }, n);
    const opened = feature("feat/opened", 3);
    const mirrored = feature("feat/mirrored", 4);
    const none = feature("feat/none", 5);
    const closed = feature("feat/closed", 6);
    const truest = task(7);
    const linked = task(8);
    // The syncer mirrored #2 before anything said whose it was, and #4 after its task kept it.
    write(syncer, "pull_request", { url: pr(2), repo_id: repo, state: "merged", remote, remote_id: "R2" }, 9);
    keepUrl("feature", opened, { state: "pr_open", pr_url: pr(1) }, 10);
    keepUrl("feature", mirrored, { state: "merged", pr_url: pr(2) }, 11);
    keepUrl("feature", closed, { state: "closed", pr_url: pr(5) }, 12);
    keepUrl("task", truest, { state: "closed", pr_url: pr(3) }, 13);
    keepUrl("task", linked, { state: "closed", pr_url: pr(4) }, 14);
    write(syncer, "pull_request", { url: pr(4), repo_id: repo, task_id: linked, state: "open", remote, remote_id: "R4" }, 15);
    old.close();
    return { repo, remote, opened, mirrored, none, closed, truest, linked };
  }

  test("an upgrade from v20 keeps every link, prUrl reads the same, and a rebuild from events gives the same rows", () => {
    const ids = version20Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);

    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(columnsOf(db, "features")).not.toContain("pr_url");
      expect(columnsOf(db, "tasks")).not.toContain("pr_url");
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(pullRequests(db)).toEqual([
        { url: pr(1), feature_id: ids.opened, task_id: null, state: "open", author: null, head_commit: null, remote: ids.remote, remote_id: null },
        { url: pr(2), feature_id: ids.mirrored, task_id: null, state: "merged", author: null, head_commit: null, remote: ids.remote, remote_id: "R2" },
        { url: pr(3), feature_id: null, task_id: ids.truest, state: "open", author: null, head_commit: null, remote: ids.remote, remote_id: null },
        { url: pr(4), feature_id: null, task_id: ids.linked, state: "open", author: null, head_commit: null, remote: ids.remote, remote_id: "R4" },
        { url: pr(5), feature_id: ids.closed, task_id: null, state: "closed", author: null, head_commit: null, remote: ids.remote, remote_id: null },
      ]);
      // A new row is stamped at its opener's last change; a linked one keeps its own.
      expect(db.query("SELECT created_at, updated_at FROM pull_requests WHERE url = ?").get(pr(1))).toEqual({ created_at: at(10), updated_at: at(10) });
      expect(db.query("SELECT updated_at FROM pull_requests WHERE url = ?").get(pr(2))).toEqual({ updated_at: at(9) });
      expect(db.query("SELECT updated_at FROM features WHERE id = ?").get(ids.opened)).toEqual({ updated_at: at(10) });
      expect(
        db.query("SELECT record_kind, type, count(*) AS n FROM events WHERE actor_source = 'upgrade' GROUP BY record_kind, type ORDER BY record_kind, type").all(),
      ).toEqual([
        // Version 30 names the repo of the issue that named none, and version 43 gives it its status.
        { record_kind: "issue", type: "updated", n: 2 },
        { record_kind: "pull_request", type: "created", n: 3 },
        { record_kind: "pull_request", type: "updated", n: 1 },
      ]);
    });

    // Every reader returns the address it returned before.
    expect(Object.fromEntries(s.listFeatures().map((feature) => [feature.id, feature.prUrl]))).toEqual({
      [ids.opened]: pr(1),
      [ids.mirrored]: pr(2),
      [ids.none]: null,
      [ids.closed]: pr(5),
    });
    expect(s.getTask(ids.truest)?.prUrl).toBe(pr(3));
    expect(s.listTasks().map((task) => task.prUrl)).toEqual([pr(3), pr(4)]);
    expect(s.pullRequestUrls()).toEqual([pr(1), pr(2), pr(3), pr(4), pr(5)]);
    expect(s.mirror.openerOf(pr(2))).toEqual({ featureId: ids.mirrored, taskId: null });

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("feature_pr's write makes the row once, linked to the feature, and a second write updates it", () => {
    const s = (store = openTestStore());
    const feature = s.createFeature(PLANNER, { name: "feat/pr", baseBranch: "dev", baseCommit: "abc1234" });
    s.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(7), prHeadCommit: "abc1234" });
    expect(s.getFeature(feature)).toMatchObject({ state: "pr_open", prUrl: pr(7) });
    expect(peek(pullRequests)).toEqual([{ url: pr(7), feature_id: feature, task_id: null, state: "open", author: null, head_commit: "abc1234", remote: null, remote_id: null }]);

    // Opened again at a new tip: the same row, moved to it, by one event.
    const events = peek(pullRequestEvents);
    s.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(7), prHeadCommit: "def5678" });
    expect(peek(pullRequests)).toEqual([{ url: pr(7), feature_id: feature, task_id: null, state: "open", author: null, head_commit: "def5678", remote: null, remote_id: null }]);
    expect(peek(pullRequestEvents)).toBe(events + 1);
    // The same write again changes nothing on the row.
    s.updateFeature(PLANNER, feature, { prUrl: pr(7), prHeadCommit: "def5678" });
    expect(peek(pullRequestEvents)).toBe(events + 1);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("task_pr's write makes the row linked to the task, naming the remote the record holds", () => {
    const s = (store = openTestStore());
    const remote = s.mirror.remoteOf({ kind: "tmb", source: "syncer" }, TMB);
    const issue = s.createIssue(PLANNER, { title: "Work", body: "" });
    const task = s.appendTask(PLANNER, { issueId: issue, title: "Truest" });
    s.updateTask(WORKER, task, { state: "done", move: { cause: "merged", causeRef: null }, prUrl: pr(8), prHeadCommit: "abc1234" });
    s.updateTask(WORKER, task, { prUrl: pr(8), prHeadCommit: "abc1234" });
    expect(s.getTask(task)).toMatchObject({ state: "done", prUrl: pr(8) });
    expect(peek(pullRequests)).toEqual([{ url: pr(8), feature_id: null, task_id: task, state: "open", author: null, head_commit: "abc1234", remote, remote_id: null }]);
    expect(s.pullRequestUrls()).toEqual([pr(8)]);
  });

  test("a fork's pull request names the upstream as its remote and origin as its head_remote (trustmybot/tmb#411)", () => {
    const s = (store = openTestStore());
    const upstream = s.mirror.remoteOf({ kind: "tmb", source: "syncer" }, TMB);
    const headRemotes = () => peek((db) => db.query("SELECT url, remote, head_remote FROM pull_requests ORDER BY url").all());
    const feature = s.createFeature(PLANNER, { name: "feat/fork", baseBranch: "dev", baseCommit: "abc1234" });
    s.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(9), prHeadCommit: "abc1234", prHeadRemote: "github.com/me/tmb" });
    const issue = s.createIssue(PLANNER, { title: "Work", body: "" });
    const task = s.appendTask(PLANNER, { issueId: issue, title: "Truest" });
    s.updateTask(WORKER, task, { prUrl: pr(10), prHeadCommit: "abc1234", prHeadRemote: "github.com/me/tmb" });
    // Not a fork: no head_remote, as before.
    const plain = s.createFeature(PLANNER, { name: "feat/plain", baseBranch: "dev", baseCommit: "abc1234" });
    s.updateFeature(PLANNER, plain, { state: "pr_open", prUrl: pr(11), prHeadCommit: "abc1234" });
    expect(headRemotes()).toEqual([
      { url: pr(10), remote: upstream, head_remote: "github.com/me/tmb" },
      { url: pr(11), remote: upstream, head_remote: null },
      { url: pr(9), remote: upstream, head_remote: "github.com/me/tmb" },
    ]);

    // The same write again, or in another case as GitHub ignores case, changes nothing on the row.
    const events = peek(pullRequestEvents);
    s.updateFeature(PLANNER, feature, { prUrl: pr(9), prHeadCommit: "abc1234", prHeadRemote: "github.com/Me/TMB" });
    expect(peek(pullRequestEvents)).toBe(events);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("the syncer's mirror of the same address links to tmb's row and makes no second one", () => {
    const s = (store = openTestStore());
    const feature = s.createFeature(PLANNER, { name: "feat/mirror", baseBranch: "dev", baseCommit: "abc1234" });
    // changes() holds pull request #2 on the remote.
    s.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(2), prHeadCommit: "abc1234" });
    const [made] = peek((db) => db.query("SELECT id FROM pull_requests").all() as { id: string }[]);

    // The milestone, the issue and both comments: the one on pull request #2 sits on tmb's row.
    expect(new Folder(s, ".").fold(changes()).created).toBe(4);
    const rows = peek((db) => db.query("SELECT id, feature_id, author, remote_id FROM pull_requests").all());
    expect(rows).toEqual([{ id: made!.id, feature_id: feature, author: null, remote_id: "P2" }]);
    expect(s.mirror.findMirrored("pull_request", "P2")).toMatchObject({ id: made!.id, remote: TMB, url: pr(2) });
    expect(s.getFeature(feature)?.prUrl).toBe(pr(2));
    expect(s.listPullRequestComments(made!.id).map((comment) => comment.body)).toEqual(["on a pull request"]);

    // A second fold finds it by its remote id and writes nothing.
    const events = peek(pullRequestEvents);
    new Folder(s, ".").fold(changes());
    expect(peek(pullRequestEvents)).toBe(events);
  });
});

test("failed checks retain distinct runs, attempts and commits across polls and replay", () => {
  const s = (store = openTestStore());
  const feature = s.createFeature(PLANNER, { name: "feat/checks", baseBranch: "dev", baseCommit: "abc1234" });
  s.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(20), prHeadCommit: "abc1234" });
  const pullRequestId = peek((db) => (db.query("SELECT id FROM pull_requests WHERE url = ?").get(pr(20)) as { id: string }).id);
  const check = { pullRequestId, remoteRunId: "123", attempt: 1, headCommit: "abc1234", name: "build", conclusion: "failure", endedAt: at(1), url: "https://github.com/check/123" };
  const first = s.ingestFailedPullRequestCheck({ kind: "tmb", source: "syncer" }, check);
  const eventCount = () => peek((db) => (db.query("SELECT count(*) AS n FROM events WHERE record_kind = 'failed_pull_request_check'").get() as { n: number }).n);
  expect(s.ingestFailedPullRequestCheck(WORKER, check)).toBe(first);
  expect(eventCount()).toBe(1);
  const second = s.ingestFailedPullRequestCheck(WORKER, { ...check, attempt: 2 });
  const third = s.ingestFailedPullRequestCheck(WORKER, { ...check, headCommit: "def5678" });
  const fourth = s.ingestFailedPullRequestCheck(WORKER, { ...check, remoteRunId: "456" });
  expect(new Set([first, second, third, fourth]).size).toBe(4);
  expect(s.getFailedPullRequestCheck(first)).toMatchObject({ id: first, ...check });
  expect(s.getFailedPullRequestCheck("missing")).toBeNull();
  expect(s.listFailedPullRequestChecks("missing")).toEqual([]);
  expect(s.listFailedPullRequestChecks(pullRequestId).map((row) => row.id)).toEqual([first, second, third, fourth]);
  expect(() => s.ingestFailedPullRequestCheck(WORKER, { ...check, pullRequestId: "missing" })).toThrow();
  expect(() => s.ingestFailedPullRequestCheck(WORKER, { ...check, attempt: 0 })).toThrow();
  expect(() => s.ingestFailedPullRequestCheck(WORKER, { ...check, conclusion: "success" })).toThrow();
  expect(eventCount()).toBe(4);
  const otherFeature = s.createFeature(PLANNER, { name: "feat/other-checks", baseBranch: "dev", baseCommit: "abc1234" });
  s.updateFeature(PLANNER, otherFeature, { state: "pr_open", prUrl: pr(21) });
  const otherId = peek((db) => (db.query("SELECT id FROM pull_requests WHERE url = ?").get(pr(21)) as { id: string }).id);
  const otherCheck = s.ingestFailedPullRequestCheck(WORKER, { ...check, pullRequestId: otherId });
  expect(otherCheck).not.toBe(first);
  expect(s.listFailedPullRequestChecks(otherId).map((row) => row.id)).toEqual([otherCheck]);
  expect(s.listFailedPullRequestChecks(pullRequestId)).toHaveLength(4);
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
  expect(s.getFailedPullRequestCheck(first)).toMatchObject(check);
});
