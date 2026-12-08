// feature_start cuts a feature branch from the base branch. Runs against real git repositories in a temporary folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { baseBranchTip, featureDrop, featureList, featureStart, noBaseBranch } from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, type SettingName, writeSetting } from "../../../../../src/engine/index.ts";
import type { Store } from "../../../../../src/engine/record/index.ts";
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

    expect(started).toMatchObject({ name: FEATURE, baseBranch: "main", baseCommit: main, state: "open", tasks: [], repo: null, abandonReason: null });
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
    expect(recorded.message).toContain(`the feature branch ${FEATURE} is still open; start its next task on it with task_start`);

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
      { id: first.id, name: FEATURE, baseBranch: "main", baseCommit: first.baseCommit, state: "open", tasks: [task.id], repo: null, abandonReason: null, area: null },
      { id: second.id, name: "feat/other", baseBranch: "main", baseCommit: second.baseCommit, state: "open", tasks: [], repo: null, abandonReason: null, area: null },
    ]);
    expect(refusal(() => featureList(store, HUMAN, { state: "open" })).code).toBe("invalid_input");
  });
});

describe("feature_start: one open feature branch per planner session and repo", () => {
  /** The planner acting in a session the record holds, named by its host id. */
  function plannerIn(hostSessionId: string, on: Store = store) {
    return { ...PLANNER, session: on.openSession({ host: "host-a", hostSessionId, role: "planner" }) };
  }
  const second = "feat/second";
  const refused = (name: string) =>
    `this session already has the open feature branch ${name} in this project; add the work to it as its next task, or finish it first. Separate work in parallel goes to another session`;

  test("refuses a second open branch from the same session, naming the first, before any ref or record write", () => {
    const planner = plannerIn("s1");
    featureStart(store, planner, { name: FEATURE }, context());
    const events = store.history(store.findFeature(FEATURE)!.id).length;
    const error = refusal(() => featureStart(store, planner, { name: second }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toBe(refused(FEATURE));
    expect(branches()).toEqual([FEATURE, "main"].sort());
    expect(store.listFeatures().map((feature) => feature.name)).toEqual([FEATURE]);
    expect(store.history(store.findFeature(FEATURE)!.id).length).toBe(events);
  });

  test("another session, the Human, and an agent with no session are not refused", () => {
    featureStart(store, plannerIn("s1"), { name: FEATURE }, context());
    expect(featureStart(store, plannerIn("s2"), { name: second }, context()).name).toBe(second);
    expect(featureStart(store, PLANNER, { name: "feat/third" }, context()).name).toBe("feat/third");
    expect(featureStart(store, HUMAN, { name: "feat/fourth" }, context()).name).toBe("feat/fourth");
  });

  test("a finished branch does not count: the session starts its next one after abandoning it", () => {
    const planner = plannerIn("s1");
    featureStart(store, planner, { name: FEATURE }, context());
    featureDrop(store, planner, { feature: FEATURE, reason: "nobody will merge it" }, context());
    expect(featureStart(store, planner, { name: second }, context()).name).toBe(second);
  });

  for (const state of ["pr_open", "approved"] as const) {
    test(`a branch whose topic is done (${state}) does not count: the session starts its next one`, () => {
      const planner = plannerIn("s1");
      const first = featureStart(store, planner, { name: FEATURE }, context());
      store.updateFeature(planner, first.id, { state });
      expect(featureStart(store, planner, { name: second }, context())).toMatchObject({ name: second, state: "open" });
      // The new branch is open, so it refuses the session's third.
      expect(refusal(() => featureStart(store, planner, { name: "feat/third" }, context())).message).toBe(refused(second));
    });
  }

  test("in a workspace, an open branch in one repo does not refuse the same session in another, and does in its own", () => {
    const dir = mkdtempSync(path.join(scratch, "workspace-"));
    for (const name of ["api", "web"]) {
      mkdirSync(path.join(dir, name));
      git(path.join(dir, name), "init", "-q", "-b", "main");
      writeFileSync(path.join(dir, name, "a.ts"), "export const a = 1;\n");
      git(path.join(dir, name), "add", ".");
      git(path.join(dir, name), "commit", "-q", "-m", "first");
    }
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } });
      writeSetting(opened.store, HUMAN, "branching_strategy", "feature-branch");
      const planner = plannerIn("s1", opened.store);
      featureStart(opened.store, planner, { name: FEATURE, repo: "api" }, { projectDir: dir });
      expect(featureStart(opened.store, planner, { name: second, repo: "web" }, { projectDir: dir })).toMatchObject({ name: second, repo: "web" });
      const error = refusal(() => featureStart(opened.store, planner, { name: "feat/third", repo: "api" }, { projectDir: dir }));
      expect(error.message).toBe(
        `this session already has the open feature branch ${FEATURE} in api; add the work to it as its next task, or finish it first. Separate work in parallel goes to another session`,
      );
      expect(git(path.join(dir, "api"), "branch", "--list", "feat/third")).toBe("");
    } finally {
      opened.store.close();
    }
  });
});

describe("feature_start in a repo with no commit (trustmybot/tmb#464)", () => {
  /** A fresh repo with a file and no commit, its record set to `settings`; `use` gets its store. */
  function withNoCommitRepo(settings: Record<string, unknown>, use: (store: Store, dir: string) => void): void {
    const dir = mkdtempSync(path.join(scratch, "no-commit-"));
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      for (const [key, value] of Object.entries(settings)) writeSetting(opened.store, HUMAN, key as SettingName, value);
      use(opened.store, dir);
    } finally {
      opened.store.close();
    }
  }

  for (const [mode, strategy] of [["agile", "feature-branch"], ["truest", "github-flow"]] as const) {
    test(`refuses in ${mode} mode, naming the repo, the missing first commit and that the Human makes it, and records nothing`, () => {
      withNoCommitRepo({ base_branch: "main", branching_strategy: strategy }, (fresh, dir) => {
        const error = refusal(() => featureStart(fresh, PLANNER, { name: FEATURE }, { projectDir: dir }));
        expect(error.code).toBe("refused");
        expect(error.message).toContain(`the repo at ${dir} has no commit yet`);
        expect(error.message).toContain("no first commit to cut branches from");
        expect(error.message).toContain('The Human makes one, for example `git commit --allow-empty -m "first commit"`');
        expect(error.message).toContain("tmb commits nothing itself");
        expect(fresh.listFeatures()).toEqual([]);
        expect(git(dir, "for-each-ref", "refs/heads")).toBe("");
      });
    });
  }

  test("in a workspace, refuses naming that repo while another repo still starts its feature branch", () => {
    const dir = mkdtempSync(path.join(scratch, "workspace-"));
    for (const name of ["api", "web"]) {
      mkdirSync(path.join(dir, name));
      git(path.join(dir, name), "init", "-q", "-b", "main");
      writeFileSync(path.join(dir, name, "a.ts"), "export const a = 1;\n");
    }
    git(path.join(dir, "api"), "add", ".");
    git(path.join(dir, "api"), "commit", "-q", "-m", "first");
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } });
      writeSetting(opened.store, HUMAN, "branching_strategy", "feature-branch");
      const error = refusal(() => featureStart(opened.store, PLANNER, { name: FEATURE, repo: "web" }, { projectDir: dir }));
      expect(error.message).toContain("the repo web has no commit yet");
      expect(opened.store.listFeatures()).toEqual([]);
      expect(featureStart(opened.store, PLANNER, { name: FEATURE, repo: "api" }, { projectDir: dir })).toMatchObject({ name: FEATURE, repo: "api" });
    } finally {
      opened.store.close();
    }
  });
});
