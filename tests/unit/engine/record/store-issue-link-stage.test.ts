// Schema version 38 (IP-13): a blocked_by link names the stage of the blocked issue it blocks, and
// feature branch dependencies are derived from those links on each read, never stored.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, SCHEMA_VERSION, type Store, ValueError, featureDependencies, openStore } from "../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, dbPath, downgradeIssueLinkStageToV37, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };

const stagesOf = (s: Store, issueId: string) => s.getIssue(issueId)!.links.filter((link) => link.issueId === issueId).map((link) => [link.kind, link.stage]);

describe("an upgrade from v37 to issue_links.stage", () => {
  test("a v37 record opens at v38 with every link kept and its stage NULL, reading uncertain; its events stay as written and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(41);
    const current = openTestStore();
    const a = current.createIssue(HUMAN, { title: "A" });
    const b = current.createIssue(HUMAN, { title: "B" });
    current.linkIssues(b, "blocked_by", a, HUMAN);
    current.linkIssues(b, "parent", a, HUMAN);
    const expected = peek(snapshot);
    current.close();
    const db = new Database(dbPath);
    try {
      downgradeIssueLinkStageToV37(db);
      db.run("PRAGMA user_version = 37");
    } finally {
      db.close();
    }
    const v37Events = peek((d) => d.query("SELECT * FROM events ORDER BY id").all());

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((d) => {
      expect(d.query("PRAGMA user_version").get()).toEqual({ user_version: 41 });
      expect(snapshot(d)).toEqual(expected);
      expect(d.query("SELECT kind, stage FROM issue_links ORDER BY id").all()).toEqual([
        { kind: "blocked_by", stage: null },
        { kind: "parent", stage: null },
      ]);
      expect(d.query("SELECT * FROM events ORDER BY id").all()).toEqual(v37Events);
    });
    expect(stagesOf(s, b)).toEqual([
      ["blocked_by", "uncertain"],
      ["parent", null],
    ]);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(expected);
  });
});

describe("a blocked_by link's stage (IP-13)", () => {
  test("is set on the link, changed by linking it again with another, kept when linked again with none, and a rebuild gives the same rows", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    const c = s.createIssue(PLANNER, { title: "C" });
    s.linkIssues(b, "blocked_by", a, PLANNER, "integration");
    s.linkIssues(b, "blocked_by", c, PLANNER);
    expect(stagesOf(s, b)).toEqual([
      ["blocked_by", "integration"],
      ["blocked_by", "uncertain"],
    ]);
    s.linkIssues(b, "blocked_by", a, PLANNER, "validation");
    s.linkIssues(b, "blocked_by", c, PLANNER, "implementation");
    s.linkIssues(b, "blocked_by", c, PLANNER);
    expect(stagesOf(s, b)).toEqual([
      ["blocked_by", "validation"],
      ["blocked_by", "implementation"],
    ]);
    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("is refused on a parent or duplicate_of link, and a value off the list is refused; nothing is written", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    const events = () => peek((db) => db.query("SELECT count(*) AS n FROM events").get());
    const before = events();
    expect(() => s.linkIssues(b, "parent", a, PLANNER, "integration")).toThrow(/blocked_by link only/);
    expect(() => s.linkIssues(b, "duplicate_of", a, PLANNER, "validation")).toThrow(ValueError);
    expect(() => s.linkIssues(b, "blocked_by", a, PLANNER, "deploy" as never)).toThrow(ValueError);
    expect(events()).toEqual(before);
    expect(s.getIssue(b)!.links).toEqual([]);
  });

  test("a link the syncer mirrors carries none and reads uncertain; a removed link brought back by the syncer loses the stage set before", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    s.linkIssues(b, "blocked_by", a, SYNCER);
    expect(stagesOf(s, b)).toEqual([["blocked_by", "uncertain"]]);
    s.linkIssues(b, "blocked_by", a, HUMAN, "integration");
    expect(stagesOf(s, b)).toEqual([["blocked_by", "integration"]]);
    s.unlinkIssues(b, "blocked_by", a, SYNCER);
    s.linkIssues(b, "blocked_by", a, SYNCER);
    expect(stagesOf(s, b)).toEqual([["blocked_by", "uncertain"]]);
  });
});

