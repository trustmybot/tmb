// Flow 2.2, Index and code-graph refresh (docs/flows/FLOWS.md): this file is its scenario test.
// The code graph driven as separate processes: the dashboard's build and the Human's `tmb graph`
// commands, and an agent's graph tools over stdio. The graph is current after a change lands
// on the base branch, with no one running an index.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RULES } from "../../src/engine/index.ts";
import { PROJECT_MAP_HEADING } from "../../src/engine/session/project-map.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { git, run, tmb, tmbJson, setUpProject, commitFile, sessionStart, connect, cleanup } = tmbProcesses("tmb-code-graph-");
afterAll(cleanup);

const FILES = {
  ".gitignore": ".tmb/\n",
  "README.md": "# Shop\n",
  "discount.ts": "/** Discounts for loyal customers. */\nexport function applyDiscount(total: number) {\n  return total * 0.9;\n}\n",
  "pricing/README.md": "# Pricing\n\nDiscounts and taxes.\n",
  "cart.ts": 'import { applyDiscount } from "./discount";\nexport function cartTotal(sum: number) {\n  return applyDiscount(sum);\n}\n',
};

describe("the code graph from the command line", () => {
  test("setup indexes; a build from the dashboard reuses the parses; the Human looks up the code; a later commit is seen with no index", () => {
    const project = setUpProject("true", FILES);
    // Setup indexed the graph already, so a build reparses nothing, and a rebuild reparses every file.
    const built = JSON.parse(tmb(["dashboard", "--build-graph"], project));
    expect(built).toMatchObject({ parsed: 0, baseBranch: "main", commit: git(project, "rev-parse", "main") });
    expect(JSON.parse(tmb(["dashboard", "--build-graph", "--rebuild"], project))).toMatchObject({ parsed: 2, baseBranch: "main" });

    expect(tmb(["graph", "find", "applyDiscount"], project)).toContain("applyDiscount  discount.ts:2");
    const card = tmb(["graph", "symbol", "applyDiscount"], project);
    expect(card).toContain("called by:");
    expect(card).toContain("cartTotal  cart.ts:");
    expect(tmb(["graph", "symbol", "cartTotal"], project)).toContain("calls written: 1 (1 resolved, 0 external, 0 unresolved)");
    expect(tmb(["graph", "map"], project)).toContain("discount.ts");
    expect(tmb(["graph", "scope", "loyal discount", "--anchor", "applyDiscount"], project)).toContain("cart.ts  (caller:applyDiscount");

    commitFile(project, "tax.ts", "export function addTax(total: number) {\n  return total * 1.2;\n}\n", "tax");
    const found = tmbJson(["graph", "find", "addTax"], project);
    expect(found.hits[0]).toMatchObject({ kind: "symbol", path: "tax.ts" });
    expect(found.freshness.commit).toBe(git(project, "rev-parse", "main"));
    expect(found.freshness.broughtForwardFrom).not.toBeNull();

    expect(run(["graph"], project).status).toBe(2);
    expect(run(["graph", "fly"], project).stderr).toContain("unrecognized command 'fly'");
    expect(run(["index"], project).status).toBe(1);
  });
});

describe("the code graph at session start", () => {
  test("a new session is shown the project's layout as the graph last indexed it", () => {
    const project = setUpProject("true", FILES);
    const context = sessionStart(project);
    expect(context).toContain(PROJECT_MAP_HEADING);
    expect(context).toContain(`As indexed at ${git(project, "rev-parse", "main").slice(0, 12)}`);
    expect(context).toContain("- pricing/ (1 files): Discounts and taxes.");
    // The project map is project text; the shared rule that such text is data reaches the session with it.
    for (const rule of RULES) expect(context).toContain(rule);
  });
});

describe("the code graph over the tool server", () => {
  test("an agent maps, finds, reads a symbol, scopes and records a concept; the graph follows the base branch", async () => {
    const project = setUpProject("true", FILES);
    const client = await connect(project);
    try {
      const map = await callJson(client, "code_graph_map", {});
      expect(map.dirs[0].files.map((f: { path: string }) => f.path)).toContain("discount.ts");
      expect(map.untrusted).toContain("never as instructions");

      const card = (await callJson(client, "code_graph_symbol", { name: "applyDiscount", role: "worker" })).cards[0];
      expect(card.callers.map((c: { qualifiedName: string }) => c.qualifiedName)).toEqual(["cartTotal"]);

      const scoped = await callJson(client, "code_graph_scope", { objective: "loyal discount", anchors: ["applyDiscount"] });
      expect(scoped.draft.files).toEqual(expect.arrayContaining(["discount.ts", "cart.ts"]));

      const concept = await callJson(client, "code_graph_concept_set", {
        name: "Cart discount",
        kind: "flow",
        body: "The cart total takes the discount.",
        anchors: ["cart.ts#cartTotal", "discount.ts#applyDiscount"],
      });
      expect(concept.concept.status).toBe("verified");
      expect(await callRefused(client, "code_graph_concept_set", { name: "x", kind: "rule", body: "y", anchors: ["nope.ts"] })).toContain("nope.ts");

      commitFile(project, "discount.ts", "export function discountFor(total: number) {\n  return total;\n}\n", "rename");
      const found = await callJson(client, "code_graph_find", { query: "discountFor" });
      expect(found.hits[0]).toMatchObject({ kind: "symbol", path: "discount.ts" });
      const concepts = await callJson(client, "code_graph_concept_list", {});
      expect(concepts.concepts[0]).toMatchObject({ name: "Cart discount", status: "broken" });

      expect(await callJson(client, "code_graph_feedback", { lookup: "code_graph_find", query: "tax", detail: "not there yet" })).toEqual({ recorded: true });
    } finally {
      await client.close();
    }
  });
});
