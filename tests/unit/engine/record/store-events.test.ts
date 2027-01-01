// The event log: appended only, and the tables rebuilt from it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, type Store } from "../../../../src/engine/record/index.ts";
import { newId } from "../../../../src/engine/platform/index.ts";
import { PROJECTION_TABLES } from "../../../../src/engine/record/schema.ts";
import { HUMAN, PLANNER, WORKER, dbPath, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";
import { writeGateDecision, writeImport } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

function open(): Store {
  store = openTestStore();
  return store;
}

describe("events", () => {
  test("the events table refuses UPDATE and DELETE", () => {
    const s = open();
    s.createIssue(HUMAN, { title: "immutable" });
    const db = new Database(dbPath);
    try {
      expect(() => db.run("UPDATE events SET type = 'tampered'")).toThrow(/append-only/);
      expect(() => db.run("DELETE FROM events")).toThrow(/append-only/);
      // The issue's event, and the project folder's repo it made (trustmybot/tmb#466).
      expect(db.query("SELECT type FROM events").all()).toEqual([{ type: "created" }, { type: "created" }]);
    } finally {
      db.close();
    }
  });

  test("history returns a record's events oldest first", () => {
    const s = open();
    const id = s.createIssue(HUMAN, { title: "first", body: "b" });
    s.updateIssue(PLANNER, id, { title: "second" });
    s.updateIssue(PLANNER, id, { milestone: "Level 1" });
    const events = s.history(id);
    expect(events.map((event) => event.type)).toEqual(["created", "updated", "updated"]);
    expect(events.map((event) => event.data)).toEqual([{ title: "first", body: "b", status: "backlog", status_category: "backlog", repo_id: expect.any(String) }, { title: "second" }, { milestone_id: expect.any(String) }]);
    expect(events.every((event) => event.recordKind === "issue" && event.recordId === id)).toBe(true);
  });

  test("rebuildProjections reproduces every projection and the search index exactly", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "Store", body: "event sourced records", milestone: "Level 0" });
    const other = s.createIssue(PLANNER, { title: "Other" });
    s.updateIssue(PLANNER, issueId, { body: "events and projections" });
    s.updateIssue(HUMAN, other, { state: "closed", milestone: null });
    const decision = s.appendComment(HUMAN, { issueId, kind: "decision", body: "keep history as events" });
    const note = s.appendComment(PLANNER, { issueId, kind: "note", body: "a note" });
    s.decisionLinks.add(HUMAN, decision, { kind: "applies_to", targetId: issueId, reason: "the store it is about" });
    s.decisionLinks.add(PLANNER, note, { kind: "waits_on", targetId: other, reason: "the other comes first" });
    s.decisionLinks.remove(HUMAN, note, "waits_on", other);
    const featureId = s.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "abc1234" });
    const taskId = s.appendTask(PLANNER, { issueId, title: "Build the store", spec: "## Goal", branch: "tmb/x", featureId, kind: "code" });
    s.updateTask(WORKER, taskId, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: "def5678", reviewMode: "agile", pushResult: "skipped", pushDetail: "no origin" });
    const session = s.openSession({ host: "host-b", hostSessionId: "host-session-1", role: "planner" });
    s.appendRun({ kind: "agent", role: "worker", host: "host-b", session }, { taskId, role: "worker", outcome: "completed", cost: [{ model: "a", inputTokens: 1200, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
    s.endSession("host-b", "host-session-1");
    s.appendCheckRun(WORKER, { taskId, commitSha: "abc1234", result: "pass", endedAt: "2026-11-18T00:00:00.000Z" });
    s.appendReview({ kind: "agent", role: "reviewer", host: "host-c" }, {
      featureId,
      commitSha: "abc1234",
      verdict: "pass",
      findings: [{ id: "F1", severity: "nit" }],
    });
    writeGateDecision(s, PLANNER, { event: "push", decision: "deny", reason: "no review" });
    const waiverId = s.recordWaiver(HUMAN, { taskId, commitSha: "def5678", reason: "skip a check once" });
    s.recordWaiver(PLANNER, { taskId, commitSha: "fed8765", reason: "skip a check once", carriedFrom: waiverId, detail: { from: "def5678", to: "fed8765" } });
    const reviewed = s.appendReview(PLANNER, { taskId, verdict: "pass", commitSha: "def5678" });
    s.appendReview(PLANNER, { taskId, verdict: "pass", commitSha: "fed8765", carriedFrom: reviewed, detail: { from: "def5678" } });
    const mark = s.recordReviewMark(PLANNER, { taskId, commitSha: "def5678", kind: "waiver", state: "success", description: "Passed: review waived" });
    s.markSent(PLANNER, mark, "2026-11-18T00:00:01.000Z");
    s.recordSettingChange(HUMAN, { key: "review_mode", oldValue: null, newValue: '"agile"', how: "onboard" });
    s.recordSettingChange(PLANNER, { key: "review_mode", repo: "web", oldValue: null, newValue: '"truest"', how: "planner" });
    const freeze = s.recordFreeze(HUMAN, { reason: "stop the agents" });
    s.liftFreeze(HUMAN, freeze, "2026-11-18T00:00:02.000Z");
    s.recordFeedbackReport(PLANNER, { route: "issue", url: "https://github.com/trustmybot/tmb/issues/1", detail: { title: "t" } });
    writeImport(s, HUMAN, { source: "plugin", repo: "web", detail: { repo: "web", ids: {} } });
    s.recordRoleChange(HUMAN, { role: "worker", permission: "task.abandon", change: "grant" });
    const designer = s.createRole(PLANNER, { name: "designer", purpose: "Draws the screens", prompt: "You draw screens." });
    s.createRole(PLANNER, { name: "tester", purpose: "Tests", prompt: "You test." });
    s.deleteRole(PLANNER, designer);
    const synced: Actor = { kind: "tmb", source: "syncer", remote: "octocat" };
    const repoId = s.mirror.repoId(synced, ".");
    const remote = { remote: "github.com/o/r", remote_updated_at: "2026-11-18T00:00:00Z", remote_gone_at: null };
    const milestoneId = s.mirror.createMirrored(synced, "milestone", { title: "Level 1", description: "", state: "open", repo_id: repoId, remote_id: "M1", ...remote });
    const mirrored = s.mirror.createMirrored(synced, "issue", { title: "From the remote", body: "b", state: "open", milestone_id: milestoneId, labels: ["bug"], assignees: [], remote_url: "https://github.com/o/r/issues/1", remote_id: "I1", ...remote });
    // A mention mark is set by an event, on a new row or a held one, so the rebuild below gives it back.
    s.mirror.updateMirrored(synced, "issue", mirrored, { mentioned: true });
    const comment = s.mirror.createMirrored(synced, "comment", { issue_id: mirrored, kind: "comment", body: "first words @ann", remote_author: "octocat", remote_id: "C1", mentioned: true, ...remote });
    s.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "comment", comment, { body: "edited words", updated_at: "2026-11-18T00:00:03.000Z" });
    const pullRequestId = s.mirror.createMirrored(synced, "pull_request", { url: "https://github.com/o/r/pull/2", repo_id: repoId, author: "octocat", state: "open", draft: false, remote_id: "P2", mentioned: true, ...remote });
    s.recordFailedChecks(synced, pullRequestId, [{ remoteId: "CR1", name: "test", headCommit: "abc1234", conclusion: "failure", endedAt: "2026-11-18T00:00:00Z", url: null }]);
    s.failedChecks.recordBaseFailures(synced, { remote: remote.remote, branch: "dev" }, [{ remoteId: "CR2", name: "test", headCommit: "def5678", conclusion: "failure", endedAt: null, url: null, pullRequestIds: [pullRequestId] }]);
    s.pullRequestReviews.recordReviews(synced, pullRequestId, [{ remoteId: "R1", state: "approved", body: "", author: "ann", authorAssociation: "MEMBER", commit: "abc1234", submittedAt: null, url: null }], true, () => synced);
    s.labels.recordLabels(synced, repoId, s.mirror.remoteOf(synced, remote.remote), [{ remoteId: "LA_1", name: "bug", color: "d73a4a", description: null }]);
    s.releases.recordLists(synced, { repoId, remoteId: s.mirror.remoteOf(synced, remote.remote) }, { releases: null, tags: { items: [{ name: "v1.0", commit: "abc1234" }], whole: true } }, () => synced);
    s.accounts.recordSeen(synced, repoId, [{ login: "Ann", role: "MEMBER", at: "2026-11-18T00:00:00Z", readAt: "2026-11-18T00:00:00Z", news: true }], new Set(["ann"]));
    s.pullRequestCommits.recordCommits(synced, pullRequestId, ["abc1234", "def5678"], false);
    s.pullRequestTasks.recordTasks(synced, pullRequestId, [{ task: taskId, linkSource: "commit" }]);
    s.passedChecks.recordPassedChecks(synced, pullRequestId, [{ remoteId: "CR2", name: "test", workflow: "CI", headCommit: "abc1234", conclusion: "success", suiteAttempt: 2, startedAt: null, endedAt: "2026-11-18T01:00:00Z", url: null }]);
    const waiting = s.pendingChanges.keep(HUMAN, { issueId: mirrored, field: "title", value: "Mine", base: "From the remote", baseUpdatedAt: remote.remote_updated_at, askedAt: "2026-11-18T00:00:04.000Z", state: "waiting", why: "no network", theirs: null });
    s.pendingPosts.ask(PLANNER, { issueId: issueId });
    s.remoteEdits.arrive(synced, { issueId: mirrored }, { field: "body", inForce: "Mine", theirs: "Theirs", attribution: { decided_by: null, agent_family: null }, address: "https://github.com/acme/app/issues/7", remoteUpdatedAt: null });
    s.pendingChanges.update(synced, waiting.id, { state: "superseded", why: null, theirs: { value: "Theirs", changedAt: "2026-11-18T00:00:05Z", changedBy: "ann", token: null } });
    const question = s.questions.ask(WORKER, { runId: s.appendRun(WORKER, { taskId, role: "worker" }), question: "A or B?", options: ["A", "B"] });
    s.localRuns.record(WORKER, question.runId, { server: "Ollama" });
    s.questions.answer(PLANNER, question.id, "A", "planner");
    s.messages.create(PLANNER, { kind: "notice", fromSession: session, body: "Hold merges" });
    s.linkIssues(issueId, "blocked_by", other, PLANNER);
    s.linkIssues(issueId, "parent", mirrored, PLANNER);
    s.unlinkIssues(issueId, "parent", mirrored, HUMAN);
    const docId = s.addDoc(PLANNER, { repoId, location: "docs/design.md", title: "Design", purpose: "How the store works" });
    s.updateDoc(HUMAN, docId, { body: "kept in the record" });
    s.appendTask(PLANNER, { issueId, title: "Build the design", docId });
    const agent = s.recordExtensionInstall({ kind: "agent", name: "designer-bot", source: null, attachments: [{ role: "worker" }] }, HUMAN);
    s.appendRun(WORKER, { taskId, role: "worker", runner: "designer-bot" });
    s.markExtensionBroken(agent.id, "its agent file is missing", PLANNER);
    s.recordExtensionInstall({ kind: "agent", name: "designer-bot", source: null, attachments: [] }, HUMAN);
    s.markExtensionRemoved(agent.id, HUMAN);

    const before = peek(snapshot);
    for (const table of PROJECTION_TABLES) expect(before[table]!.length).toBeGreaterThan(0);
    expect(peek((db) => db.query("SELECT kind, removed_at IS NOT NULL AS removed FROM decision_links ORDER BY kind").all())).toEqual([{ kind: "applies_to", removed: 0 }, { kind: "waits_on", removed: 1 }]);

    // Damage the projections behind the store's back: the rebuild must restore them from the events alone.
    const db = new Database(dbPath);
    db.run("UPDATE issues SET title = 'tampered'");
    db.run("DELETE FROM review_marks");
    db.run("DELETE FROM decision_links");
    db.run("UPDATE setting_changes SET new_value = NULL");
    db.run("DELETE FROM search");
    db.close();

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  /** Writes an entry that gives the issue a milestone this record does not hold, as the log of a record split off from another one has. */
  function nameMissingMilestone(issueId: string): void {
    const db = new Database(dbPath);
    const { newest } = db.query("SELECT max(id) AS newest FROM events").get() as { newest: string };
    db.query(
      `INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, actor_remote, actor_session, at)
       SELECT ?, record_kind, record_id, 'updated', ?, actor_kind, actor_role, actor_host, actor_source, actor_remote, actor_session, at FROM events WHERE record_id = ? AND type = 'created'`,
    ).run(newId(newest), JSON.stringify({ milestone_id: newId() }), issueId);
    db.close();
  }

  test("a record whose log names a milestone it does not hold, and later gives the issue another, rebuilds to the same tables", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "Moved here" });
    nameMissingMilestone(issueId);
    s.updateIssue(PLANNER, issueId, { milestone: "Level 1" });
    const before = peek(snapshot);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a rebuild that leaves a broken link fails and keeps every table as it was", () => {
    const s = open();
    const issueId = s.createIssue(HUMAN, { title: "Moved here", milestone: "Level 1" });
    nameMissingMilestone(issueId);
    const before = peek(snapshot);

    expect(() => s.rebuildProjections()).toThrow("FOREIGN KEY constraint failed");
    expect(peek(snapshot)).toEqual(before);
    // The record still takes writes, each with its links checked.
    s.updateIssue(PLANNER, issueId, { title: "Still writable" });
    expect(s.getIssue(issueId)!.title).toBe("Still writable");
  });

  test("a rebuild from the events gives a mirrored row the remote time kept when only that time moved", () => {
    const s = open();
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const id = s.mirror.createMirrored(syncer, "issue", { title: "From the remote", body: "", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: "2026-11-18T00:00:00Z" });
    s.mirror.keepRemoteTime(syncer, "issue", id, "2026-11-28T00:00:00Z");

    const db = new Database(dbPath);
    db.run("UPDATE issues SET remote_updated_at = NULL");
    db.close();

    s.rebuildProjections();
    expect(s.mirror.rowOf("issue", id)!.remote_updated_at).toBe("2026-11-28T00:00:00Z");
  });

  test("keeping the remote time leaves the row's updated_at as it was, live and after a rebuild", async () => {
    const s = open();
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const id = s.mirror.createMirrored(syncer, "issue", { title: "From the remote", body: "", remote: "github.com/o/r", remote_id: "I1", remote_updated_at: "2026-11-18T00:00:00Z" });
    const updatedAt = s.getIssue(id)!.updatedAt;
    await Bun.sleep(5); // a later event time, so a moved updated_at would show
    s.mirror.keepRemoteTime(syncer, "issue", id, "2026-11-28T00:00:00Z");
    expect(s.getIssue(id)!.updatedAt).toBe(updatedAt);
    expect(s.mirror.rowOf("issue", id)!.remote_updated_at).toBe("2026-11-28T00:00:00Z");

    const db = new Database(dbPath);
    db.run("UPDATE issues SET updated_at = 'tampered', remote_updated_at = NULL");
    db.close();
    s.rebuildProjections();
    expect(s.getIssue(id)!.updatedAt).toBe(updatedAt);
    expect(s.mirror.rowOf("issue", id)!.remote_updated_at).toBe("2026-11-28T00:00:00Z");
  });

  test("an update that changes another column with the remote time still moves updated_at", async () => {
    const s = open();
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const id = s.mirror.createMirrored(syncer, "issue", { title: "From the remote", body: "", remote: "github.com/o/r", remote_id: "I1", remote_updated_at: "2026-11-18T00:00:00Z" });
    const updatedAt = s.getIssue(id)!.updatedAt;
    await Bun.sleep(5);
    s.mirror.updateMirrored(syncer, "issue", id, { title: "Renamed on the remote", remote_updated_at: "2026-11-28T00:00:00Z" });
    const moved = s.getIssue(id)!.updatedAt;
    expect(moved > updatedAt).toBe(true);
    await Bun.sleep(5);
    s.updateIssue(PLANNER, id, { body: "a local edit" });
    expect(s.getIssue(id)!.updatedAt > moved).toBe(true);
  });

  test("keeping the remote time leaves a local row alone, and writes nothing when the time is the same", () => {
    const s = open();
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const local = s.createIssue(PLANNER, { title: "Local" });
    s.mirror.keepRemoteTime(syncer, "issue", local, "2026-11-28T00:00:00Z");
    expect(s.history(local)).toHaveLength(1);
    expect(s.mirror.rowOf("issue", local)!.remote_updated_at).toBeNull();
    const mirrored = s.mirror.createMirrored(syncer, "issue", { title: "From the remote", body: "", remote: "github.com/o/r", remote_id: "I1", remote_updated_at: "2026-11-18T00:00:00Z" });
    s.mirror.keepRemoteTime(syncer, "issue", mirrored, "2026-11-18T00:00:00Z");
    expect(s.history(mirrored)).toHaveLength(1);
  });
});