describe("feature branch dependencies derived from issue links (IP-13)", () => {
  const ZERO = "0".repeat(40);
  type Branch = { name: string; repo?: string | null; base?: string };
  /** A feature branch with one task serving `issueId`. */
  function branch(s: Store, issueId: string, { name, repo = null, base = "main" }: Branch): string {
    const featureId = s.createFeature(HUMAN, { name, baseBranch: base, baseCommit: ZERO, repo });
    s.appendTask(HUMAN, { issueId, title: name, state: "in_progress", featureId });
    return featureId;
  }
  const depsOf = (s: Store, featureId: string) => featureDependencies(s, s.getFeature(featureId)!);

  test("one feature depends on another through a live blocked_by link to an open issue, with its source issues and stage", () => {
    const s = (store = openTestStore());
    const upstream = s.createIssue(HUMAN, { title: "Upstream" });
    const downstream = s.createIssue(HUMAN, { title: "Downstream" });
    s.linkIssues(downstream, "blocked_by", upstream, HUMAN, "integration");
    const a = branch(s, downstream, { name: "feat/a" });
    const b = branch(s, upstream, { name: "feat/b" });
    expect(depsOf(s, a)).toEqual([{ feature: "feat/b", issueId: downstream, blockedById: upstream, stage: "integration" }]);
    expect(depsOf(s, b)).toEqual([]);
  });

  test("a dependency of no stage set reads uncertain", () => {
    const s = (store = openTestStore());
    const upstream = s.createIssue(HUMAN, { title: "Upstream" });
    const downstream = s.createIssue(HUMAN, { title: "Downstream" });
    s.linkIssues(downstream, "blocked_by", upstream, SYNCER);
    const a = branch(s, downstream, { name: "feat/a" });
    branch(s, upstream, { name: "feat/b" });
    expect(depsOf(s, a)).toEqual([{ feature: "feat/b", issueId: downstream, blockedById: upstream, stage: "uncertain" }]);
  });

  test("no dependency across repos, across base branches, to a closed feature branch, through a removed link or a parent link; a closed issue still served by an open branch keeps it", () => {
    const s = (store = openTestStore());
    const upstream = s.createIssue(HUMAN, { title: "Upstream" });
    const downstream = s.createIssue(HUMAN, { title: "Downstream" });
    s.linkIssues(downstream, "blocked_by", upstream, HUMAN, "validation");
    const a = branch(s, downstream, { name: "feat/a", repo: "app" });
    branch(s, upstream, { name: "feat/other-repo", repo: "lib" });
    branch(s, upstream, { name: "feat/other-base", repo: "app", base: "release" });
    const merged = branch(s, upstream, { name: "feat/merged", repo: "app" });
    s.updateFeature(HUMAN, merged, { state: "merged" });
    expect(depsOf(s, a)).toEqual([]);

    const same = branch(s, upstream, { name: "feat/same", repo: "app" });
    expect(depsOf(s, a).map((dependency) => dependency.feature)).toEqual(["feat/same"]);
    s.updateIssue(HUMAN, upstream, { state: "closed" });
    expect(depsOf(s, a).map((dependency) => dependency.feature)).toEqual(["feat/same"]);
    s.updateIssue(HUMAN, upstream, { state: "open" });
    s.unlinkIssues(downstream, "blocked_by", upstream, HUMAN);
    s.linkIssues(downstream, "parent", upstream, HUMAN);
    expect(depsOf(s, a)).toEqual([]);
    s.updateFeature(HUMAN, same, { state: "abandoned" });
    s.linkIssues(downstream, "blocked_by", upstream, HUMAN);
    expect(depsOf(s, a)).toEqual([]);
  });

  test("a closed feature branch depends on nothing, and the read writes nothing", () => {
    const s = (store = openTestStore());
    const upstream = s.createIssue(HUMAN, { title: "Upstream" });
    const downstream = s.createIssue(HUMAN, { title: "Downstream" });
    s.linkIssues(downstream, "blocked_by", upstream, HUMAN);
    const a = branch(s, downstream, { name: "feat/a" });
    branch(s, upstream, { name: "feat/b" });
    const written = () => peek((db) => ({ ...snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all() }));
    const before = written();
    expect(depsOf(s, a)).toHaveLength(1);
    expect(written()).toEqual(before);
    s.updateFeature(HUMAN, a, { state: "closed" });
    expect(depsOf(s, a)).toEqual([]);
  });
});
