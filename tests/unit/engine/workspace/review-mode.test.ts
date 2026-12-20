// A branching strategy per repo in a workspace (trustmybot/tmb#216): repo a follows the workspace's
// Feature branch, repo b names its own GitHub Flow. A feature branch starts only in an agile repo, a truest repo's task goes
// into review at close, each repo's push gate asks for what its own mode requires, and the
// settings show and keep each repo's mode.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureStart, issueCreate, OPERATIONS, settingsSet, taskClose, taskStart } from "../../../../src/engine/tools/handlers/index.ts";
import { emptySettings } from "../../../../src/engine/tools/handlers/settings.ts";
import { judgePush, openProjectStore, readSettings, reviewModeOf, settingLines, writeSetting } from "../../../../src/engine/index.ts";
import { writeConfigFile } from "../../../../src/engine/workspace/config-file.ts";
import { sessionStartContext } from "../../../../src/engine/hooks/session-start.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { a, b, HUMAN, PLANNER, refusal, setUpEachTest, withStore, WORKER, ZERO } from "./review-mode-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
let workspace: string;
setUpEachTest({
  get workspace() {
    return workspace;
  },
  set workspace(value) {
    workspace = value;
  },
  output: [],
});

describe("work follows its repo's review mode", () => {
  let store: Store;
  let issueId: string;
  const context = () => ({ projectDir: workspace });

  beforeEach(() => {
    const opened = openProjectStore(workspace, { create: false });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    // In a workspace of several repos an issue names its repo (trustmybot/tmb#466).
    issueId = issueCreate(store, HUMAN, { title: "The goal", repo: "a" }, context()).id;
  });

  afterEach(() => {
    store.close();
  });

  test("a feature branch starts in the agile repo and is refused in the truest one", () => {
    expect(featureStart(store, PLANNER, { name: "feat/a", repo: "a" }, context())).toMatchObject({ repo: "a" });
    const refused = refusal(() => featureStart(store, PLANNER, { name: "feat/b", repo: "b" }, context()));
    expect(refused.message).toContain("the repo b follows github-flow, which has no feature branches");
    expect(git(b, "branch", "--list", "feat/b")).toBe("");
  });

  test("a task in the truest repo goes into review at close; one in the agile repo folds into its feature", async () => {
    const spec = { issue_id: issueId, kind: "code", intent: "Change", files: ["src"], criteria: ["SC1"], checks: ["true"] };
    const truest = taskStart(store, PLANNER, { ...spec, repo: "b" }, context());
    expect(store.getTask(truest.id)?.reviewMode).toBe("truest");
    // A feature named in the truest repo is refused, as in a project in truest mode.
    featureStart(store, PLANNER, { name: "feat/a", repo: "a" }, context());
    const agile = taskStart(store, PLANNER, { ...spec, feature: "feat/a" }, context());
    expect(store.getTask(agile.id)?.reviewMode).toBe("agile");

    for (const task of [truest, agile]) {
      mkdirSync(path.join(task.worktree, "src"));
      writeFileSync(path.join(task.worktree, "src", "one.ts"), "one\n");
      git(task.worktree, "add", "src");
      git(task.worktree, "commit", "-q", "-m", "one");
      await taskClose(store, WORKER, { id: task.id }, context());
    }
    expect(store.getTask(truest.id)?.state).toBe("in_review");
    expect(store.getTask(agile.id)?.state).toBe("done");
  });

  test("a task start that names no repo is refused while the repos follow different modes", () => {
    const spec = { issue_id: issueId, kind: "code", intent: "Change", files: ["src"], criteria: ["SC1"] };
    const refused = refusal(() => taskStart(store, PLANNER, spec, context()));
    expect(refused.message).toContain("the repos of this workspace follow different branching strategies (a feature-branch, b github-flow)");
    expect(refused.message).toContain("name the repo this task works in with repo");
  });

  test("a task keeps the mode it was started in when its repo's mode changes", () => {
    const started = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: "Change", files: ["src"], criteria: ["SC1"], repo: "b" }, context());
    writeSetting(store, HUMAN, "repos", { a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [] } });
    expect(store.getTask(started.id)?.reviewMode).toBe("truest");
  });

  test("a repo with no mode of its own follows the workspace's, and a change of it reaches that repo", () => {
    expect(reviewModeOf(readSettings(store), "a")).toBe("agile");
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    expect(reviewModeOf(readSettings(store), "a")).toBe("truest");
    expect(refusal(() => featureStart(store, PLANNER, { name: "feat/a", repo: "a" }, context())).message).toContain("the repo a follows github-flow, which has no feature branches");
    // b's own mode does not follow the workspace's back to agile.
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    expect(reviewModeOf(readSettings(store), "b")).toBe("truest");
  });
});

