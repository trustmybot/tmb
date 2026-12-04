// Each open feature branch belongs to one code graph area (decision 01M8ZM09EFGR7EFPDXQRCV1MXR): in a
// Feature branch repo with areas, feature_start takes a known area, refuses a second open branch for an
// area that holds one, and points a new name at the area's merged branch to reopen. A branch open with
// no area keeps working, and one reopened takes an area. Runs against real git repositories in a temporary folder.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureList, featureStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphDbPath } from "../../../../../src/engine/graph/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitFile, context, FEATURE, HUMAN, PLANNER, project, refusal, startTask, store, useFeatureProject } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
  await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Signing in.", include: ["src/login"] }, context());
  await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices.", include: ["src/billing"] }, context());
}

/** Records the feature branch `name` as ended the way a fetched merge or close records it. */
function end(name: string, how: "merged" | "closed"): void {
  store.updateFeature(HUMAN, store.findFeature(name)!.id, { state: how });
}

describe("feature_start in a Feature branch repo with areas", () => {
  test("a new branch requires an area; the refusal lists the repo's areas", async () => {
    await withAreas();
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("area");
    expect(refused.message).toContain("billing");
    expect(refused.message).toContain("login");
    expect(store.findFeature(FEATURE)).toBeNull();
  });

  test("an area the code graph does not hold is refused, naming the known areas", async () => {
    await withAreas();
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE, area: "payments" }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("payments");
    expect(refused.message).toContain("billing");
    expect(refused.message).toContain("login");
    expect(store.findFeature(FEATURE)).toBeNull();
  });

  test("a known area is stored on the branch and shown by feature_start and feature_list", async () => {
    await withAreas();
    const started = featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    expect(started).toMatchObject({ name: FEATURE, state: "open", area: "login" });
    expect(started.warning).toBeUndefined();
    expect(featureList(store, HUMAN, {}, context())).toMatchObject([{ name: FEATURE, area: "login" }]);
    // The column comes from the created event: a rebuild from events gives the same.
    store.rebuildProjections();
    expect(store.findFeature(FEATURE)!.area).toBe("login");
  });

  test("a second open branch for an area that holds one is refused, naming that branch; another area is not", async () => {
    await withAreas();
    featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    for (const state of ["open", "pr_open", "approved"] as const) {
      if (state !== "open") store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state });
      const refused = refusal(() => featureStart(store, HUMAN, { name: "feat/second", area: "login" }, context()));
      expect(refused.code).toBe("refused");
      expect(refused.message).toContain(FEATURE);
      expect(refused.message).toContain("login");
    }
    expect(store.findFeature("feat/second")).toBeNull();
    expect(featureStart(store, HUMAN, { name: "feat/second", area: "billing" }, context())).toMatchObject({ area: "billing" });
  });

  test("a new name for an area whose newest branch merged or closed is refused, pointing to reopening that branch", async () => {
    await withAreas();
    for (const [how, area] of [["merged", "login"], ["closed", "billing"]] as const) {
      const name = `feat/${how}`;
      featureStart(store, HUMAN, { name, area }, context());
      end(name, how);
      const refused = refusal(() => featureStart(store, HUMAN, { name: "feat/next", area }, context()));
      expect(refused.code).toBe("refused");
      expect(refused.message).toContain(`feature_start ${name}`);
      expect(store.findFeature("feat/next")).toBeNull();
    }
  });

  test("an abandoned branch does not hold its area", async () => {
    await withAreas();
    featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context());
    store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "abandoned", abandonReason: "nobody will merge it" });
    expect(featureStart(store, HUMAN, { name: "feat/next", area: "login" }, context())).toMatchObject({ area: "login" });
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

  test("a reopen is refused while another branch holds the area open, naming it", async () => {
    // An area-less branch reopened into an area that another open branch holds.
    featureStart(store, HUMAN, { name: FEATURE }, context());
    end(FEATURE, "closed");
    await withAreas();
    featureStart(store, HUMAN, { name: "feat/login", area: "login" }, context());
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("feat/login");
    expect(store.findFeature(FEATURE)!.state).toBe("closed");
  });

  test("a merged branch with no area must be given one when reopened, and the reopen records it", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    end(FEATURE, "merged");
    await withAreas();
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("billing");
    expect(refused.message).toContain("login");
    expect(store.findFeature(FEATURE)!.state).toBe("merged");

    expect(featureStart(store, HUMAN, { name: FEATURE, area: "billing" }, context())).toMatchObject({ state: "open", area: "billing" });
    const reopen = store.history(store.findFeature(FEATURE)!.id).findLast((event) => event.type === "updated")!;
    expect(reopen.data).toMatchObject({ reopened: true, area: "billing" });
    store.rebuildProjections();
    expect(store.findFeature(FEATURE)!.area).toBe("billing");
  });

  test("a branch open with no area keeps working: its tasks start and close, and it holds no area", async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    await withAreas();
    expect(store.findFeature(FEATURE)!.area).toBeNull();
    const started = startTask(["src/login/session.ts"], { feature: FEATURE });
    commitFile(started.worktree, "src/login/session.ts");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(featureStart(store, HUMAN, { name: "feat/login", area: "login" }, context())).toMatchObject({ area: "login" });
  });
});

describe("feature_start where there are no areas to name", () => {
  test("with no code graph a new branch starts with no area and the answer warns", () => {
    const started = featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(started).toMatchObject({ name: FEATURE, state: "open", area: null });
    expect(started.warning).toContain("area");
  });

  test("with a code graph that cannot be opened a new branch starts with no area and the answer warns why", () => {
    const file = graphDbPath(project, null);
    mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    db.run("PRAGMA user_version = 9999");
    db.close();
    const started = featureStart(store, HUMAN, { name: FEATURE }, context());
    expect(started).toMatchObject({ name: FEATURE, state: "open", area: null });
    expect(started.warning).toContain("could not read the code graph");
    expect(started.warning).toContain("newer tmb");
    const refused = refusal(() => featureStart(store, HUMAN, { name: "feat/second", area: "login" }, context()));
    expect(refused.message).toContain("is not a code graph area");
  });

  test("an area named where the code graph holds none is refused", () => {
    const refused = refusal(() => featureStart(store, HUMAN, { name: FEATURE, area: "login" }, context()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("login");
  });
});
