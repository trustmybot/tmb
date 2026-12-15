// The integration order of the open feature branches (IP-14, IP-15): per repo and base branch, a
// topological order of their dependencies with readiness and reasons, derived on each read and never stored.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Feature, type IssueLinkStage, type Store, integrationOrder } from "../../../../src/engine/record/index.ts";
import { HUMAN, peek, snapshot, openTestStore, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const ZERO = "0".repeat(40);
const TIP = "a".repeat(40);
const OLD = "b".repeat(40);

type Branch = { at?: string; repo?: string | null; base?: string };

/** An open feature branch with one task serving a fresh issue, made at `at`; gives the issue's id. */
function branch(s: Store, name: string, { at = "2026-01-01T00:00:00.000Z", repo = null, base = "main" }: Branch = {}): string {
  return s.backdated(at, () => {
    const issueId = s.createIssue(HUMAN, { title: name });
    const featureId = s.createFeature(HUMAN, { name, baseBranch: base, baseCommit: ZERO, repo });
    s.appendTask(HUMAN, { issueId, title: name, state: "in_progress", featureId });
    return issueId;
  });
}

const featureOf = (s: Store, name: string): Feature => s.findFeature(name)!;
const pass = (s: Store, name: string, commitSha = TIP, verdict = "pass") => s.appendReview(HUMAN, { featureId: featureOf(s, name).id, commitSha, verdict });
const blocks = (s: Store, upstream: string, downstream: string, stage?: IssueLinkStage) => s.linkIssues(downstream, "blocked_by", upstream, HUMAN, stage);
const atTip = () => TIP;
const order = (s: Store) => integrationOrder(s, atTip);
const names = (s: Store) => order(s).map((group) => group.entries.map((entry) => entry.feature));

describe("integrationOrder", () => {
  test("no open feature branch gives no group", () => {
    const s = (store = openTestStore());
    expect(order(s)).toEqual([]);
    branch(s, "feat/done");
    s.updateFeature(HUMAN, featureOf(s, "feat/done").id, { state: "merged" });
    expect(order(s)).toEqual([]);
  });

  test("a chain orders the upstream branch first, whatever their age", () => {
    const s = (store = openTestStore());
    const down = branch(s, "feat/down", { at: "2026-01-01T00:00:00.000Z" });
    const up = branch(s, "feat/up", { at: "2026-01-02T00:00:00.000Z" });
    blocks(s, up, down, "integration");
    expect(names(s)).toEqual([["feat/up", "feat/down"]]);
    expect(order(s)[0]!.entries.map((entry) => entry.position)).toEqual([1, 2]);
  });

  test("independent branches tie-break by creation time, then by name", () => {
    const s = (store = openTestStore());
    branch(s, "feat/c", { at: "2026-01-01T00:00:00.000Z" });
    branch(s, "feat/b", { at: "2026-01-03T00:00:00.000Z" });
    branch(s, "feat/a", { at: "2026-01-03T00:00:00.000Z" });
    expect(names(s)).toEqual([["feat/c", "feat/a", "feat/b"]]);
    expect(names(s)).toEqual(names(s));
  });

  test("a tip with a pass or a Human waiver is ready; no review, a failed one or one on an older commit is not", () => {
    const s = (store = openTestStore());
    for (const name of ["feat/1-pass", "feat/2-waived", "feat/3-none", "feat/4-failed", "feat/5-stale"]) branch(s, name);
    pass(s, "feat/1-pass");
    s.recordWaiver(HUMAN, { featureId: featureOf(s, "feat/2-waived").id, commitSha: TIP, reason: "trusted" });
    pass(s, "feat/4-failed", TIP, "fail");
    pass(s, "feat/5-stale", OLD);
    const [group] = order(s);
    expect(group!.entries.map(({ feature, ready, reasons }) => ({ feature, ready, reasons }))).toEqual([
      { feature: "feat/1-pass", ready: true, reasons: [] },
      { feature: "feat/2-waived", ready: true, reasons: [] },
      { feature: "feat/3-none", ready: false, reasons: ["not reviewed at its tip"] },
      { feature: "feat/4-failed", ready: false, reasons: ["review failed"] },
      { feature: "feat/5-stale", ready: false, reasons: ["stale: review on an older commit"] },
    ]);
    expect(group!.nextSafe).toBe("feat/1-pass");
  });

  test("without a readable tip no branch is ready", () => {
    const s = (store = openTestStore());
    branch(s, "feat/a");
    pass(s, "feat/a");
    expect(integrationOrder(s)[0]!.entries[0]).toEqual({ feature: "feat/a", position: 1, ready: false, reasons: ["its tip cannot be read"] });
    expect(integrationOrder(s, () => null)[0]!.nextSafe).toBeNull();
  });

  test("a reviewed branch waiting on one not yet merged is not ready, and is once that one merges", () => {
    const s = (store = openTestStore());
    const up = branch(s, "feat/up");
    const down = branch(s, "feat/down");
    blocks(s, up, down, "integration");
    pass(s, "feat/down");
    const entry = () => order(s)[0]!.entries.find((e) => e.feature === "feat/down")!;
    expect(entry().ready).toBe(false);
    expect(entry().reasons).toEqual([`waits on feat/up for integration (issue ${down} blocked by ${up})`]);
    expect(order(s)[0]!.nextSafe).toBeNull();
    s.updateFeature(HUMAN, featureOf(s, "feat/up").id, { state: "merged" });
    expect(order(s)[0]!.entries).toEqual([{ feature: "feat/down", position: 1, ready: true, reasons: [] }]);
  });

  test("a dependency of uncertain stage orders the branch after it and never lets it be ready", () => {
    const s = (store = openTestStore());
    const down = branch(s, "feat/down", { at: "2026-01-01T00:00:00.000Z" });
    const up = branch(s, "feat/up", { at: "2026-01-02T00:00:00.000Z" });
    blocks(s, up, down);
    pass(s, "feat/down");
    pass(s, "feat/up");
    const [group] = order(s);
    expect(group!.entries.map((entry) => entry.feature)).toEqual(["feat/up", "feat/down"]);
    expect(group!.entries[1]).toEqual({ feature: "feat/down", position: 2, ready: false, reasons: [`waits on feat/up, uncertain stage (issue ${down} blocked by ${up})`] });
    expect(group!.nextSafe).toBe("feat/up");
  });

  test("a two-branch cycle is listed together and not ready; an independent branch keeps its place and is next safe", () => {
    const s = (store = openTestStore());
    const x = branch(s, "feat/x", { at: "2026-01-01T00:00:00.000Z" });
    const y = branch(s, "feat/y", { at: "2026-01-02T00:00:00.000Z" });
    branch(s, "feat/z", { at: "2026-01-03T00:00:00.000Z" });
    const xToo = s.createIssue(HUMAN, { title: "feat/x, second issue" });
    s.appendTask(HUMAN, { issueId: xToo, title: "second", state: "in_progress", featureId: featureOf(s, "feat/x").id });
    blocks(s, x, y, "integration");
    blocks(s, y, xToo, "validation");
    for (const name of ["feat/x", "feat/y", "feat/z"]) pass(s, name);
    const [group] = order(s);
    expect(group!.entries.map(({ feature, position, ready }) => ({ feature, position, ready }))).toEqual([
      { feature: "feat/x", position: 1, ready: false },
      { feature: "feat/y", position: 2, ready: false },
      { feature: "feat/z", position: 3, ready: true },
    ]);
    expect(group!.entries[0]!.reasons[0]).toBe("cycle with feat/y");
    expect(group!.entries[1]!.reasons[0]).toBe("cycle with feat/x");
    expect(group!.nextSafe).toBe("feat/z");
  });

  test("each repo and base branch is a group of its own", () => {
    const s = (store = openTestStore());
    branch(s, "feat/main-1");
    branch(s, "feat/release-1", { base: "release" });
    branch(s, "feat/lib-1", { repo: "lib" });
    branch(s, "feat/main-2");
    expect(order(s).map(({ repo, baseBranch, entries }) => ({ repo, baseBranch, features: entries.map((entry) => entry.feature) }))).toEqual([
      { repo: null, baseBranch: "main", features: ["feat/main-1", "feat/main-2"] },
      { repo: null, baseBranch: "release", features: ["feat/release-1"] },
      { repo: "lib", baseBranch: "main", features: ["feat/lib-1"] },
    ]);
  });

  test("the call writes nothing to the record", () => {
    const s = (store = openTestStore());
    const up = branch(s, "feat/up");
    const down = branch(s, "feat/down");
    blocks(s, up, down, "integration");
    pass(s, "feat/up");
    const written = () => peek((db) => ({ ...snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all() }));
    const before = written();
    expect(order(s)[0]!.nextSafe).toBe("feat/up");
    expect(written()).toEqual(before);
  });
});
