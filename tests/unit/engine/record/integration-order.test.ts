// The integration order of the open feature branches (IP-14, IP-15): per repo and base branch, a
// topological order of their dependencies with readiness and reasons, derived on each read and never stored.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Feature, type IssueLinkStage, type Store, integrationOrder } from "../../../../src/engine/record/index.ts";
import { HUMAN, peek, snapshot, openTestStore, useStoreFixture, EVENTS_SQL } from "../../../lib/store-fixtures.ts";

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
    const issueId = s.createIssue(HUMAN, { title: name, repoId: s.registerRepo(HUMAN, repo) });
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
const mergeAndClose = (s: Store, name: string, issueId: string) => {
  s.updateFeature(HUMAN, featureOf(s, name).id, { state: "merged" });
  for (const task of s.listFeatureTasks(featureOf(s, name).id)) s.updateTask(HUMAN, task.id, { state: "done", move: { cause: "merged", causeRef: null } });
  s.updateIssue(HUMAN, issueId, { state: "closed" });
};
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
    expect(group!.nextCandidate).toBe("feat/1-pass");
  });

  test("without a readable tip no branch is ready", () => {
    const s = (store = openTestStore());
    branch(s, "feat/a");
    pass(s, "feat/a");
    expect(integrationOrder(s)[0]!.entries[0]).toEqual({ feature: "feat/a", position: 1, ready: false, reasons: ["its tip cannot be read"] });
    expect(integrationOrder(s, () => null)[0]!.nextCandidate).toBeNull();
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
    expect(order(s)[0]!.nextCandidate).toBeNull();
    mergeAndClose(s, "feat/up", up);
    expect(order(s)[0]!.entries).toEqual([{ feature: "feat/down", position: 1, ready: true, reasons: [] }]);
  });

  test("an open prerequisite no open branch here serves leaves the branch not ready with a reason naming the link, and no candidate points at it", () => {
    const s = (store = openTestStore());
    const down = branch(s, "feat/down");
    const up = s.createIssue(HUMAN, { title: "upstream, no branch" });
    blocks(s, up, down, "validation");
    pass(s, "feat/down");
    const [group] = order(s);
    expect(group!.entries).toEqual([
      { feature: "feat/down", position: 1, ready: false, reasons: [`unverified prerequisite: issue ${down} blocked by ${up} for validation (open, and no open branch here serves it)`] },
    ]);
    expect(group!.nextCandidate).toBeNull();
  });

  test("an upstream issue closed while its branch is still open keeps the dependency", () => {
    const s = (store = openTestStore());
    const up = branch(s, "feat/up");
    const down = branch(s, "feat/down");
    blocks(s, up, down, "integration");
    pass(s, "feat/up");
    pass(s, "feat/down");
    s.updateIssue(HUMAN, up, { state: "closed" });
    const [group] = order(s);
    expect(group!.entries.map((entry) => entry.feature)).toEqual(["feat/up", "feat/down"]);
    expect(group!.entries[1]).toEqual({ feature: "feat/down", position: 2, ready: false, reasons: [`waits on feat/up for integration (issue ${down} blocked by ${up})`] });
    expect(group!.nextCandidate).toBe("feat/up");
  });

  test("a closed upstream issue with a task not merged is unverified; once each of its tasks is merged it clears the prerequisite", () => {
    const s = (store = openTestStore());
    const up = branch(s, "feat/up");
    const down = branch(s, "feat/down");
    blocks(s, up, down, "integration");
    pass(s, "feat/down");
    s.updateFeature(HUMAN, featureOf(s, "feat/up").id, { state: "closed" });
    s.updateIssue(HUMAN, up, { state: "closed" });
    const entry = () => order(s)[0]!.entries.find((e) => e.feature === "feat/down")!;
    expect(entry()).toEqual({ feature: "feat/down", position: 1, ready: false, reasons: [`unverified prerequisite: issue ${down} blocked by ${up} for integration (closed, with no merge evidence)`] });
    expect(order(s)[0]!.nextCandidate).toBeNull();
    const task = s.listTasks().find((each) => each.issueId === up)!;
    s.updateTask(HUMAN, task.id, { state: "done", move: { cause: "merged", causeRef: null } });
    expect(entry()).toEqual({ feature: "feat/down", position: 1, ready: true, reasons: [] });
    expect(order(s)[0]!.nextCandidate).toBe("feat/down");
  });

  test("a prerequisite served only by a branch of another base, and one of uncertain stage with no branch, are unverified", () => {
    const s = (store = openTestStore());
    const down = branch(s, "feat/down");
    const elsewhere = branch(s, "feat/release-up", { base: "release" });
    const loose = s.createIssue(HUMAN, { title: "loose" });
    blocks(s, elsewhere, down, "integration");
    blocks(s, loose, down);
    pass(s, "feat/down");
    const entry = order(s).find((group) => group.baseBranch === "main")!.entries[0]!;
    expect(entry.ready).toBe(false);
    expect(entry.reasons).toEqual([
      `unverified prerequisite: issue ${down} blocked by ${elsewhere} for integration (served only by an open branch of another repo or base)`,
      `unverified prerequisite: issue ${down} blocked by ${loose}, uncertain stage (open, and no open branch here serves it)`,
    ]);
  });

  test("a blocked_by link to an issue the same branch serves is no prerequisite", () => {
    const s = (store = openTestStore());
    const first = branch(s, "feat/one");
    const second = s.createIssue(HUMAN, { title: "second" });
    s.appendTask(HUMAN, { issueId: second, title: "second", state: "in_progress", featureId: featureOf(s, "feat/one").id });
    blocks(s, first, second, "integration");
    pass(s, "feat/one");
    expect(order(s)[0]!.entries).toEqual([{ feature: "feat/one", position: 1, ready: true, reasons: [] }]);
  });

  test("an independent branch keeps its place and stays the candidate beside one with an unverified prerequisite", () => {
    const s = (store = openTestStore());
    const down = branch(s, "feat/down", { at: "2026-01-01T00:00:00.000Z" });
    branch(s, "feat/free", { at: "2026-01-02T00:00:00.000Z" });
    blocks(s, s.createIssue(HUMAN, { title: "nowhere" }), down, "implementation");
    pass(s, "feat/down");
    pass(s, "feat/free");
    const [group] = order(s);
    expect(group!.entries.map(({ feature, position, ready }) => ({ feature, position, ready }))).toEqual([
      { feature: "feat/down", position: 1, ready: false },
      { feature: "feat/free", position: 2, ready: true },
    ]);
    expect(group!.nextCandidate).toBe("feat/free");
  });

  test("a covered tip that does not hold the current base head is not ready; an unreadable base says so", () => {
    const s = (store = openTestStore());
    branch(s, "feat/moved", { at: "2026-01-01T00:00:00.000Z" });
    branch(s, "feat/held", { at: "2026-01-02T00:00:00.000Z" });
    branch(s, "feat/unread", { at: "2026-01-03T00:00:00.000Z" });
    for (const name of ["feat/moved", "feat/held", "feat/unread"]) pass(s, name);
    const holds = (feature: Feature) => (feature.name === "feat/moved" ? false : feature.name === "feat/held" ? true : null);
    const [group] = integrationOrder(s, atTip, holds);
    expect(group!.entries.map(({ feature, ready, reasons }) => ({ feature, ready, reasons }))).toEqual([
      { feature: "feat/moved", ready: false, reasons: ["base moved since the review: merge it into the branch"] },
      { feature: "feat/held", ready: true, reasons: [] },
      { feature: "feat/unread", ready: false, reasons: ["its base could not be read"] },
    ]);
    expect(group!.nextCandidate).toBe("feat/held");
  });

  test("a base that moved under a panel open at the tip asks to finish the panel first, until its ruling", () => {
    const s = (store = openTestStore());
    branch(s, "feat/panel");
    s.updateFeature(HUMAN, featureOf(s, "feat/panel").id, { panel: { commit: TIP, hosts: ["host-a", "host-b"], approval: "yes", at: "2026-01-02T00:00:00.000Z" } });
    s.backdated("2026-01-01T00:00:00.000Z", () => pass(s, "feat/panel"));
    const reasons = () => integrationOrder(s, atTip, () => false)[0]!.entries[0]!.reasons;
    expect(reasons()).toEqual(["base moved: finish the panel review open at this tip first, then merge the base into the branch"]);
    pass(s, "feat/panel");
    expect(reasons()).toEqual(["base moved since the review: merge it into the branch"]);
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
    expect(group!.nextCandidate).toBe("feat/up");
  });

  test("a two-branch cycle is listed together and not ready; an independent branch keeps its place and is the next candidate", () => {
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
    expect(group!.nextCandidate).toBe("feat/z");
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
    const written = () => peek((db) => ({ ...snapshot(db), events: db.query(EVENTS_SQL).all() }));
    const before = written();
    expect(order(s)[0]!.nextCandidate).toBe("feat/up");
    expect(written()).toEqual(before);
  });
});
