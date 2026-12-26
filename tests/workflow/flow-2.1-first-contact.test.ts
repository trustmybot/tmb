// Flow 2.1, First contact (docs/flows/FLOWS.md): this file is its scenario test.
// At the first session the planner is told the settings are not set and applies what tmb
// recommends.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { callJson, tmbProcesses } from "../lib/tmb-processes.ts";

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
    expect(config(project)).toEqual({ host_roles: { "claude-code": "planner" }, base_branch: "trunk", checks: ["bun run test"], shared_folders: null, graph_resolution: null, sync: null, role_models: { "claude-code": { worker: { model: "claude-opus-5-6", effort: "medium" }, reviewer: { model: "claude-opus-5-6", effort: "medium" }, curator: { model: "claude-opus-5-6", effort: "medium" } } }, labels: null, pr_merger: null, pr_tests: null, dashboard: null, host_billing: null, tmb_files: null, role_hosts: null, account: null, wake_from: null, issue_remote: null, attribution: null, types: null, fields: null, required: null });
    expect(sessionStart(project)).not.toContain("## The project's settings are not set");
  });
});
