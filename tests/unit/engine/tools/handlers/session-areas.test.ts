// settings_set's session_areas: the areas the Human gives the calling session, kept on its own row
// in the record, never in config.toml.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError, OPERATIONS, settingsGet, settingsSet } from "../../../../../src/engine/tools/handlers/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let store: Store;

const open = (): Store => {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  return opened.store;
};

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-areas-"));
  store = open();
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const planner = (hostSessionId: string): Actor => {
  const session = store.openSession({ host: "test", hostSessionId, role: "planner" });
  return { kind: "agent", role: "planner", host: "test", session };
};
const context = () => ({ projectDir: project });
const set = (actor: Actor, areas: string[]) => settingsSet(store, actor, { session_areas: areas }, context());
const areasOf = (actor: Actor) => settingsGet(store, actor, {}, context()).session_areas;
const config = () => {
  const file = path.join(project, ".tmb", "config.toml");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

function refusal(run: () => unknown): HandlerError {
  try {
    run();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("settings_set: session_areas", () => {
  test("the calling session reads its areas back after a restart, and no other session does", () => {
    const mine = planner("one");
    const other = planner("two");
    const result = set(mine, ["area/tests", "theme/regression", "area/tests"]);
    expect(result.changed).toEqual(["session_areas"]);
    expect(result.session_areas).toEqual(["area/tests", "theme/regression"]);
    expect(areasOf(other)).toBeUndefined();
    expect(config()).not.toContain("session_areas");

    store.close();
    store = open();
    expect(areasOf(planner("one"))).toEqual(["area/tests", "theme/regression"]);
    expect(areasOf(planner("two"))).toBeUndefined();
  });

  test("is written as an updated event on the session's own row, and replayed by a rebuild", () => {
    const mine = planner("one");
    set(mine, ["area/tests"]);
    const id = mine.kind === "agent" ? mine.session! : "";
    expect(store.history(id).at(-1)).toMatchObject({ type: "updated", data: { areas: ["area/tests"] }, actor: mine });
    store.rebuildProjections();
    expect(store.getSession(id)!.areas).toEqual(["area/tests"]);
  });

  test("replaces the list, gives the areas up with an empty one, and changes nothing when told the same", () => {
    const mine = planner("one");
    expect(set(mine, []).changed).toEqual([]);
    set(mine, ["area/tests"]);
    expect(set(mine, ["area/tests"]).changed).toEqual([]);
    expect(set(mine, ["theme/regression"]).session_areas).toEqual(["theme/regression"]);
    const given = set(mine, []);
    expect(given.changed).toEqual(["session_areas"]);
    expect(given).not.toHaveProperty("session_areas");
  });

  test("takes a label listed for no one but carried by an issue in the record", () => {
    store.createIssue({ kind: "human" }, { title: "Old", labels: ["area/legacy"] });
    expect(set(planner("one"), ["area/legacy"]).session_areas).toEqual(["area/legacy"]);
  });

  test("refuses an unknown label, naming the known ones of its group, and writes nothing", () => {
    writeSetting(store, { kind: "human" }, "labels", { groups: { area: { labels: { "area/dashboard": "The dashboard." } } } });
    const mine = planner("one");
    const error = refusal(() => settingsSet(store, mine, { base_branch: "main", session_areas: ["area/dashbord"] }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain('no label "area/dashbord" is listed or on any issue; the known labels are area/dashboard.');
    expect(areasOf(mine)).toBeUndefined();
    expect(config()).not.toContain("base_branch");
    expect(refusal(() => set(mine, ["Dashboard"])).message).toContain("the known labels are area/dashboard");
  });

  test("refuses a call with no session", () => {
    const error = refusal(() => settingsSet(store, { kind: "agent", role: "planner", host: "test" }, { session_areas: ["area/tests"] }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("this call names none");
  });

  test("refuses an unattended run, even to give areas up", () => {
    const mine = planner("one");
    for (const areas of [["area/tests"], []]) {
      const error = refusal(() => settingsSet(store, mine, { session_areas: areas }, { ...context(), unattended: true }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain("only the Human gives a session an area");
    }
  });

  test("needs settings.set", () => {
    const worker: Actor = { kind: "agent", role: "worker", host: "test" };
    expect(refusal(() => OPERATIONS.settings_set.run(store, worker, { session_areas: [] }, context())).message).toContain("(settings.set)");
  });
});
