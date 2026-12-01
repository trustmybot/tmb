// feature_start cuts a feature branch from the base branch. Runs against real git repositories in a temporary folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { baseBranchTip, featureList, featureStart, noBaseBranch } from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  REVIEWER,
  FEATURE,
  scratch,
  project,
  store,
  useFeatureProject,
  context,
  refusal,
  branches,
  startTask,
  tip,
} from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

describe("feature_start", () => {
  test("cuts the branch from the base branch's latest commit, checks it out nowhere and records it", () => {
    git(project, "commit", "-q", "--allow-empty", "-m", "latest on main");
    const main = git(project, "rev-parse", "main");
    const started = featureStart(store, PLANNER, { name: FEATURE }, context());

    expect(started).toMatchObject({ name: FEATURE, baseBranch: "main", baseCommit: main, state: "open", tasks: [], repo: null, dropReason: null });
    expect(tip()).toBe(main);
    expect(git(project, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(project, "worktree", "list", "--porcelain")).not.toContain(`refs/heads/${FEATURE}`);
    expect(store.findFeature(FEATURE)).toMatchObject({ id: started.id, baseBranch: "main", baseCommit: main, state: "open", createdBy: PLANNER });
    expect(store.history(started.id)).toMatchObject([{ recordKind: "feature", type: "created", actor: PLANNER }]);
  });

  test("refuses a name git rejects, one starting with -, and one in the task branches' space, writing nothing", () => {
    for (const name of ["bad..name", "has space", "ends.lock", "-x", "@{-1}", "tmb", "tmb/abc"]) {
      const error = refusal(() => featureStart(store, PLANNER, { name }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("is not a feature branch name");
    }
    expect(refusal(() => featureStart(store, PLANNER, { name: " " }, context())).code).toBe("invalid_input");
    expect(store.listFeatures()).toEqual([]);
    expect(branches()).toEqual(["main"]);
  });

  test("refuses a branch the record or git already has", () => {
    featureStart(store, PLANNER, { name: FEATURE }, context());
    const recorded = refusal(() => featureStart(store, PLANNER, { name: FEATURE }, context()));
    expect(recorded.message).toContain(`the record already holds a feature branch ${FEATURE}`);

    git(project, "branch", "feat/in-git");
    for (const name of ["feat/in-git", "main"]) {
      const error = refusal(() => featureStart(store, PLANNER, { name }, context()));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(`the branch ${name} already exists in git`);
    }
    expect(store.listFeatures().map((feature) => feature.name)).toEqual([FEATURE]);
  });

  test("the no-base-branch refusals name the planner's settings_set and the key in .tmb/config.toml, never onboard", () => {
    expect(noBaseBranch("api")).toBe('the repo api has no base branch set: the planner sets it in repos with settings_set, or the Human sets repos."api".base_branch in .tmb/config.toml');
    const dashed = refusal(() => baseBranchTip(project, "-x", "the feature branch"));
    expect(dashed.message).toBe("the base branch -x is not a branch name; the planner sets another with settings_set, or the Human sets base_branch in .tmb/config.toml");
  });

  test("refuses a project with no base branch set, and the worker and the reviewer", () => {
    const fresh = openProjectStore(mkdtempSync(path.join(scratch, "fresh-")), { create: true });
    if (!fresh.ok) throw fresh.error;
    try {
      const error = refusal(() => featureStart(fresh.store, PLANNER, { name: FEATURE }, context()));
      expect(error.message).toContain("no base branch is set: the planner sets it with settings_set, or the Human sets base_branch in .tmb/config.toml");
      expect(error.message).not.toContain("onboard");
      expect(fresh.store.listFeatures()).toEqual([]);
    } finally {
      fresh.store.close();
    }
    expect(refusal(() => OPERATIONS.feature_start.run(store, WORKER, { name: FEATURE }, context())).message).toContain("the worker may not start a feature branch (feature.start)");
    expect(refusal(() => OPERATIONS.feature_start.run(store, REVIEWER, { name: FEATURE }, context())).code).toBe("refused");
    expect(branches()).toEqual(["main"]);
  });

  test("a record that cannot be written deletes the branch again", () => {
    const create = store.createFeature.bind(store);
    store.createFeature = () => {
      throw new Error("disk full");
    };
    try {
      expect(() => featureStart(store, PLANNER, { name: FEATURE }, context())).toThrow("disk full");
    } finally {
      store.createFeature = create;
    }
    expect(branches()).toEqual(["main"]);
  });

  test("feature_list gives each feature branch with its base, state and tasks", () => {
    const first = featureStart(store, HUMAN, { name: FEATURE }, context());
    const second = featureStart(store, HUMAN, { name: "feat/other" }, context());
    const task = startTask(["src"], { feature: FEATURE });
    expect(featureList(store, REVIEWER, {})).toEqual([
      { id: first.id, name: FEATURE, baseBranch: "main", baseCommit: first.baseCommit, state: "open", tasks: [task.id], repo: null, dropReason: null },
      { id: second.id, name: "feat/other", baseBranch: "main", baseCommit: second.baseCommit, state: "open", tasks: [], repo: null, dropReason: null },
    ]);
    expect(refusal(() => featureList(store, HUMAN, { state: "open" })).code).toBe("invalid_input");
  });
});
