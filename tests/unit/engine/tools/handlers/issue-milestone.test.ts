// issue_create and issue_update name a local issue's milestone by its title: the record sets milestone_id
// to the milestones row of the issue's repo with that title, made with no remote when there is none, and
// "" clears it (decision 01M902CCS99MF4A471FYVSQSQA, call 5).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, issueUpdate, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-milestone-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

type MilestoneRow = { id: string; title: string; repo_id: string; state: string; remote: string | null; remote_id: string | null };

/** Reads the record's tables through the store's own connection. */
function query<T>(sql: string, ...values: string[]): T[] {
  return (store as unknown as { db: Database }).db.query(sql).all(...values) as T[];
}

const milestoneIdOf = (issueId: string) => query<{ milestone_id: string | null }>("SELECT milestone_id FROM issues WHERE id = ?", issueId)[0]!.milestone_id;
const repoIdOf = (issueId: string) => query<{ repo_id: string | null }>("SELECT repo_id FROM issues WHERE id = ?", issueId)[0]!.repo_id;
const milestones = () => query<MilestoneRow>("SELECT id, title, repo_id, state, remote, remote_id FROM milestones ORDER BY id");

describe("issue_create names a local issue's milestone by title", () => {
  test("a title the repo has no milestone for makes one with no remote, and milestone_id points at it", () => {
    const repoId = store.registerRepo(HUMAN, null);
    const issue = issueCreate(store, HUMAN, { title: "Add search", milestone: "v1" });
    expect(issue.milestone).toBe("v1");
    expect(repoIdOf(issue.id)).toBe(repoId);
    const [row] = milestones();
    expect(milestones()).toHaveLength(1);
    expect(row).toEqual({ id: expect.any(String), title: "v1", repo_id: repoId, state: "open", remote: null, remote_id: null });
    expect(milestoneIdOf(issue.id)).toBe(row!.id);
  });

  test("a title the repo has a milestone for reuses that row, a local one or one mirrored from the remote", () => {
    const repoId = store.registerRepo(HUMAN, null);
    const first = issueCreate(store, HUMAN, { title: "One", milestone: "v1" });
    const second = issueCreate(store, HUMAN, { title: "Two", milestone: "v1" });
    expect(milestoneIdOf(second.id)).toBe(milestoneIdOf(first.id));
    const remote = store.mirror.repoId(SYNCER, ".");
    expect(remote).toBe(repoId);
    const mirrored = store.mirror.createMirrored(SYNCER, "milestone", { title: "v2", description: "", state: "open", repo_id: repoId, remote_id: "M2" });
    const third = issueCreate(store, HUMAN, { title: "Three", milestone: "v2" });
    expect(milestoneIdOf(third.id)).toBe(mirrored);
    expect(milestones().map((row) => row.title)).toEqual(["v1", "v2"]);
  });

  test("no milestone, or a blank one, sets none and makes no row", () => {
    store.registerRepo(HUMAN, null);
    expect(issueCreate(store, HUMAN, { title: "None" }).milestone).toBeNull();
    const blank = issueCreate(store, HUMAN, { title: "Blank", milestone: "  " });
    expect(blank.milestone).toBeNull();
    expect(milestoneIdOf(blank.id)).toBeNull();
    expect(milestones()).toEqual([]);
  });

  test("in a record with no repo yet, an issue and its milestone take the project folder's row, made for it", () => {
    expect(query<{ id: string }>("SELECT id FROM repos")).toEqual([]);
    const issue = issueCreate(store, HUMAN, { title: "No repo", milestone: "v1" });
    const folder = query<{ id: string }>("SELECT id FROM repos WHERE path = '.'")[0]!.id;
    expect(repoIdOf(issue.id)).toBe(folder);
    expect(milestones()).toMatchObject([{ title: "v1", repo_id: folder, remote: null }]);
    expect(issue.milestone).toBe("v1");
  });
});

describe("issue_update sets or clears a local issue's milestone by title", () => {
  test("a new title points milestone_id at that title's row, and \"\" clears milestone_id while the row stays", async () => {
    store.registerRepo(HUMAN, null);
    const issue = issueCreate(store, HUMAN, { title: "Goal", milestone: "v1" });
    const v1 = milestoneIdOf(issue.id);
    const moved = await issueUpdate(store, HUMAN, { id: issue.id, milestone: "v2" });
    expect(moved.changed).toEqual(["milestone"]);
    expect(moved.issue.milestone).toBe("v2");
    const v2 = milestones().find((row) => row.title === "v2")!.id;
    expect(milestoneIdOf(issue.id)).toBe(v2);
    const back = await issueUpdate(store, HUMAN, { id: issue.id, milestone: "v1" });
    expect(back.issue.milestone).toBe("v1");
    expect(milestoneIdOf(issue.id)).toBe(v1);
    const cleared = await issueUpdate(store, HUMAN, { id: issue.id, milestone: "" });
    expect(cleared.changed).toEqual(["milestone"]);
    expect(cleared.issue.milestone).toBeNull();
    expect(milestoneIdOf(issue.id)).toBeNull();
    expect(milestones().map((row) => row.title)).toEqual(["v1", "v2"]);
  });

  test("the same title changes nothing and writes no event", async () => {
    store.registerRepo(HUMAN, null);
    const issue = issueCreate(store, HUMAN, { title: "Goal", milestone: "v1" });
    const events = store.history(issue.id).length;
    const same = await issueUpdate(store, HUMAN, { id: issue.id, milestone: "v1" });
    expect(same.changed).toEqual([]);
    expect(store.history(issue.id)).toHaveLength(events);
  });
});

describe("the tools' input names the milestone by title", () => {
  test("issue_create and issue_update take a title string and say a missing one is made", () => {
    for (const name of ["issue_create", "issue_update"] as const) {
      const schema = OPERATIONS[name].inputSchema as unknown as { properties: Record<string, { type: string; description: string }> };
      expect(schema.properties.milestone!.type).toBe("string");
      expect(schema.properties.milestone!.description).toContain("title");
      expect(schema.properties.milestone!.description).toContain("made");
    }
  });
});
