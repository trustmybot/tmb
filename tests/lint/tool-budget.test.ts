// Every agent pays at session start for what tmb's tool server sends up front. A host that defers
// tools, as Claude Code does by default, loads only each tool's name and the server's instructions,
// plus the full definition of each tool marked to always load; the rest load on a tool search
// (code.claude.com/docs/en/mcp, "Scale with MCP tool search"). Each role's session-start cost and
// each description fit their budgets, so the listing does not crowd out the work
// (docs/architecture/MEMORY.md §4).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Tool } from "@modelcontextprotocol/server";
import { defaultPermissions, localRoleInstruction, localRoleTools, plannerRole, type RoleName, TOOL_CALL, toolsByToolCall, toolsOutOfReach } from "../../src/engine/index.ts";
import { isOperationName } from "../../src/engine/tools/handlers/index.ts";
import { ALWAYS_LOAD_KEY, listTools, SERVER_INSTRUCTIONS } from "../../src/engine/tools/server.ts";
import { sessionStartDefinition, unrunHooksInstructions } from "../../src/engine/tools/session-start.ts";
import { toolCallDefinition } from "../../src/engine/tools/tool-call.ts";

setDefaultTimeout(30_000);

// The description cap is the decision recorded on trustmybot/tmb#420 on 2026-12-01; the
// session-start budgets replace its full-listing budgets (decision 01M91PPTH7Y8YE0NW6Z51Y8PMM).
/** The most characters one of tmb's own tools' descriptions may hold. */
const DESCRIPTION_BUDGET = 600;
/**
 * The most characters a description of a code-graph tool may hold as tmb serves it, any sentence
 * added when it is listed included. The longest, code_graph_dead's, is 1508: its own 1434 and the 74
 * of the next-step sentence code-graph's listing adds; tmb adds none to it (code-graph 0.1.0-dev.41.gh114).
 */
const CODE_GRAPH_DESCRIPTION_BUDGET = 1508;
/** The most characters a role may load at session start, counting only the tools the role can reach. */
const SESSION_START_BUDGET: Readonly<Record<string, number>> = { planner: 8_000, worker: 4_000, reviewer: 4_000 };
/** The most tools pinned to load up front; Anthropic advises keeping 3–5 most-used tools non-deferred. */
const PIN_LIMIT = 5;
/** The most characters the instructions may hold where the host does not run tmb's hooks: Codex gives its current models about 300. */
const UNRUN_HOOKS_INSTRUCTIONS_BUDGET = 280;
/** The host's upfront cut on server instructions. */
const INSTRUCTIONS_BUDGET = 4_096;
const tools = listTools();
/** The server's instructions; none counts as zero. */
const instructions = SERVER_INSTRUCTIONS ?? "";

function isPinned(tool: Tool): boolean {
  return tool._meta?.[ALWAYS_LOAD_KEY] === true;
}

/** What a role loads at session start: each reachable tool's name, the instructions, and each reachable pinned tool's JSON. */
function sessionStartOf(role: RoleName): { tools: number; pinned: number; characters: number } {
  const outOfReach = new Set<string>(toolsOutOfReach(defaultPermissions(role)));
  const reachable = tools.filter((tool) => !outOfReach.has(tool.name));
  const pinned = reachable.filter(isPinned);
  const names = reachable.reduce((sum, tool) => sum + tool.name.length, 0);
  const definitions = pinned.reduce(
    (sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, annotations: tool.annotations, inputSchema: tool.inputSchema, _meta: tool._meta }).length,
    0,
  );
  return { tools: reachable.length, pinned: pinned.length, characters: names + instructions.length + definitions };
}

/** The most characters a local planner's tool definitions, role text and instruction may hold (trustmybot/tmb#1117). */
const LOCAL_PLANNER_BUDGET = 45_000;
/** The most of them that tool_call and the names it reaches may take (trustmybot/tmb#1123). */
const TOOL_CALL_GROWTH_BUDGET = 4_000;

