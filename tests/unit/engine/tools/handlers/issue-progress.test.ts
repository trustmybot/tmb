// issue_get carries the issue's progress (docs/architecture/ISSUES.md, IP-4, IP-14): delivery apart
// from required outcomes, with one next action, and the read writes nothing to the record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, issueGet } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-get-progress-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const db = () => (store as unknown as { db: Database }).db;

describe("issue_get's progress", () => {
  test("an issue with no section reads acceptance as the Human's", () => {
    const id = issueCreate(store, HUMAN, { title: "No section", body: "Plain." }).id;
    expect(issueGet(store, HUMAN, { id }).progress).toEqual({
      delivery: { tasks: { done: 0, inProgress: 0, inReview: 0, approved: 0, failed: 0, abandoned: 0 }, merged: false },
      outcomes: null,
      outcomesRecorded: null,
      ambiguity: null,
      acceptance: "no required outcomes listed; acceptance is the Human's",
      nextAction: "plan and start a task for it",
    });
  });

  test("lists each outcome with its status and evidence", () => {
    const id = issueCreate(store, HUMAN, { title: "Outcomes", body: "## Required outcomes\n- [x] a: shown by test A\n- [ ] b" }).id;
    const { progress } = issueGet(store, HUMAN, { id });
    expect(progress.outcomes).toEqual([
      { status: "met", evidence: "a: shown by test A" },
      { status: "unmet", evidence: "b" },
    ]);
    expect(progress.outcomesRecorded).toBe("outcome states are the checkboxes recorded in the issue body, not verified product acceptance");
  });

  test("the call writes nothing to the record", () => {
    const id = issueCreate(store, HUMAN, { title: "Read", body: "## Required outcomes\n- [ ] x" }).id;
    store.appendTask(HUMAN, { issueId: id, title: "t", state: "in_progress", featureId: null });
    const counts = () => ["events", "issues", "tasks", "comments"].map((table) => (db().query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    const lastEvent = () => db().query("SELECT id FROM events ORDER BY id DESC LIMIT 1").get();
    const before = counts();
    const newest = lastEvent();
    expect(issueGet(store, HUMAN, { id }).progress.nextAction).toBe("finish 1 task in progress");
    expect(counts()).toEqual(before);
    expect(lastEvent()).toEqual(newest);
  });
});
