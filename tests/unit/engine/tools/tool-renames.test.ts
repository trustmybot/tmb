// The tool renames still in force. Of the nine adopted on feat/vocabulary (2026-12-01) the server lists each new
// name, none of the old ones, and a call to an old name is an unknown tool. A tool or an input renamed since is in
// former-names.ts: its old name is not listed either, but a call with it does what the new name does.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "../../../../src/engine/index.ts";
import { FORMER_SKILLS, FORMER_TOOLS as TEAM_FORMER_TOOLS, SKILLS } from "../../../../src/engine/team/index.ts";
import { FORMER_INPUTS, FORMER_TOOLS } from "../../../../src/engine/tools/former-names.ts";
import { listTools, ToolSession } from "../../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const RENAMES: Readonly<Record<string, string>> = {
  trajectory_runs: "run_list",
  code_graph_miss: "code_graph_feedback",
  team_roles: "team_role_list",
  code_graph_areas: "code_graph_area_list",
  code_graph_concepts: "code_graph_concept_list",
  review_feature: "feature_review",
  task_drop: "task_abandon",
  feature_drop: "feature_abandon",
};

describe("tool renames", () => {
  const names = new Set(listTools().map((tool) => tool.name));

  test("the server lists the eight new names", () => {
    expect(Object.values(RENAMES).filter((name) => !names.has(name))).toEqual([]);
  });

  test("the server lists none of the old names", () => {
    expect(Object.keys(RENAMES).filter((name) => names.has(name))).toEqual([]);
  });

  test("a call to an old name fails as an unknown tool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-tool-renames-"));
    const session = new ToolSession(dir, "test-host");
    try {
      for (const old of Object.keys(RENAMES)) {
        await expect(session.call(old, {})).rejects.toMatchObject({ code: -32602, message: `Unknown tool: ${old}` });
      }
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the former names a call may still use", () => {
  const GRANT = { for_role: "worker", permission: "task.abandon", change: "grant" };
  let project: string;
  let store: Store;
  let session: ToolSession;
  let rolesTold: number;

  beforeEach(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), "tmb-former-names-")));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    rolesTold = 0;
    session = new ToolSession(project, "claude-code", false, undefined, undefined, () => {
      rolesTold += 1;
      return ["the agent files were not written"];
    });
  });

  afterEach(() => {
    session.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("are of a listed tool and a listed input, and are listed nowhere", () => {
    expect(TEAM_FORMER_TOOLS).toBe(FORMER_TOOLS);
    const tools = new Map(listTools().map((tool) => [tool.name, tool]));
    for (const [old, now] of Object.entries(FORMER_TOOLS)) expect([tools.has(old), tools.has(now)]).toEqual([false, true]);
    const skills = new Set(SKILLS.map((skill) => skill.name));
    for (const [old, now] of Object.entries(FORMER_SKILLS)) expect([skills.has(old), skills.has(now)]).toEqual([false, true]);
    for (const [tool, inputs] of Object.entries(FORMER_INPUTS)) {
      const fields = Object.keys(tools.get(tool)!.inputSchema.properties!);
      for (const [old, now] of Object.entries(inputs)) expect([fields.includes(old), fields.includes(now)]).toEqual([false, true]);
    }
    const listing = JSON.stringify([...tools.values()]);
    for (const old of ["team_role_change", "asked_as", "askedAs", "placements", "human_answer", "add_to"]) expect(listing).not.toContain(old);
  });

  test("a call to a former tool name answers as the new one does, and reaches the agent files", async () => {
    const answers = [];
    for (const name of ["team_role_change", "team_role_permission_set"]) {
      const answer = await session.call(name, GRANT);
      expect(answer.isError).toBeFalsy();
      // Each call records a change of its own, under its own id.
      answers.push({ ...JSON.parse((answer.content[0] as { text: string }).text), id: "" });
      await session.call(name, { ...GRANT, change: "revoke" });
    }
    expect(answers[0]).toMatchObject({ changed: true, notes: ["the agent files were not written"] });
    expect(answers[0]).toEqual(answers[1]);
    expect(rolesTold).toBe(4);
  });

  test("a former tool name is held to the new one's permission", async () => {
    const [old, now] = [await session.call("team_role_change", { ...GRANT, role: "worker" }), await session.call("team_role_permission_set", { ...GRANT, role: "worker" })];
    expect(old.isError).toBe(true);
    expect(JSON.stringify(old.content)).toContain("permissions.manage");
    expect(old).toEqual(now);
    expect(store.listRoleChanges()).toEqual([]);
  });

  test("a former input name is refused beside the new one, and stays unknown to every other tool", async () => {
    for (const tool of ["code_graph_area_set", "code_graph_concept_set"]) {
      const both = await session.call(tool, { name: "billing", asked_as: "charge", search_terms: "charge" });
      expect(both.isError).toBe(true);
      expect(JSON.stringify(both.content)).toContain("asked_as is the former name of search_terms: give search_terms alone");
    }
    const placed = await session.call("code_graph_area_set", { name: "billing", placements: [], symbols: [] });
    expect(JSON.stringify(placed.content)).toContain("placements is the former name of symbols: give symbols alone");
    const other = await session.call("issue_list", { asked_as: "charge" });
    expect(other.isError).toBe(true);
    expect(JSON.stringify(other.content)).toContain("asked_as");
  });
});
