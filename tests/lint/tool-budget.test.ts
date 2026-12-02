// Every agent pays for tmb's tool listing on every call: each tool's name, description and input
// schema, for every tool its role can reach. Each description and each role's listing fits its
// budget, so the listing does not crowd out the work (docs/architecture/MEMORY.md §4).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { defaultPermissions, type RoleName, toolsOutOfReach } from "../../src/engine/index.ts";
import { listTools } from "../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// The budgets are the decision recorded on trustmybot/tmb#420 on 2026-12-01.
/** The most characters one tool's description may hold. */
const DESCRIPTION_BUDGET = 600;
/** The most characters a role's listing may hold, counting only the tools the role can reach. */
const LISTING_BUDGET: Readonly<Record<string, number>> = { planner: 38_000, worker: 20_000, reviewer: 20_000 };

const tools = listTools();

/** A role's listing as the host receives it: each reachable tool's JSON, as `listTools()` returns it. */
function listingOf(role: RoleName): { tools: number; characters: number } {
  const outOfReach = new Set<string>(toolsOutOfReach(defaultPermissions(role)));
  const reachable = tools.filter((tool) => !outOfReach.has(tool.name));
  const characters = reachable.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, annotations: tool.annotations, inputSchema: tool.inputSchema }).length, 0);
  return { tools: reachable.length, characters };
}

describe("tool budget", () => {
  test("the check sees every tool", () => {
    expect(tools.length).toBeGreaterThan(0);
  });

  test(`every tool's description is at most ${DESCRIPTION_BUDGET} characters`, () => {
    const over = tools.filter((tool) => (tool.description ?? "").length > DESCRIPTION_BUDGET).map((tool) => `${tool.name}: ${tool.description!.length} characters`);
    expect(over).toEqual([]);
  });

  for (const [role, budget] of Object.entries(LISTING_BUDGET)) {
    test(`the ${role}'s tool listing is at most ${budget} characters`, () => {
      const listing = listingOf(role as RoleName);
      expect(listing.tools).toBeGreaterThan(0);
      if (listing.characters > budget) throw new Error(`the ${role}'s listing of ${listing.tools} tools is ${listing.characters} characters, over its ${budget}`);
    });
  }
});
