// The nine tool renames adopted on feat/vocabulary (2026-12-01): the server lists each new name,
// none of the old ones, and a call to an old name is an unknown tool. No aliases.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTools, ToolSession } from "../../../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENAMES: Readonly<Record<string, string>> = {
  trajectory_runs: "run_list",
  code_graph_miss: "code_graph_feedback",
  team_roles: "team_role_list",
  code_graph_areas: "code_graph_area_list",
  code_graph_concepts: "code_graph_concept_list",
  review_feature: "feature_review",
  review_task: "task_review",
  task_drop: "task_abandon",
  feature_drop: "feature_abandon",
};

describe("tool renames", () => {
  const names = new Set(listTools().map((tool) => tool.name));

  test("the server lists the nine new names", () => {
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
        const answer = await session.call(old, {});
        expect(answer.isError).toBe(true);
        expect((answer.content[0] as { text: string }).text.startsWith(`unknown tool ${old};`)).toBe(true);
      }
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
