// tmb without code-graph: the stand-ins graph/index.ts exports throw the reason from every function and
// class, and keep the constants tmb's own code reads as it loads, each the package's own value. The tool
// server starts, lists and answers tmb's tools, and answers every code-graph tool with the reason, for
// no copy and for a copy with no addon.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as builtInMain from "@trustmybot/code-graph";
import * as builtInMcp from "@trustmybot/code-graph/mcp";
import * as graph from "../../../../src/engine/graph/index.ts";
import { CodeGraphUnavailableError, UNAVAILABLE_CONSTANTS, unavailableCodeGraph } from "../../../../src/engine/graph/unavailable.ts";
import { tmbProcesses, type ToolResult } from "../../../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The constants with no value without code-graph: its versions. */
const VERSIONS = ["EXTRACTOR_VERSION", "GRAPH_SCHEMA_VERSION"];

describe("the stand-ins", () => {
  const { main, mcp } = unavailableCodeGraph("CODE_GRAPH_NOT_INSTALLED", "code-graph is not installed; run `tmb update` to reinstall code-graph");

  test("every function and class throws the reason, called or constructed", () => {
    expect(() => main.find({} as never, "base", "x")).toThrow("run `tmb update` to reinstall code-graph");
    expect(() => new mcp.GraphSession("/repo")).toThrow(CodeGraphUnavailableError);
    let caught: unknown = null;
    try {
      main.listAreas({} as never);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "CodeGraphUnavailableError", code: "CODE_GRAPH_NOT_INSTALLED" });
    expect(new Error("x") instanceof main.UnknownAreaError).toBe(false);
  });

  test("the constants keep their values, and code-graph's tools are none", () => {
    expect(main.TESTS_AREA).toBe("tests");
    expect(main.RESOLUTION_STRATEGIES).toEqual(["name-based", "type-based"]);
    expect(Object.keys(mcp.TOOLS)).toEqual([]);
    expect(Number.isNaN(main.GRAPH_SCHEMA_VERSION)).toBe(true);
  });

  test("each constant is the package's own value", () => {
    const builtIn: Record<string, unknown> = { ...builtInMain, ...builtInMcp };
    for (const [name, value] of Object.entries(UNAVAILABLE_CONSTANTS)) {
      if (VERSIONS.includes(name) || name === "TOOLS") continue;
      expect([name, value]).toEqual([name, builtIn[name]]);
    }
  });

  test("every constant graph/index.ts takes from code-graph has a stand-in", () => {
    const builtIn: Record<string, unknown> = { ...builtInMain, ...builtInMcp };
    const constants = Object.keys(graph).filter((name) => Object.hasOwn(builtIn, name) && typeof builtIn[name] !== "function");
    expect(constants.filter((name) => !Object.hasOwn(UNAVAILABLE_CONSTANTS, name))).toEqual([]);
  });
});

describe("the tool server without code-graph", () => {
  const processes = tmbProcesses("tmb-no-graph-");
  const clients: Client[] = [];
  afterAll(async () => {
    for (const client of clients) await client.close();
    processes.cleanup();
  });

  /**
   * A project's tool server whose TMB_CODE_GRAPH_DIR is `copy`, and its `tmb graph find` as the record
   * commands run it; the project is set up with code-graph first.
   */
  async function serverWith(copy: string): Promise<{ client: Client; find: { status: number | null; stderr: string } }> {
    const project = processes.setUpProject("true", { "src/price.ts": "export const price = 1;\n" });
    processes.env.TMB_CODE_GRAPH_DIR = copy;
    try {
      const client = await processes.connect(project);
      clients.push(client);
      return { client, find: processes.run(["graph", "find", "price"], project) };
    } finally {
      delete processes.env.TMB_CODE_GRAPH_DIR;
    }
  }

  async function expectWorksWithoutGraph({ client, find }: Awaited<ReturnType<typeof serverWith>>, fix: RegExp): Promise<void> {
    expect(find.status).not.toBe(0);
    expect(find.stderr).toMatch(new RegExp(fix.source.replace(/^\^|\$$/g, "")));
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("issue_create");
    expect(names).not.toContain("code_graph_find");
    const created = (await client.callTool({ name: "issue_create", arguments: { title: "Without the graph" } })) as ToolResult;
    expect([created.isError, created.content[0]!.text]).toEqual([undefined, expect.any(String)]);
    expect(JSON.parse(created.content[0]!.text)).toHaveProperty("id");
    for (const name of ["code_graph_find", "code_graph_area_list"]) {
      const refused = (await client.callTool({ name, arguments: { query: "price" } })) as ToolResult;
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toMatch(fix);
    }
  }

  test("with no copy where TMB_CODE_GRAPH_DIR points, tmb's tools work and code-graph's, called or run, answer with the fix", async () => {
    await expectWorksWithoutGraph(await serverWith(path.join(processes.scratch, "no-copy")), /^code-graph is not installed: .*update` to reinstall code-graph$/);
  });

  test("with a copy that has no addon, tmb's tools work and code-graph's, called or run, answer with the fix", async () => {
    const copy = path.join(processes.scratch, "no-addon");
    mkdirSync(path.join(copy, "dist", "mcp"), { recursive: true });
    writeFileSync(path.join(copy, "package.json"), JSON.stringify({ name: "@trustmybot/code-graph", version: "0.1.0-dev.17.gh50" }));
    await expectWorksWithoutGraph(await serverWith(copy), /^code-graph's native addon is not there: .*update` to reinstall code-graph$/);
  });
});
