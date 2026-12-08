// Which tools a host that defers tools loads in full at session start: those tools/list marks with
// `_meta: {"anthropic/alwaysLoad": true}` (code.claude.com/docs/en/mcp, "Scale with MCP tool search").
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { ALWAYS_LOAD_KEY, listTools } from "../../../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The planner's five most-called tmb tools, counted across this project's main-session transcripts. */
const PINNED = ["feature_pr", "feature_update", "issue_get", "issue_note", "task_start"];

describe("tools loaded at session start", () => {
  const tools = listTools();

  test("the key is the one Claude Code reads", () => {
    expect(ALWAYS_LOAD_KEY).toBe("anthropic/alwaysLoad");
  });

  test("exactly the planner's five most-called tools are pinned", () => {
    const pinned = tools.filter((tool) => tool._meta !== undefined).map((tool) => tool.name).sort();
    expect(pinned).toEqual(PINNED);
  });

  test("each pinned tool's _meta holds only the always-load flag", () => {
    for (const tool of tools.filter((each) => PINNED.includes(each.name))) {
      expect(tool._meta).toEqual({ "anthropic/alwaysLoad": true });
    }
  });

  test("every other tool has no _meta field at all", () => {
    const others = tools.filter((tool) => !PINNED.includes(tool.name));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((tool) => "_meta" in tool).map((tool) => tool.name)).toEqual([]);
  });
});
