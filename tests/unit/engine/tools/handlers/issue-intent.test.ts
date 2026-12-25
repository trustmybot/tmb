// issue_get carries the goal above an issue as `intent` (docs/architecture/ISSUES.md, IP-1, IP-2): the
// milestone with its description, and the parents nearest first through live parent links, read-only.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discussionAppend, INTENT_PARENT_DEPTH, issueCreate, issueGet, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { writeSetting } from "../../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-intent-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const db = () => (store as unknown as { db: Database }).db;
const issue = (title: string, milestone?: string) => issueCreate(store, HUMAN, { title, ...(milestone === undefined ? {} : { milestone }) }).id;
const parentOf = (child: string, parent: string) => store.linkIssues(child, "parent", parent, HUMAN);
const decide = (issueId: string, body: string) => discussionAppend(store, HUMAN, { issue_id: issueId, kind: "decision", body });

describe("issue_get's intent", () => {
  test("an unrelated newer decision does not hide the parent's constraint or its earlier decision still in force", () => {
    const parent = issueCreate(store, HUMAN, { title: "Reports", body: "Constraint: reports never leave the tenant." }).id;
    const child = issue("Download a report");
    parentOf(child, parent);
    const noUploads = decide(parent, "No uploads");
    const csvExport = decide(parent, "CSV export");

    const [entry] = issueGet(store, HUMAN, { id: child }).intent.parents;
    expect(entry!.body).toBe("Constraint: reports never leave the tenant.");
    expect(entry!.decisions).toEqual([noUploads, csvExport]);
    expect(entry!.decisions.map((decision) => decision.body)).toEqual(["No uploads", "CSV export"]);
    expect(entry!.decisions[0]).toMatchObject({ id: noUploads.id, createdBy: HUMAN });
    expect(entry!.newestDecision).toEqual(csvExport);
  });

  test("each parent carries the author its attribution line named, as the issue itself does; one with no line has none", () => {
    const signed = issue("Signed parent");
    // As an issue recorded before local entries kept their author.
    const plain = store.createIssue(HUMAN, { title: "Plain parent" });
    const child = issue("Child");
    parentOf(child, signed);
    parentOf(signed, plain);
    db().query("UPDATE issues SET decided_by = 'planner', agent_family = 'Claude' WHERE id = ?").run(signed);

    const [first, second] = issueGet(store, HUMAN, { id: child }).intent.parents;
    expect(first!.author).toBe("planner (Claude)");
    expect(first!.author).toBe(issueGet(store, HUMAN, { id: signed }).issue.author!);
    expect(second).not.toHaveProperty("author");
  });

  test("a parent's notes are not among its decisions", () => {
    const parent = issue("Parent");
    const child = issue("Child");
    parentOf(child, parent);
    discussionAppend(store, HUMAN, { issue_id: parent, kind: "note", body: "just a note" });
    const go = decide(parent, "Go");
    expect(issueGet(store, HUMAN, { id: child }).intent.parents[0]!.decisions).toEqual([go]);
  });

  test("an issue with no milestone and no parent has an empty intent", () => {
    expect(issueGet(store, HUMAN, { id: issue("Alone") }).intent).toEqual({ milestone: null, parents: [] });
  });

  test("carries the milestone's title and description, and a blank description reads as null", () => {
    const withText = issue("Search", "v1");
    db().query("UPDATE milestones SET description = ? WHERE title = 'v1'").run("Ship search to every user");
    expect(issueGet(store, HUMAN, { id: withText }).intent.milestone).toEqual({ title: "v1", description: "Ship search to every user" });

    const blank = issue("Export", "v2");
    expect(issueGet(store, HUMAN, { id: blank }).intent.milestone).toEqual({ title: "v2", description: null });
  });

  test("lists two parent levels nearest first, each with its newest decision", () => {
    const goal = issue("Grow the audience");
    const epic = issue("Search");
    const leaf = issue("Index titles");
    parentOf(leaf, epic);
    parentOf(epic, goal);
    const oldGoal = decide(goal, "Old goal");
    const goalDecision = decide(goal, "Reach 1,000 users");
    const epicDecision = decide(epic, "Use FTS5");

    expect(issueGet(store, HUMAN, { id: leaf }).intent.parents).toEqual([
      { id: epic, ref: null, title: "Search", state: "open", body: "", author: "human", decisions: [epicDecision], newestDecision: epicDecision },
      { id: goal, ref: null, title: "Grow the audience", state: "open", body: "", author: "human", decisions: [oldGoal, goalDecision], newestDecision: goalDecision },
    ]);
  });

  test("a parent with no decision has a null newest decision", () => {
    const parent = issue("Parent");
    const child = issue("Child");
    parentOf(child, parent);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents).toEqual([{ id: parent, ref: null, title: "Parent", state: "open", body: "", author: "human", decisions: [], newestDecision: null }]);
  });

  test("a parent cycle stops at the first issue already seen", () => {
    const a = issue("A");
    const b = issue("B");
    const c = issue("C");
    parentOf(a, b);
    parentOf(b, c);
    parentOf(c, a);
    expect(issueGet(store, HUMAN, { id: a }).intent.parents.map((parent) => parent.id)).toEqual([b, c]);
  });

  test("follows at most the parent depth limit", () => {
    const chain = Array.from({ length: INTENT_PARENT_DEPTH + 3 }, (_, index) => issue(`Level ${index}`));
    for (let index = 0; index < chain.length - 1; index++) parentOf(chain[index]!, chain[index + 1]!);
    const parents = issueGet(store, HUMAN, { id: chain[0]! }).intent.parents;
    expect(INTENT_PARENT_DEPTH).toBe(10);
    expect(parents.map((parent) => parent.id)).toEqual(chain.slice(1, INTENT_PARENT_DEPTH + 1));
  });

  test("a removed parent link is not followed, and a child pointing at the issue is not a parent", () => {
    const parent = issue("Parent");
    const middle = issue("Middle");
    const child = issue("Child");
    parentOf(middle, parent);
    parentOf(child, middle);
    store.unlinkIssues(middle, "parent", parent, HUMAN);
    expect(issueGet(store, HUMAN, { id: middle }).intent.parents).toEqual([]);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents.map((found) => found.id)).toEqual([middle]);
  });

  test("resolves a parent by its id, never by its title", () => {
    const real = issue("Same title");
    issue("Same title");
    const child = issue("Child");
    parentOf(child, real);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents.map((found) => found.id)).toEqual([real]);
  });

  test("a mirrored parent carries its ref", () => {
    const remoteParent = store.mirror.createMirrored(SYNCER, "issue", {
      title: "Remote goal",
      body: "",
      state: "open",
      remote: "github.com/owner/repo",
      remote_id: "I_owner_repo_7",
      remote_url: "https://github.com/owner/repo/issues/7",
      remote_updated_at: "2026-12-01T00:00:00Z",
    });
    const child = issue("Local child");
    parentOf(child, remoteParent);
    expect(issueGet(store, HUMAN, { id: child }).intent.parents).toEqual([
      { id: remoteParent, ref: "owner/repo#7", title: "Remote goal", state: "open", body: "", decisions: [], newestDecision: null },
    ]);
    expect(issueGet(store, HUMAN, { id: remoteParent }).intent).toEqual({ milestone: null, parents: [] });
  });

  test("the call writes nothing to the record", () => {
    const parent = issue("Parent", "v1");
    const child = issue("Child", "v1");
    parentOf(child, parent);
    decide(parent, "Go");
    const counts = () =>
      ["events", "issues", "issue_links", "milestones", "comments"].map((table) => (db().query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const before = counts();
    const lastEvent = () => db().query("SELECT id FROM events ORDER BY id DESC LIMIT 1").get();
    const newest = lastEvent();
    issueGet(store, HUMAN, { id: child });
    expect(counts()).toEqual(before);
    expect(lastEvent()).toEqual(newest);
  });
});

