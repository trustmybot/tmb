// What a graph marks outdated, read the same way by the session start and `tmb index`.
import { expect, setDefaultTimeout, test } from "bun:test";
import { knowledgeFlags } from "../../../../src/engine/session/knowledge-renewal.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, gitRepo } from "../../../lib/project.ts";
import { openRecord, runTool } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

test("the marks are the broken areas, the areas for review and the broken concepts, and an entry that holds has none", async () => {
  const record = openRecord({ base_branch: "main" });
  try {
    gitRepo(record.dir, { ".gitignore": ".tmb/\n", "billing/pay.ts": "export function pay() {}\n", "shop/a.ts": "export function a() {}\n" });
    await buildFirstGraph(record.dir, record.store);
    const call = (name: string, input: Record<string, unknown>) => runTool(name, record.store, { kind: "agent", role: "planner", host: "test" }, input, { projectDir: record.dir });
    await call("code_graph_area_set", { name: "billing", purpose: "Payments.", include: ["billing/**"] });
    await call("code_graph_area_set", { name: "shop", purpose: "The shop.", include: ["shop/**"] });
    await call("code_graph_concept_set", { name: "Pay rule", kind: "rule", body: "Pays.", anchors: ["billing/pay.ts#pay"] });
    await call("code_graph_concept_set", { name: "Shop rule", kind: "rule", body: "Shops.", anchors: ["shop/a.ts#a"] });
    git(record.dir, "rm", "-q", "-r", "billing");
    commitFiles(record.dir, { "shop/b.ts": "export const b = 1;\n" });
    await buildFirstGraph(record.dir, record.store);
    const db = record.openGraph();
    expect(knowledgeFlags(db)).toEqual({ areas: { unplaced: 1, broken: ["billing"], review: ["shop"] }, brokenConcepts: ["Pay rule"] });
    db.close();
  } finally {
    record.close();
  }
});
