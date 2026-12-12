// Which tools a host that defers tools loads in full at session start: those tools/list marks with
// `_meta: {"anthropic/alwaysLoad": true}` (code.claude.com/docs/en/mcp, "Scale with MCP tool search").
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { TOOL_GROUP_KEY } from "@trustmybot/code-graph/mcp";
import { isOperationName } from "../../../../src/engine/tools/handlers/index.ts";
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
    const pinned = tools.filter((tool) => tool._meta?.[ALWAYS_LOAD_KEY] !== undefined).map((tool) => tool.name).sort();
    expect(pinned).toEqual(PINNED);
  });

  test("each pinned tool's _meta holds only the always-load flag", () => {
    for (const tool of tools.filter((each) => PINNED.includes(each.name))) {
      expect(tool._meta).toEqual({ "anthropic/alwaysLoad": true });
    }
  });

  test("every other tmb tool's _meta holds no always-load flag, only a group if any", () => {
    const others = tools.filter((tool) => !PINNED.includes(tool.name) && isOperationName(tool.name));
    expect(others.length).toBeGreaterThan(0);
    const unexpected = others.filter((tool) => tool._meta !== undefined && Object.keys(tool._meta).some((key) => key !== TOOL_GROUP_KEY));
    expect(unexpected.map((tool) => tool.name)).toEqual([]);
  });

  test("code-graph's tools keep only code-graph's _meta, its group, and are never pinned", () => {
    const served = tools.filter((tool) => !isOperationName(tool.name));
    expect(served.length).toBeGreaterThan(0);
    for (const tool of served) expect(Object.keys(tool._meta ?? {})).toEqual([TOOL_GROUP_KEY]);
  });
});
