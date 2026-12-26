// A feature branch's code graph area is optional information: feature_start records a known one,
// refuses one the graph does not list, and never limits how many branches are open. Runs against real
// git repositories in a temporary folder.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureList, featureStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphDbPath } from "../../../../../src/engine/graph/index.ts";
import { buildFirstGraph } from "../../../../lib/first-graph.ts";
import { git } from "../../../../lib/git.ts";
import { context, FEATURE, HUMAN, PLANNER, project, refusal, store, useFeatureProject } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

/** Commits a file under each area's folder on main and writes the areas login and billing in the project's code graph. */
async function withAreas(): Promise<void> {
  for (const file of ["src/login/session.ts", "src/billing/invoice.ts"]) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), `export const x = 1;\n`);
  }
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "areas' files");
  await buildFirstGraph(project, store);
  await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Signing in.", include: ["src/login"] }, context());
  await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices.", include: ["src/billing"] }, context());
}

/** Records the feature branch `name` as ended the way a fetched merge or close records it. */
function end(name: string, how: "merged" | "closed"): void {
  store.updateFeature(HUMAN, store.findFeature(name)!.id, { state: how });
}

describe("feature_start in a repo with areas", () => {
  test("a start with no area works with no warning", async () => {
    await withAreas();
    const started = featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(started).toMatchObject({ name: FEATURE, state: "open", area: null });
    expect(started.warning).toBeUndefined();
  });

  test("an area the code graph does not hold is refused, naming the known areas, new or reopened", async () => {
    featureStart(store, HUMAN, { name: "feat/old" }, context());
    end("feat/old", "closed");
    await withAreas();
    for (const name of [FEATURE, "feat/old"]) {
      const refused = refusal(() => featureStart(store, HUMAN, { name, area: "payments" }, context()));
      expect(refused.code).toBe("refused");
      expect(refused.message).toContain("payments");
      expect(refused.message).toContain("billing");
      expect(refused.message).toContain("login");
    }
    expect(store.findFeature(FEATURE)).toBeNull();
    expect(store.findFeature("feat/old")!.state).toBe("closed");
  });

  test("a known area is stored on the branch and shown by feature_start and feature_list", async () => {
    await withAreas();
    const started = featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    expect(started).toMatchObject({ name: FEATURE, state: "open", area: "login" });
    expect(featureList(store, HUMAN, {}, context())).toMatchObject([{ name: FEATURE, area: "login" }]);
    // The column comes from the created event: a rebuild from events gives the same.
    store.rebuildProjections();
    expect(store.findFeature(FEATURE)!.area).toBe("login");
  });

  test("two branches share an area, new and reopened", async () => {
    await withAreas();
    featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    for (const state of ["open", "pr_open", "approved", "merged", "closed"] as const) {
      store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state });
      expect(featureStart(store, HUMAN, { name: `feat/${state}`, area: "login" }, context())).toMatchObject({ area: "login" });
    }
    expect(featureStart(store, HUMAN, { name: FEATURE }, context())).toMatchObject({ state: "open", area: "login" });
  });

  test("a reopen keeps the branch's area: no area or the same one reopens it, another is refused", async () => {
    await withAreas();
    featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    end(FEATURE, "closed");
    const other = refusal(() => featureStart(store, HUMAN, { name: FEATURE, area: "billing" }, context()));
    expect(other.code).toBe("refused");
    expect(other.message).toContain("login");
    expect(featureStart(store, HUMAN, { name: FEATURE }, context())).toMatchObject({ state: "open", area: "login" });
    end(FEATURE, "closed");
    expect(featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context())).toMatchObject({ state: "open", area: "login" });
  });

  test("a branch with no area takes the one given when reopened, or stays without", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    end(FEATURE, "merged");
    await withAreas();
    expect(featureStart(store, HUMAN, { name: FEATURE }, context())).toMatchObject({ state: "open", area: null });
    end(FEATURE, "merged");
    expect(featureStart(store, HUMAN, { name: FEATURE, area: "billing" }, context())).toMatchObject({ state: "open", area: "billing" });
    const reopen = store.history(store.findFeature(FEATURE)!.id).findLast((event) => event.type === "updated")!;
    expect(reopen.data).toMatchObject({ reopened: true, area: "billing" });
    store.rebuildProjections();
    expect(store.findFeature(FEATURE)!.area).toBe("billing");
  });
});

describe("feature_start where there are no areas to name", () => {
  test("with a code graph that cannot be opened, a start with no area works and a named area is refused with why", () => {
    const file = graphDbPath(project, null);
    mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    db.run("PRAGMA user_version = 9999");
    db.close();
    expect(featureStart(store, HUMAN, { name: FEATURE }, context())).toMatchObject({ name: FEATURE, area: null });
    const refused = refusal(() => featureStart(store, HUMAN, { name: "feat/second", area: "login" }, context()));
    expect(refused.message).toContain("could not read the code graph");
    expect(refused.message).toContain("newer tmb");
  });

  test("an area named before the code graph is built is refused, saying to run a lookup first", () => {
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("run a code graph lookup first");
    expect(refused.message).not.toContain("code_graph_area_set");
  });

});
