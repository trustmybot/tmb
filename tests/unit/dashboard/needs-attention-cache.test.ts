// The Overview's Needs attention read keeps each feature branch's tip, as read from git, for one
// cache period: every read within it shares that one read, and the next read after it reads git again.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries, TIP_CACHE_MS } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };
const sha = (n: number) => String(n).repeat(40);
const READS_PER_PERIOD = 5;

describe("the Needs attention read's feature tips", () => {
  let record: TestRecord;
  let store: Store;
  let db: Database;
  let reviewed: string;

  beforeAll(() => {
    record = openRecord();
    ({ store } = record);
    reviewed = store.createFeature(PLANNER, { name: "feat/reviewed", baseBranch: "main", baseCommit: sha(9) });
    store.createFeature(PLANNER, { name: "feat/gone", baseBranch: "main", baseCommit: sha(9) });
    store.appendReview(HUMAN, { featureId: reviewed, commitSha: sha(1), verdict: "fail" });
    db = new Database(record.path, { readonly: true });
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  test("git runs once per feature branch per cache period, however many reads, and again after it", () => {
    const tips: Record<string, string | null> = { "feat/reviewed": sha(1), "feat/gone": null };
    const reads: Record<string, number> = {};
    let clock = 0;
    const queries = new RecordQueries(
      db,
      () => (feature) => {
        reads[feature.name] = (reads[feature.name] ?? 0) + 1;
        return tips[feature.name] ?? null;
      },
      () => clock,
    );
    const causes = () => queries.needsAttention(record.dir).map((entry) => [entry.work_id, entry.cause, entry.revision]);
    const failedAtFirstTip = [[reviewed, "review_failed", sha(1)]];

    for (let i = 0; i < READS_PER_PERIOD; i++) expect(causes()).toEqual(failedAtFirstTip);
    expect(reads).toEqual({ "feat/reviewed": 1, "feat/gone": 1 });

    tips["feat/reviewed"] = sha(2);
    clock = TIP_CACHE_MS - 1;
    expect(causes()).toEqual(failedAtFirstTip);
    expect(reads).toEqual({ "feat/reviewed": 1, "feat/gone": 1 });

    clock = TIP_CACHE_MS;
    expect(causes()).toEqual([]);
    expect(reads).toEqual({ "feat/reviewed": 2, "feat/gone": 2 });
    for (let i = 0; i < READS_PER_PERIOD; i++) expect(causes()).toEqual([]);
    expect(reads).toEqual({ "feat/reviewed": 2, "feat/gone": 2 });
  });
});
