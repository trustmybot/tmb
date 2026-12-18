// The tool server's MCP contract over stdio, as a host's client sees it: every tool listed with a
// title and annotations, tmb's tools and the code-graph tools it passes through answering calls, a
// known tool's refusal as an isError result, and an unknown tool name as JSON-RPC error -32602.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { tmbProcesses, type ToolResult } from "../../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const processes = tmbProcesses("tmb-tool-server-");
let client: Client;

beforeAll(async () => {
  const project = processes.setUpProject("true", { "README.md": "hello\n", "src/price.ts": "export function applyDiscount(price: number): number {\n  return price * 0.9;\n}\n" });
  client = await processes.connect(project);
});

afterAll(async () => {
  await client.close();
  processes.cleanup();
});

describe("the tool server over stdio", () => {
  test("tools/list gives every tool a title and both annotation hints, tmb's own and code-graph's", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("task_start");
    expect(names).toContain("code_graph_find");
    expect(tools.filter((tool) => typeof tool.title !== "string" || tool.title.trim() === "").map((tool) => tool.name)).toEqual([]);
    expect(tools.filter((tool) => typeof tool.annotations?.readOnlyHint !== "boolean" || typeof tool.annotations?.openWorldHint !== "boolean").map((tool) => tool.name)).toEqual([]);
    expect(tools.find((tool) => tool.name === "task_start")?.title).toBe("Start a task");
  });

  test("a tmb tool and a code-graph tool answer a call", async () => {
    const created = (await client.callTool({ name: "issue_create", arguments: { title: "Over stdio" } })) as ToolResult;
    expect(created.isError).toBeUndefined();
    expect(JSON.parse(created.content[0]!.text)).toHaveProperty("id");
    const found = (await client.callTool({ name: "code_graph_find", arguments: { query: "applyDiscount" } })) as ToolResult;
    expect(found.isError).toBeUndefined();
    expect(found.content[0]!.text).toContain("src/price.ts");
  });

  test("a known tool's refusal is an isError result", async () => {
    const refused = (await client.callTool({ name: "issue_get", arguments: { id: "#999999" } })) as ToolResult;
    expect(refused.isError).toBe(true);
    const badRole = (await client.callTool({ name: "issue_list", arguments: { role: 7 } })) as ToolResult;
    expect(badRole.isError).toBe(true);
  });

  test("an unknown tool name is JSON-RPC error -32602", async () => {
    await expect(client.callTool({ name: "no_such_tool", arguments: {} })).rejects.toMatchObject({ code: -32602, message: expect.stringContaining("Unknown tool: no_such_tool") });
  });
});
