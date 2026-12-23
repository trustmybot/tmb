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
});

describe("issue_update sets or clears a local issue's milestone by title", () => {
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
