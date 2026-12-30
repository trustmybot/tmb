// Flow 2.1, First contact (docs/flows/FLOWS.md): this file is its scenario test.
// At the first session the planner is told the settings are not set and applies what tmb
// recommends.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { callJson, tmbProcesses } from "../lib/tmb-processes.ts";
import { CLAUDE_CODE_DEFAULT_MODELS, WRITTEN_DEFAULTS } from "../lib/values.ts";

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
    expect(context).toContain("The planner changes the settings when the user asks, or the user edits .tmb/config.toml.");

    const client = await connect(project);
    try {
      const set = await callJson(client, "settings_set", { base_branch: "trunk", checks: ["bun run test"] });
      expect(set.empty).toEqual([]);
    } finally {
      await client.close();
    }
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "trunk", checks: ["bun run test"], shared_folders: null, graph_resolution: "type-based", sync: null, role_models: CLAUDE_CODE_DEFAULT_MODELS, labels: null, pr_merger: "human", pr_tests: null, dashboard: WRITTEN_DEFAULTS.dashboard, host_billing: null, tmb_files: "private", role_hosts: {}, account: null, wake_from: [], issue_remote: null, attribution: true, types: null, fields: null, required: null, botob: null });
    expect(sessionStart(project)).not.toContain("## The project's settings are not set");
  });
});
