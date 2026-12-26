setDefaultTimeout(30_000);

// task_start warns when a task's files belong to an area another feature branch holds (decision
// 01M8ZM09EFGR7EFPDXQRCV1MXR, item 4). It only warns: the task always starts, and a missing or
// unreadable code graph adds nothing. Runs against real git repositories in a temporary folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphDbPath } from "../../../../../src/engine/graph/index.ts";
import { buildFirstGraph } from "../../../../lib/first-graph.ts";
import { git } from "../../../../lib/git.ts";
import { context, FEATURE, HUMAN, PLANNER, project, startTask, store, useFeatureProject } from "./feature-branch-fixtures.ts";

useFeatureProject();

const LOGIN_BRANCH = "feat/login";

/** Commits a file under each area's folder and a test file on main, builds the graph, and writes the areas login and billing. */
async function withAreas(): Promise<void> {
  for (const file of ["src/login/session.ts", "src/billing/invoice.ts", "tests/login.test.ts"]) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), `export const x = 1;\n`);
  }
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "areas' files");
  await buildFirstGraph(project, store);
  await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Signing in.", include: ["src/login"] }, context());
  await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices.", include: ["src/billing"] }, context());
}

/** The branch feat/login holds login; the task's own branch FEATURE holds billing. */
async function twoBranches(): Promise<void> {
  await withAreas();
  featureStart(store, HUMAN, { name: LOGIN_BRANCH, area: "login" }, context());
  featureStart(store, HUMAN, { name: FEATURE, area: "billing" }, context());
}

describe("task_start and another branch's area", () => {
  test("a file in an area another open, pr_open or approved branch holds warns, naming it, and the task still starts", async () => {
    await twoBranches();
    for (const state of ["open", "pr_open", "approved"] as const) {
      if (state !== "open") store.updateFeature(HUMAN, store.findFeature(LOGIN_BRANCH)!.id, { state });
      const started = startTask(["src/login/session.ts"], { feature: FEATURE });
      expect(store.getTask(started.id)!.state).toBe("in_progress");
      expect(started.areaWarnings).toHaveLength(1);
      expect(started.areaWarnings![0]).toMatchObject({ area: "login", feature: LOGIN_BRANCH });
      expect(started.areaWarnings![0]!.message).toContain(LOGIN_BRANCH);
      expect(started.areaWarnings![0]!.message).toContain("login");
    }
  });

  test("a folder named in files warns as its files do", async () => {
    await twoBranches();
    const started = startTask(["src/login"], { feature: FEATURE });
    expect(started.areaWarnings).toMatchObject([{ area: "login", feature: LOGIN_BRANCH }]);
  });

  test("the task's own branch's area adds no warning", async () => {
    await twoBranches();
    const started = startTask(["src/billing/invoice.ts"], { feature: FEATURE });
    expect(started.areaWarnings).toBeUndefined();
  });

  test("a branch that merged, closed or was abandoned holds no area", async () => {
    await twoBranches();
    for (const state of ["merged", "closed", "abandoned"] as const) {
      store.updateFeature(HUMAN, store.findFeature(LOGIN_BRANCH)!.id, { state, ...(state === "abandoned" ? { abandonReason: "dropped" } : {}) });
      expect(startTask(["src/login/session.ts"], { feature: FEATURE }).areaWarnings).toBeUndefined();
    }
  });

  test("test files never warn: the tests area goes with every branch", async () => {
    await twoBranches();
    // Even a branch stored as holding tests does not make a test file warn.
    store.updateFeature(HUMAN, store.findFeature(LOGIN_BRANCH)!.id, { state: "abandoned", abandonReason: "dropped" });
    store.createFeature(HUMAN, { name: "feat/tests", baseBranch: "main", baseCommit: git(project, "rev-parse", "HEAD"), area: "tests" });
    const started = startTask(["tests/login.test.ts"], { feature: FEATURE });
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(started.areaWarnings).toBeUndefined();
  });

  test("with no code graph there is no warning", () => {
    featureStart(store, HUMAN, { name: LOGIN_BRANCH }, context());
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const started = startTask(["src/login/session.ts"], { feature: FEATURE });
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(started.areaWarnings).toBeUndefined();
  });

  test("a code graph that cannot be read adds nothing and never fails task_start", async () => {
    await twoBranches();
    // The write-ahead log would still hold the areas' pages, so it goes too.
    rmSync(`${graphDbPath(project)}-wal`, { force: true });
    rmSync(`${graphDbPath(project)}-shm`, { force: true });
    writeFileSync(graphDbPath(project), "this is not a database, it only looks like one ".repeat(200));
    const started = startTask(["src/login/session.ts"], { feature: FEATURE });
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(started.areaWarnings).toBeUndefined();
  });

  test("a reopen gives the same warning", async () => {
    await twoBranches();
    const started = startTask(["src/login/session.ts"], { feature: FEATURE });
    // An open task reopens in place, as a rework of it does.
    const reopened = taskStart(store, PLANNER, { reopen: started.id, note: "try again" }, context());
    expect(reopened.areaWarnings).toMatchObject([{ area: "login", feature: LOGIN_BRANCH }]);
  });
});
