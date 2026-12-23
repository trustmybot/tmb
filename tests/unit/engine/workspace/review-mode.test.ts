// A branching strategy per repo in a workspace (trustmybot/tmb#216): repo a follows the workspace's
// Feature branch, repo b names its own GitHub Flow. The settings show and keep each repo's strategy.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { emptySettings } from "../../../../src/engine/tools/handlers/settings.ts";
import { readSettings, settingLines, writeSetting } from "../../../../src/engine/index.ts";
import { writeConfigFile } from "../../../../src/engine/workspace/config-file.ts";
import { sessionStartContext } from "../../../../src/engine/hooks/session-start.ts";
import { HUMAN, PLANNER, refusal, setUpEachTest, withStore, WORKER } from "./review-mode-fixtures.ts";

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
    expect(context).toMatch(/- repo a: base branch `[^`]+`, no branching strategy set\n/);
    expect(context).toMatch(/- repo b: base branch `[^`]+`, branching strategy GitHub Flow \(`github-flow`\), its own\n/);
    expect(context).toContain("- a on `dev`, no branching strategy set: ");
    expect(context).toContain("- b on `main`, branching strategy GitHub Flow (`github-flow`), its own: ");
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