describe("tool budget", () => {
  test("the check sees every tool", () => {
    expect(tools.length).toBeGreaterThan(0);
  });

  test(`every tmb tool's description is at most ${DESCRIPTION_BUDGET} characters, and every code-graph tool's at most ${CODE_GRAPH_DESCRIPTION_BUDGET}`, () => {
    const budgetOf = (tool: Tool): number => (isOperationName(tool.name) ? DESCRIPTION_BUDGET : CODE_GRAPH_DESCRIPTION_BUDGET);
    const over = tools.filter((tool) => (tool.description ?? "").length > budgetOf(tool)).map((tool) => `${tool.name}: ${tool.description!.length} characters, over ${budgetOf(tool)}`);
    expect(over).toEqual([]);
  });

  test(`at most ${PIN_LIMIT} tools load up front`, () => {
    const pinned = tools.filter(isPinned).map((tool) => tool.name);
    if (pinned.length > PIN_LIMIT) throw new Error(`${pinned.length} tools are pinned, over ${PIN_LIMIT}: ${pinned.join(", ")}`);
  });

  test(`the server's instructions are at most ${INSTRUCTIONS_BUDGET} characters`, () => {
    expect(instructions.length).toBeLessThanOrEqual(INSTRUCTIONS_BUDGET);
  });

  test(`where the host does not run tmb's hooks, the instructions are at most ${UNRUN_HOOKS_INSTRUCTIONS_BUDGET} characters, and session_start's description at most ${DESCRIPTION_BUDGET}`, () => {
    expect(unrunHooksInstructions("Codex").length).toBeLessThanOrEqual(UNRUN_HOOKS_INSTRUCTIONS_BUDGET);
    expect(sessionStartDefinition({}).description!.length).toBeLessThanOrEqual(DESCRIPTION_BUDGET);
  });

  for (const [role, budget] of Object.entries(SESSION_START_BUDGET)) {
    test(`the ${role}'s session-start load is at most ${budget} characters`, () => {
      const load = sessionStartOf(role as RoleName);
      expect(load.tools).toBeGreaterThan(0);
      if (load.characters > budget) throw new Error(`the ${role}'s session-start load (${load.tools} tool names, ${load.pinned} pinned definitions) is ${load.characters} characters, over its ${budget}`);
    });
  }

  // A host names the tools tool_call reaches either in the planner's instruction or in tool_call's description.
  for (const namesInToolCall of [false, true]) {
    test(`the local planner's first request, the names in tool_call's ${namesInToolCall ? "description" : "instruction"}, is under ${LOCAL_PLANNER_BUDGET} characters, at most ${TOOL_CALL_GROWTH_BUDGET} of them for tool_call`, () => {
      const keep = new Set(localRoleTools("planner", true)!.filter((name) => name !== TOOL_CALL));
      const plannerTools = tools.filter((tool) => keep.has(tool.name));
      expect(plannerTools).toHaveLength(keep.size);
      const names = toolsByToolCall();
      expect(names.length).toBeGreaterThan(0);
      const sizeOf = (listed: readonly Tool[]) =>
        listed.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, annotations: tool.annotations, inputSchema: tool.inputSchema, _meta: tool._meta }).length, 0);
      const hostName = (name: string) => `mcp__tmb__${name}`;
      const instruction = localRoleInstruction("planner", hostName, undefined, true, namesInToolCall ? [] : names);
      const toolCall = toolCallDefinition({ type: "string", description: "Your role; left out, the session's." }, namesInToolCall ? names : []);
      const fixed = localRoleInstruction("planner", hostName, undefined, true).replace(`, ${hostName(TOOL_CALL)}`, "");
      const growth = sizeOf([toolCall]) + instruction.length - fixed.length;
      const definitions = sizeOf([...plannerTools, toolCall]);
      const total = definitions + plannerRole.length + instruction.length;
      if (total >= LOCAL_PLANNER_BUDGET || growth > TOOL_CALL_GROWTH_BUDGET) {
        throw new Error(`local planner first-request size is ${total} characters (tools ${definitions}, role ${plannerRole.length}, instruction ${instruction.length}), ${growth} of them for tool_call; the budgets are ${LOCAL_PLANNER_BUDGET} and ${TOOL_CALL_GROWTH_BUDGET}`);
      }
    });
  }
});