describe("whose decision an entry recorded in tmb carries", () => {
  const HUMAN_LINE = "Powered by [Trust My Bot](https://trustmy.bot)";
  const PLANNER_LINE = "Posted by Codex via [Trust My Bot](https://trustmy.bot)";
  const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
  const context = () => ({ projectDir: project, hostFamily: "Claude" });
  const columns = (table: "issues" | "comments", id: string) => db().query(`SELECT body, decided_by, agent_family FROM ${table} WHERE id = ?`).get(id);
  const row = (body: string, decided_by: string | null, agent_family: string | null) => ({ body, decided_by, agent_family });
  const create = (actor: Actor, body: string) => issueCreate(store, actor, { title: "An issue", body }, context());
  const note = (actor: Actor, body: string, kind = "note") => discussionAppend(store, actor, { issue_id: create(PLANNER, "").id, kind, body }, context());

  test.each([
    [HUMAN_LINE, "human", null, "human"],
    [PLANNER_LINE, "planner", "Codex", "planner (Codex)"],
  ])("an issue, a note and a decision that end with %s store the text without it, and who it names", async (line, decidedBy, family, author) => {
    const made = create(PLANNER, `Goal\n\n${line}`);
    expect(columns("issues", made.id)).toEqual(row("Goal", decidedBy, family));
    for (const kind of ["note", "decision"]) {
      const said = discussionAppend(store, PLANNER, { issue_id: made.id, kind, body: `Said\n\n${line}` }, context());
      expect(columns("comments", said.id)).toEqual(row("Said", decidedBy, family));
      expect(said).not.toHaveProperty("unsigned");
    }
    const read = issueGet(store, HUMAN, { id: made.id });
    expect([read.issue.author, ...read.comments.map((comment) => comment.author), read.newestDecision!.author]).toEqual([author, author, author, author]);
    store.rebuildProjections();
    expect(columns("issues", made.id)).toEqual(row("Goal", decidedBy, family));
  });

  test("an agent's entry with no line is the planner's own with the host's family, never the Human's, and a decision's answer says so", () => {
    expect(columns("issues", create(PLANNER, "Goal").id)).toEqual(row("Goal", "planner", "Claude"));
    expect(note(PLANNER, "Seen")).not.toHaveProperty("unsigned");
    const decided = note(PLANNER, "Go", "decision");
    expect(columns("comments", decided.id)).toEqual(row("Go", "planner", "Claude"));
    expect(decided.unsigned).toContain("not the Human's");
    expect(decided.unsigned).toContain(`name this one, ${decided.id}, as the one it replaces`);
  });

  test("with no family known the planner's own names none", () => {
    const said = discussionAppend(store, PLANNER, { issue_id: issue("An issue"), kind: "note", body: "Seen" });
    expect(said.author).toBe("planner");
  });

  test("an agent's family is that of its session's last model, and of its run's before that", () => {
    const session = store.sessions.openSession({ host: "host-a", hostSessionId: "s1", role: "planner" });
    const tokens = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
    store.sessions.recordUsage("host-a", "s1", [
      { model: "claude-opus-5", ...tokens, firstUsedAt: "2026-12-01T00:00:00Z", lastUsedAt: "2026-12-02T00:00:00Z" },
      { model: "gpt-6", ...tokens, firstUsedAt: "2026-12-01T00:00:00Z", lastUsedAt: "2026-12-01T00:00:00Z" },
      { model: "gemini-3", ...tokens, firstUsedAt: "2026-12-03T00:00:00Z", lastUsedAt: "2026-12-03T00:00:00Z" },
    ]);
    expect(note({ ...PLANNER, session }, "Seen").author).toBe("planner (Gemini)");
    const worker: Actor = { kind: "agent", role: "worker", host: "host-a", session };
    store.appendRun(worker, { role: "worker", requestedModel: "gpt-6" });
    expect(note(worker, "Seen").author).toBe("planner (Codex)");
  });

  test("what the Human types is the Human's, and what tmb writes itself is nobody's", () => {
    expect(columns("issues", create(HUMAN, "Goal").id)).toEqual(row("Goal", "human", null));
    const decided = note(HUMAN, "Go", "decision");
    expect(columns("comments", decided.id)).toEqual(row("Go", "human", null));
    expect(decided).not.toHaveProperty("unsigned");
    const automatic = store.appendComment({ kind: "tmb", source: "lifecycle" }, { issueId: issue("An issue"), kind: "note", body: "Closed." });
    expect(columns("comments", automatic)).toEqual(row("Closed.", null, null));
  });

  test("a body signed as the Human's that an agent changes with no line is the planner's own, and the answer says so and what to do", async () => {
    const { id } = create(PLANNER, `Goal\n\n${HUMAN_LINE}`);
    const rewritten = await issueUpdate(store, PLANNER, { id, body: "A new goal" }, context());
    expect(columns("issues", id)).toEqual(row("A new goal", "planner", "Claude"));
    expect(rewritten.unsigned).toContain("no longer the Human's");
    expect(rewritten.unsigned).toContain("send the same body again ending with their line");
    const agreed = await issueUpdate(store, PLANNER, { id, body: `A new goal\n\n${HUMAN_LINE}` }, context());
    expect(columns("issues", id)).toEqual(row("A new goal", "human", null));
    expect(agreed).not.toHaveProperty("unsigned");
  });

  test("a change by an agent that leaves the Human's body as it is keeps it the Human's", async () => {
    const { id } = create(PLANNER, `Goal\n\n${HUMAN_LINE}`);
    for (const change of [{ title: "Renamed" }, { body: "Goal", type: "bug" }]) {
      expect(await issueUpdate(store, PLANNER, { id, ...change }, context())).not.toHaveProperty("unsigned");
      expect(columns("issues", id)).toEqual(row("Goal", "human", null));
    }
  });

  test("a body that was not the Human's is the planner's own once an agent changes it with no line, and the answer says nothing", async () => {
    const signed = create(PLANNER, `Goal\n\n${PLANNER_LINE}`).id;
    const old = store.createIssue(PLANNER, { title: "From before", body: "Goal" });
    for (const id of [signed, old]) {
      expect(await issueUpdate(store, PLANNER, { id, body: "A new goal" }, context())).not.toHaveProperty("unsigned");
      expect(columns("issues", id)).toEqual(row("A new goal", "planner", "Claude"));
    }
  });

  test("a body the Human changes with no line keeps the stored values, and one with a line takes the line's", async () => {
    const { id } = create(PLANNER, `Goal\n\n${PLANNER_LINE}`);
    await issueUpdate(store, HUMAN, { id, body: "A new goal" }, context());
    expect(columns("issues", id)).toEqual(row("A new goal", "planner", "Codex"));
    await issueUpdate(store, HUMAN, { id, body: `Another goal\n\n${HUMAN_LINE}` }, context());
    expect(columns("issues", id)).toEqual(row("Another goal", "human", null));
  });

  test("a body sent again with another line changes only whose decision it is, and with the same line nothing", async () => {
    const { id } = create(PLANNER, "Goal");
    expect((await issueUpdate(store, PLANNER, { id, body: `Goal\n\n${HUMAN_LINE}` }, context())).changed).toEqual(["body"]);
    expect(columns("issues", id)).toEqual(row("Goal", "human", null));
    expect((await issueUpdate(store, PLANNER, { id, body: `Goal\n\n${HUMAN_LINE}` }, context())).changed).toEqual([]);
  });

  test("a note, a new issue's body and a changed one that are only their line are refused, and nothing is written", async () => {
    const { id } = create(PLANNER, "Goal");
    const events = store.history(id).length;
    expect(() => note(PLANNER, HUMAN_LINE)).toThrow("the note holds only its attribution line");
    expect(() => create(PLANNER, HUMAN_LINE)).toThrow("the issue's body holds only its attribution line");
    await expect(issueUpdate(store, PLANNER, { id, title: "Renamed", body: HUMAN_LINE }, context())).rejects.toThrow("the issue's body holds only its attribution line");
    expect(store.history(id)).toHaveLength(events);
  });

  test("with attribution false a local entry still stores it", () => {
    writeSetting(store, HUMAN, "attribution", false);
    expect(columns("issues", create(PLANNER, `Goal\n\n${HUMAN_LINE}`).id)).toEqual(row("Goal", "human", null));
    expect(note(PLANNER, "Seen").author).toBe("planner (Claude)");
  });

  test.each([
    ["gpt-oss:20b", "gpt-oss"],
    ["qwen3.8:27b", "qwen3-8"],
    ["hf.co/x/Llama-3:Q4", "Llama-3"],
    ["7b", "Local"],
    ["claude-opus-4-6", "claude-opus-4-6"],
  ])("an unsigned note in a local planner session on %s is stored with %s, never the host's family", (localModel, family) => {
    const id = issue("An issue");
    const said = discussionAppend(
      store,
      PLANNER,
      { issue_id: id, kind: "note", body: "Seen" },
      { projectDir: project, hostFamily: "Claude", localSession: { server: "http://127.0.0.1:11434", model: localModel } },
    );
    expect(columns("comments", said.id)).toEqual(row("Seen", "planner", family));
    expect(said.author).toBe(`planner (${family})`);
  });

  test("an unsigned note by a local worker or reviewer names the local model, from its localRoleStart or recorded provider local", () => {
    const id = issue("An issue");
    // Via localRoleStart with no session id (e.g. TMB_START_* in tool server env).
    const worker: Actor = { kind: "agent", role: "worker", host: "host-a" };
    const fromEnv = discussionAppend(
      store,
      worker,
      { issue_id: id, kind: "note", body: "From worker" },
      { projectDir: project, hostFamily: "Claude", localRoleStart: { id: "start-1", model: "qwen3.8:27b" } },
    );
    expect(fromEnv.author).toBe("planner (qwen3-8)");

    // Via localRoleStart matching the session's own claimed run, and NOT when another session claimed that start.
    const reviewerSession = store.sessions.openSession({ host: "host-a", hostSessionId: "rev-1", role: "reviewer" });
    const otherSession = store.sessions.openSession({ host: "host-a", hostSessionId: "other-1", role: "planner" });
    const reviewer: Actor = { kind: "agent", role: "reviewer", host: "host-a", session: reviewerSession };
    const runId = store.appendRun(reviewer, { role: "reviewer", requestedModel: "hf.co/x/Llama-3:Q4" });
    store.bindRunAgent(reviewer, runId, "rev-1", "start-2");
    const fromOwnStart = discussionAppend(
      store,
      reviewer,
      { issue_id: id, kind: "note", body: "From reviewer" },
      { projectDir: project, hostFamily: "Codex", localRoleStart: { id: "start-2", model: "hf.co/x/Llama-3:Q4" } },
    );
    expect(fromOwnStart.author).toBe("planner (Llama-3)");

    // Another session that inherited start-2's TMB_START_* variables does NOT get start-2's local model.
    const inherited = discussionAppend(
      store,
      { ...PLANNER, session: otherSession },
      { issue_id: id, kind: "note", body: "From other" },
      { projectDir: project, hostFamily: "Codex", localRoleStart: { id: "start-2", model: "hf.co/x/Llama-3:Q4" } },
    );
    expect(inherited.author).toBe("planner (Codex)");

    // Via recorded provider "local" on the session (even with no localSession or localRoleStart in context).
    store.setSessionProvider("host-a", "rev-1", "local");
    const fromProvider = discussionAppend(
      store,
      reviewer,
      { issue_id: id, kind: "note", body: "From provider" },
      { projectDir: project, hostFamily: "Codex" },
    );
    expect(fromProvider.author).toBe("planner (Llama-3)");
  });
});