describe("each repo's push gate asks for what its own mode requires", () => {
  function judge(dir: string, branch: string) {
    const remote = git(dir, "ls-remote", "origin", `refs/heads/${branch}`).split(/\s/)[0] || ZERO;
    return judgePush(workspace, "origin", `refs/heads/${branch} ${git(dir, "rev-parse", "HEAD")} refs/heads/${branch} ${remote}\n`, dir);
  }

  beforeEach(() => {
    for (const dir of [a, b]) {
      writeFileSync(path.join(dir, "hotfix.txt"), "fix\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "a hotfix straight on the base");
    }
  });

  test("an unreviewed push to the base is refused in both, each in its own mode's words, and any other branch goes freely", () => {
    const agile = judge(a, "dev");
    const truest = judge(b, "main");
    expect(agile.decision).toBe("deny");
    expect(truest.decision).toBe("deny");
    expect(agile.reason).not.toContain("In truest mode");
    expect(truest.reason).toContain("In truest mode work reaches the base branch through a task's own pull request");
    expect(judge(a, "other").reason).toBe("no ref of the push brings unreviewed commits onto dev");
    expect(judge(b, "other").reason).toBe("no ref of the push brings unreviewed commits onto main");
  });
});

describe("settings show and keep each repo's mode", () => {
  test("tmb settings and the session start show each repo's mode", () => {
    const lines = withStore((store) => settingLines(readSettings(store)));
    expect(lines).toContain("repos: a on dev, branching strategy Feature branch (feature-branch), the workspace's; b on main, branching strategy GitHub Flow (github-flow), its own");
    const context = sessionStartContext(workspace, false, "a");
    expect(context).toContain("- a on `dev`, branching strategy Feature branch (`feature-branch`), the workspace's");
    expect(context).toContain("- b on `main`, branching strategy GitHub Flow (`github-flow`), its own");
  });

  test("with no strategy for the workspace, the session start and the project map name each repo's preset or that it has none", () => {
    withStore((store) => {
      writeSetting(store, HUMAN, "repos", { a: { base_branch: "dev" }, b: { base_branch: "main", branching_strategy: "github-flow" } });
      writeConfigFile(store.folder, { ...readSettings(store), branching_strategy: null });
    });
    const context = sessionStartContext(workspace, false, "a");
    expect(context).toContain("task_start is refused until the branching strategy is set.");
    expect(context).toMatch(/- repo a: base branch `[^`]+`, no branching strategy set\n/);
    expect(context).toMatch(/- repo b: base branch `[^`]+`, branching strategy GitHub Flow \(`github-flow`\), its own\n/);
    expect(context).toContain("- a on `dev`, no branching strategy set: ");
    expect(context).toContain("- b on `main`, branching strategy GitHub Flow (`github-flow`), its own: ");
    expect(context).toContain("Each repo follows its own branching strategy, below: a repo on GitHub Flow or Trunk-based development has no feature branches.");
    expect(context).not.toMatch(/review mode/i);
  });

  test("the review mode is not empty while every repo has a mode of its own, though the workspace has none", () => {
    withStore((store) => {
      const both = { a: { base_branch: "dev", branching_strategy: "feature-branch" }, b: { base_branch: "main", branching_strategy: "github-flow" } };
      writeSetting(store, HUMAN, "repos", both);
      // The Human takes the workspace's mode out of the config file by hand.
      writeConfigFile(store.folder, { ...readSettings(store), branching_strategy: null });
      expect(readSettings(store).branching_strategy).toBeNull();
      expect(emptySettings(readSettings(store))).toEqual([]);
      writeSetting(store, HUMAN, "repos", { ...both, a: { base_branch: "dev" } });
      expect(emptySettings(readSettings(store))).toEqual(["branching_strategy"]);
    });
  });

  test("settings_set passes on the Human's mode for a repo, keeps it when left out, and workspace takes it away", () => {
    withStore((store) => {
      const context = { projectDir: workspace };
      const set = settingsSet(store, PLANNER, { repos: { a: { base_branch: "dev", branching_strategy: "github-flow" } } }, context);
      expect(set.settings.repos?.a).toEqual({ base_branch: "dev", branching_strategy: "github-flow" });
      const chosen = store.newestSettingChange("branching_strategy", "a");
      expect(chosen).toMatchObject({ repo: "a", oldValue: null, newValue: '"github-flow"', how: "planner" });
      expect(chosen?.createdBy).toMatchObject({ kind: "agent", role: "planner" });
      // A new base branch keeps the repo's own mode: leaving it out changes nothing.
      expect(settingsSet(store, PLANNER, { repos: { b: { base_branch: "release" } } }, context).settings.repos?.b).toEqual({ base_branch: "release", branching_strategy: "github-flow" });
      expect(settingsSet(store, PLANNER, { repos: { b: { base_branch: "main", branching_strategy: "workspace" } } }, context).settings.repos?.b).toEqual({ base_branch: "main" });
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { a: { base_branch: "dev", branching_strategy: "fast" } } }, context)).code).toBe("invalid_input");
    });
  });

  test("with no one to ask, an agent cannot change a repo's mode that is set, its own or the workspace's, as for the workspace's", () => {
    withStore((store) => {
      const context = { projectDir: workspace, unattended: true };
      const refused = refusal(() => settingsSet(store, PLANNER, { repos: { a: { base_branch: "dev", branching_strategy: "github-flow" } } }, context));
      expect(refused.message).toBe('the branching strategy of a is already set, and only the Human changes it: they ask the planner in a session they attend, or edit repos."<repo>".branching_strategy in .tmb/config.toml');
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { b: { base_branch: "main", branching_strategy: "workspace" } } }, context)).code).toBe("refused");
      // A change that leaves every repo's mode as it is goes through.
      expect(settingsSet(store, PLANNER, { repos: { b: { base_branch: "main", checks: ["true"] } } }, context).settings.repos?.b).toEqual({ base_branch: "main", checks: ["true"], branching_strategy: "github-flow" });
      expect(() => OPERATIONS.settings_set.run(store, WORKER, { repos: { a: { base_branch: "dev", branching_strategy: "github-flow" } } }, { projectDir: workspace })).toThrow();
    });
  });

  test("with no one to ask, the planner sets a repo's mode where none is set, recorded as the planner's", () => {
    withStore((store) => {
      // Neither the workspace nor the repo a has a mode.
      writeConfigFile(store.folder, { ...readSettings(store), branching_strategy: null });
      const context = { projectDir: workspace, unattended: true };
      expect(settingsSet(store, PLANNER, { repos: { a: { base_branch: "dev", branching_strategy: "feature-branch" } } }, context).settings.repos?.a).toEqual({ base_branch: "dev", branching_strategy: "feature-branch" });
      expect(store.newestSettingChange("branching_strategy", "a")).toMatchObject({ oldValue: null, newValue: '"feature-branch"', how: "planner" });
      // Once set, it is the Human's to change.
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { a: { base_branch: "dev", branching_strategy: "github-flow" } } }, context)).code).toBe("refused");
    });
  });
});
