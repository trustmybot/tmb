// Flow 2.1, First contact (docs/flows/FLOWS.md): this file is its scenario test.
// At the first session the planner is told the settings are not set and applies what tmb
// recommends; the branching strategy is the Human's answer, and no task starts before it.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeSettings } from "../lib/config.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { tmb, human, newProject, config, sessionStart, connect, cleanup } = tmbProcesses("tmb-flow-first-contact-");
afterAll(cleanup);

describe("onboarding at the first session", () => {
  test("the planner is told the settings are not set, and applies its recommendation through settings_set", async () => {
    const project = newProject();
    tmb(["init"], project);
    const context = sessionStart(project);
    expect(context).toContain("## The project's settings are not set");
    expect(context).toContain("- base branch: `trunk`");
    expect(context).toContain("- checks: `bun run test`");
    expect(context).toContain("The planner changes the settings when the Human asks, or the Human edits .tmb/config.toml.");

    const client = await connect(project);
    try {
      const set = await callJson(client, "settings_set", { base_branch: "trunk", branching_strategy: "feature-branch", checks: ["bun run test"] });
      expect(set.empty).toEqual([]);
    } finally {
      await client.close();
    }
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "trunk", branching_strategy: "feature-branch", checks: ["bun run test"], shared_folders: null, graph_resolution: null, issue_sync: null, role_models: null, labels: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, account: null, issue_remote: null, types: null, fields: null, required: null });
    expect(sessionStart(project)).not.toContain("## The project's settings are not set");
  });
});

describe("no task starts until the branching strategy is set (trustmybot/tmb#114)", () => {
  test("in an unattended run the planner sets the branching strategy where none is set, a set one it cannot change, and the Human's branching_strategy in .tmb/config.toml can", async () => {
    const project = newProject();
    tmb(["init"], project);
    writeSettings(project, { base_branch: "trunk", checks: ["true"] });
    expect(config(project).branching_strategy).toBeNull();

    const client = await connect(project, "test", { unattended: true });
    try {
      const issue = await callJson(client, "issue_create", { title: "A goal" });
      await callJson(client, "feature_start", { name: "feat/goal" });
      const spec = { issue_id: issue.id, kind: "code", intent: "Do it", files: ["a.txt"], criteria: ["SC1: done"] };
      const refused = await callRefused(client, "task_start", spec);
      expect(refused).toContain("no branching strategy is set; ");
      expect(refused).toContain("branching_strategy_scan");
      expect(refused).toContain("set branching_strategy in .tmb/config.toml");

      // The planner applies the preset it recommends; a set strategy is the Human's to change.
      await callJson(client, "settings_set", { branching_strategy: "feature-branch" });
      expect(config(project).branching_strategy).toBe("feature-branch");
      expect(await callRefused(client, "settings_set", { branching_strategy: "github-flow" })).toContain("only the Human changes it");
      expect((await callJson(client, "task_start", spec)).brief).toMatchObject({ state: "in_progress", feature: "feat/goal" });

      // The Human changes the branching strategy by editing the config file.
      writeSettings(project, { branching_strategy: "github-flow" });
      expect(config(project).branching_strategy).toBe("github-flow");
    } finally {
      await client.close();
    }
  });
});
