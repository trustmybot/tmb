// tmb's own code graph tools carry code-graph's group label in tools/list, so an agent reads them as
// one grouped list with the code-graph tools tmb passes through.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { TOOL_GROUP_KEY, TOOL_GROUPS } from "@trustmybot/code-graph/mcp";
import { isOperationName, OPERATIONS } from "../../../../src/engine/tools/handlers/index.ts";
import { ALWAYS_LOAD_KEY, listTools } from "../../../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNING = [
  "code_graph_area_set",
  "code_graph_area_remove",
  "code_graph_area_list",
  "code_graph_concept_set",
  "code_graph_concept_list",
  "code_graph_database_set",
  "code_graph_database_remove",
  "code_graph_database_list",
  "code_graph_database_diagram",
];
const CODING = ["code_graph_feedback"];

describe("tmb's code graph tools in tools/list", () => {
  const tools = listTools();
  const own = tools.filter((tool) => isOperationName(tool.name));
  const groupOf = (name: string) => tools.find((tool) => tool.name === name)?._meta?.[TOOL_GROUP_KEY];

  test("every tmb-owned code_graph_* tool carries a group from code-graph's TOOL_GROUPS", () => {
    const graphTools = own.filter((tool) => tool.name.startsWith("code_graph_"));
    expect(graphTools.length).toBeGreaterThan(0);
    for (const tool of graphTools) expect(TOOL_GROUPS as readonly unknown[]).toContain(tool._meta?.[TOOL_GROUP_KEY]);
  });

  test("the planning tools, every code_graph_database_* among them, are in planning", () => {
    const databaseTools = Object.keys(OPERATIONS).filter((name) => name.startsWith("code_graph_database_"));
    expect(databaseTools.length).toBeGreaterThan(0);
    for (const name of databaseTools) expect(PLANNING).toContain(name);
    for (const name of PLANNING) expect({ name, group: groupOf(name) }).toEqual({ name, group: "planning" });
  });

  test("code_graph_feedback is in coding", () => {
    for (const name of CODING) expect({ name, group: groupOf(name) }).toEqual({ name, group: "coding" });
  });

  test("tmb tools outside the code graph carry no group", () => {
    const grouped = own.filter((tool) => !tool.name.startsWith("code_graph_") && tool._meta?.[TOOL_GROUP_KEY] !== undefined);
    expect(grouped.map((tool) => tool.name)).toEqual([]);
  });

  test("tool names and order are the operation table's, and pinned tools keep their always-load flag", () => {
    expect(own.map((tool) => tool.name)).toEqual(Object.keys(OPERATIONS));
    for (const [name, operation] of Object.entries(OPERATIONS)) {
      if ("alwaysLoad" in operation && operation.alwaysLoad) expect(tools.find((tool) => tool.name === name)?._meta?.[ALWAYS_LOAD_KEY]).toBe(true);
    }
  });
});
