// Pins: the Human's pinned rows of a dashboard list, kept as setting changes under `pins.<list>`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PINS_PER_LIST, pinKey, pinRow, pinsByRepo, pinsIn, type PinTarget, type Store, unpinRow, ValueError } from "../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const issue = (id: string, repo: string | null = null): PinTarget => ({ list: "issues", kind: "issue", id, repo });

describe("pins on a dashboard list", () => {
  test("a pin is a setting change by the Human under the list's key, read back newest first", () => {
    store = openTestStore();
    pinRow(store, HUMAN, issue("a"));
    pinRow(store, HUMAN, issue("b"));
    expect(pinsIn(store, "issues", null).map((pin) => pin.id)).toEqual(["b", "a"]);
    const changes = store.listSettingChanges(pinKey("issues"));
    expect(changes).toHaveLength(2);
    expect(changes.every((change) => change.createdBy.kind === "human")).toBe(true);
    expect(JSON.parse(changes[1]!.newValue!)).toMatchObject([{ kind: "issue", id: "b" }, { kind: "issue", id: "a" }]);
  });

  test("pinning a row already pinned and unpinning a row not pinned change nothing", () => {
    store = openTestStore();
    pinRow(store, HUMAN, issue("a"));
    expect(pinRow(store, HUMAN, issue("a")).changed).toBe(false);
    expect(unpinRow(store, HUMAN, issue("z")).changed).toBe(false);
    expect(store.listSettingChanges(pinKey("issues"))).toHaveLength(1);
  });

  test("unpinning takes the row off and keeps the rest in order", () => {
    store = openTestStore();
    for (const id of ["a", "b", "c"]) pinRow(store, HUMAN, issue(id));
    expect(unpinRow(store, HUMAN, issue("b")).changed).toBe(true);
    expect(pinsIn(store, "issues", null).map((pin) => pin.id)).toEqual(["c", "a"]);
  });

  test(`a pin past the cap of ${PINS_PER_LIST} is refused in words that name the cap`, () => {
    store = openTestStore();
    for (const id of ["a", "b", "c"]) pinRow(store, HUMAN, issue(id));
    expect(() => pinRow(store!, HUMAN, issue("d"))).toThrow(new ValueError(`issues keeps at most ${PINS_PER_LIST} pinned rows per repo; unpin one before pinning another`));
    expect(pinsIn(store, "issues", null)).toHaveLength(PINS_PER_LIST);
  });

  test("a pinned row that no longer exists gives up its place under the cap", () => {
    store = openTestStore();
    for (const id of ["a", "b", "c"]) pinRow(store, HUMAN, issue(id));
    pinRow(store, HUMAN, issue("d"), (pin) => pin.id !== "b");
    expect(pinsIn(store, "issues", null).map((pin) => pin.id)).toEqual(["d", "c", "a"]);
  });

  test("each repo and each list keeps its own pins and its own cap", () => {
    store = openTestStore();
    for (const id of ["a", "b", "c"]) pinRow(store, HUMAN, issue(id, "web"));
    pinRow(store, HUMAN, issue("x", "api"));
    pinRow(store, HUMAN, { list: "runs", kind: "check", id: "k", repo: "web" });
    expect(pinsIn(store, "issues", "api").map((pin) => pin.id)).toEqual(["x"]);
    expect(pinsByRepo(store, "issues").map((entry) => [entry.repo, entry.pins.length])).toEqual([["api", 1], ["web", 3]]);
    expect(pinsIn(store, "runs", "web")).toMatchObject([{ kind: "check", id: "k" }]);
  });

  test("only the Human pins, and a pin names a kind of row its list holds", () => {
    store = openTestStore();
    expect(() => pinRow(store!, PLANNER, issue("a"))).toThrow("only the Human pins and unpins rows");
    expect(() => pinRow(store!, HUMAN, { list: "issues", kind: "task", id: "a", repo: null })).toThrow("a pin on issues names a row of kind issue");
  });

  test("pins survive a reopen and a rebuild of the projections, with no new table and the same schema version", () => {
    store = openTestStore();
    const version = peek((db) => db.query("PRAGMA user_version").get());
    const tables = peek((db) => db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all());
    pinRow(store, HUMAN, issue("a"));
    pinRow(store, HUMAN, issue("b"));
    unpinRow(store, HUMAN, issue("a"));
    store.close();
    store = openTestStore();
    expect(pinsIn(store, "issues", null).map((pin) => pin.id)).toEqual(["b"]);
    const before = peek(snapshot);
    store.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(pinsIn(store, "issues", null).map((pin) => pin.id)).toEqual(["b"]);
    expect(peek((db) => db.query("PRAGMA user_version").get())).toEqual(version);
    expect(peek((db) => db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all())).toEqual(tables);
  });
});
