// A repo row keeps its repo's root commit in `root_commit`, taken once, and a rename moves the row's path.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../../src/engine/record/index.ts";
import { HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const ROOT = "a".repeat(40);

/** Rebuilds the projections from the events and expects every table as it was. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

describe("a repo row's root commit and its rename", () => {
  test("a row takes a root commit once, by an updated event, and keeps it; a rebuild gives the same row", () => {
    const s = (store = openTestStore());
    const id = s.registerRepoRoot(HUMAN, "web", null);
    expect(s.repoRootCommit("web")).toBeNull();
    expect(s.registerRepoRoot(HUMAN, "web", ROOT)).toBe(id);
    expect(s.repoRootCommit("web")).toBe(ROOT);
    s.registerRepoRoot(HUMAN, "web", "b".repeat(40));
    expect(s.repoRootCommit("web")).toBe(ROOT);
    const updates = peek((db) => db.query("SELECT data FROM events WHERE record_kind = 'repo' AND type = 'updated'").all() as { data: string }[]);
    expect(updates.map((row) => JSON.parse(row.data))).toEqual([{ root_commit: ROOT }]);
    expectRebuildEqual(s);
  });

  test("a rename is refused when no row has the old name, or one already has the new name", () => {
    const s = (store = openTestStore());
    s.registerRepo(HUMAN, "web");
    s.registerRepo(HUMAN, "site");
    expect(() => s.renameRepo(HUMAN, "gone", "new")).toThrow('the record holds no repo "gone" to rename');
    expect(() => s.renameRepo(HUMAN, "web", "site")).toThrow('the record already holds a repo "site", so "web" cannot take its name');
  });
});
