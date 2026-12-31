import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ImpactAnswer } from "@trustmybot/code-graph";
import type { SymbolCard } from "../../src/engine/index.ts";
import type { GraphAnswer } from "../../src/engine/tools/handlers/graph-view.ts";
import type { ToolAnswer } from "../lib/tmb-processes.ts";
import { startWorkerContext, workerContext, workerContextProcesses, type WorkerContextMode } from "../lib/worker-context.ts";

setDefaultTimeout(30_000);

type WorkerBrief = Extract<ToolAnswer<"task_brief">, { spec: unknown }>;
type CloseReceipt = Extract<ToolAnswer<"task_close">, { checks: unknown }>;
type ShippingSymbol = Pick<SymbolCard["symbol"], "qualifiedName" | "kind" | "path" | "signature">;
type GraphDiff = {
  base: { commit: string };
  candidate: { commit: string };
  added: { items: ShippingSymbol[] };
  removed: { items: { symbol: ShippingSymbol }[] };
};

function runHandoff(mode: WorkerContextMode) {
  const processes = workerContextProcesses();
  try {
    const { run, scope } = startWorkerContext(processes, mode);
    const baseTree = processes.git(run.project, "rev-parse", `${run.base}^{tree}`);

    const worker = workerContext(processes, run);
    const handoff = worker.brief();
    const brief = JSON.parse(handoff) as WorkerBrief;
    expect(brief).toMatchObject({ id: run.id, projectFolder: run.worktree, state: "in_progress", checks: ["bun test ./shipping.test.ts"] });
    const legacyHint = "The legacyQuote route is assembled from legacy-quote.json.";
    expect(scope.freshness.commit).toBe(run.base);
    expect(scope.draft.files).toEqual(expect.arrayContaining(["shipping.ts", "checkout.ts", "quote.ts"]));
    expect(scope.unresolvedAnchors).toEqual(["legacyQuote"]);
    if (mode !== "baseline") {
      expect(brief).toMatchObject({
        scopeEvidenceStatus: "current",
        spec: { scopeEvidence: { base: run.base, source: "code_graph_scope", anchors: ["shippingFeeCents"], gaps: [legacyHint] } },
      });
    } else {
      expect(brief.spec).not.toHaveProperty("scopeEvidence");
      expect(brief.spec.intent).toContain("Update shippingFeeCents.");
      expect(brief.spec.intent).toContain(legacyHint);
    }
    const legacyRoute = worker.read("legacy-quote.json");
    expect(JSON.parse(legacyRoute)).toEqual({ prefix: "legacy", suffix: "Quote", exportName: "quoteTotal" });
    expect(() => worker.verify()).toThrow("applies the €50.00 free-shipping cutoff");

    const sources = ["checkout.ts", "quote.ts"].map((file) => ({ file, source: worker.read(file) }));
    const testSource = worker.read("shipping.test.ts");
    const shippingSource = worker.read("shipping.ts");
    expect(shippingSource).toContain("shippingFeeCents = 500");
    writeFileSync(path.join(run.worktree, "shipping.ts"), "export function shippingFeeCents(subtotal: number) {\n  return subtotal >= 5000 ? 0 : 500;\n}\n");
    for (const { file, source } of sources) {
      writeFileSync(path.join(run.worktree, file), source.replace("subtotal + shippingFeeCents", "subtotal + shippingFeeCents(subtotal)"));
    }
    expect(worker.verify()).toContain("3 pass");
    const commit = worker.commit("🐛 fix(shipping): waive fee on qualifying orders");
    const diffText = worker.graph("code_graph_diff", {});
    const symbolText = worker.graph("code_graph_symbol", { name: "shippingFeeCents" });
    // The legacy route reaches the policy indirectly through quoteTotal.
    const impactText = worker.graph("code_graph_impact", { name: "shippingFeeCents" });
    const diff = JSON.parse(diffText) as GraphAnswer<GraphDiff>;
    const symbol = JSON.parse(symbolText) as GraphAnswer<{ cards: SymbolCard[] }>;
    const impact = JSON.parse(impactText) as GraphAnswer<ImpactAnswer>;
    const freshness = [diff.freshness, symbol.freshness, impact.freshness];
    for (const reading of freshness) {
      expect(reading).toMatchObject({ task: { id: run.id, commit } });
    }
    expect(diff).toMatchObject({ base: { commit: run.base }, candidate: { commit } });
    expect(diff.added.items).toBeArray();
    expect(diff.removed.items).toBeArray();
    expect(symbol.cards).toBeArray();
    const incomplete = freshness.some(({ warning, resolution, statementsNotRead, newerReader }) =>
      Boolean(warning || resolution.note || statementsNotRead || newerReader),
    );
    const fallbackSources = [worker.read("legacy-quote.json"), worker.read("shipping.test.ts")];
    expect(fallbackSources[0]).toBe(legacyRoute);
    expect(fallbackSources[1]).toBe(testSource);
    expect(fallbackSources[1]).toContain('quotes[route.exportName as keyof typeof quotes]');
    expect(fallbackSources[1]).toContain('[route.prefix + route.suffix]: configuredQuote');
    if (incomplete) {
      const policy = worker.read("shipping.ts");
      const callers = sources.map(({ file }) => worker.read(file));
      expect(policy).toContain("export function shippingFeeCents(subtotal: number)");
      for (const caller of callers) {
        expect(caller).toContain("subtotal + shippingFeeCents(subtotal)");
      }
      fallbackSources.push(policy, ...callers);
    } else {
      const definition = { qualifiedName: "shippingFeeCents", path: "shipping.ts" };
      expect(diff.added.items).toContainEqual(expect.objectContaining({
        ...definition, kind: "function", signature: "function shippingFeeCents(subtotal: number)",
      }));
      expect(diff.removed.items).toContainEqual(expect.objectContaining({
        symbol: expect.objectContaining({ ...definition, kind: "global_variable" }),
      }));
      const callers = sources.map(({ file: caller }) => expect.objectContaining({ path: caller }));
      expect(symbol.cards).toContainEqual(expect.objectContaining({
        symbol: expect.objectContaining({ ...definition, kind: "function" }),
        callers: expect.arrayContaining(callers),
        importers: expect.arrayContaining(callers),
        tests: expect.arrayContaining(["shipping.test.ts"]),
        unresolved: expect.objectContaining({ count: 0 }),
      }));
      expect(impact).toMatchObject({
        symbol: expect.objectContaining(definition),
        callers: expect.arrayContaining(callers),
        tests: expect.arrayContaining([expect.objectContaining({ test: "shipping.test.ts" })]),
      });
    }
    const graphBytes = Buffer.byteLength(diffText + symbolText + impactText);
    const checklist = [
      { item: 1, done: true, note: "The boundary tests pass for checkout, quote and the configured legacy route." },
      { item: 2, done: true, note: "Both callers use shippingFeeCents and shipping.test.ts passed." },
    ];
    const closed = JSON.parse(worker.close(checklist)) as CloseReceipt;
    expect(closed).toMatchObject({
      brief: { id: run.id, state: "done", commitSha: commit, spec: { checklist } },
      checkRunId: expect.any(String),
      checks: [{ command: "bun test ./shipping.test.ts", status: "passed" }],
      outsideSpec: [],
      cleanupProblems: [],
      fold: { from: run.base, to: commit, rebased: false },
    });
    expect(existsSync(run.worktree)).toBe(false);
    expect(processes.git(run.project, "rev-parse", "main")).toBe(run.base);
    const report = worker.report();
    expect(report).toMatchObject({
      total: { calls: 13 + fallbackSources.length, responseBytes: report.source.responseBytes + report.tools.responseBytes },
      handoff: { calls: 1, responseBytes: Buffer.byteLength(handoff) },
      followupLookups: { calls: 3, responseBytes: graphBytes },
      graphLookups: { calls: 3, responseBytes: graphBytes },
      source: {
        calls: 5 + fallbackSources.length,
        responseBytes: Buffer.byteLength(
          legacyRoute + sources.map(({ source }) => source).join("") + testSource + shippingSource + fallbackSources.join(""),
        ),
      },
      tools: { calls: 8 },
      otherTools: { calls: 4 },
      checkInvocations: { worker: 2, close: 1 },
      status: "done",
      landed: true,
      changedFiles: ["checkout.ts", "quote.ts", "shipping.ts"],
      checklist,
      acceptancePassed: true,
    });
    expect(report.graphLookups.requestBytes).toBe(
      Buffer.byteLength(JSON.stringify({ name: "code_graph_diff", arguments: { task_id: run.id, role: "worker" } })) +
      Buffer.byteLength(JSON.stringify({ name: "code_graph_symbol", arguments: { name: "shippingFeeCents", task_id: run.id, role: "worker" } })) +
      Buffer.byteLength(JSON.stringify({ name: "code_graph_impact", arguments: { name: "shippingFeeCents", task_id: run.id, role: "worker" } })),
    );
    expect(report.total.requestBytes).toBe(report.source.requestBytes + report.tools.requestBytes);
    const landedTree = processes.git(run.project, "rev-parse", `${commit}^{tree}`);
    const { criteria, files } = brief.spec;
    return { baseTree, landedTree, acceptance: { criteria, files, checks: brief.checks, checklist }, report, incomplete };
  } finally {
    processes.cleanup();
  }
}

test("matched Worker handoffs cover the graph gap and compact replies reduce received bytes", () => {
  const baseline = runHandoff("baseline");
  const scoped = runHandoff("scoped");
  const compact = runHandoff("compact");

  for (const comparison of [scoped, compact]) {
    expect(comparison.baseTree).toBe(baseline.baseTree);
    expect(comparison.landedTree).toBe(baseline.landedTree);
    expect(comparison.acceptance).toEqual(baseline.acceptance);
    expect(comparison.incomplete).toBe(baseline.incomplete);
    expect(comparison.report.source).toEqual(baseline.report.source);
    expect(comparison.report.checkInvocations).toEqual(baseline.report.checkInvocations);
  }

  const baselineInitial = baseline.report.handoff.responseBytes;
  const scopedInitial = scoped.report.handoff.responseBytes;
  const compactInitial = compact.report.handoff.responseBytes;
  const baselineTotal = baseline.report.total.responseBytes;
  const scopedTotal = scoped.report.total.responseBytes;
  const compactTotal = compact.report.total.responseBytes;
  for (const [mode, comparison] of Object.entries({ baseline, scoped, compact })) {
    const { handoff, graphLookups, total } = comparison.report;
    console.info(`${mode} UTF-8 bytes (request / response): brief ${handoff.requestBytes} / ${handoff.responseBytes}, Step 7 graph ${graphLookups.requestBytes} / ${graphLookups.responseBytes}, total ${total.requestBytes} / ${total.responseBytes}.`);
  }
  console.info(baseline.incomplete
    ? "Graph reported incomplete coverage. Source verified the policy, callers and configured legacy route."
    : "Graph covered the policy and direct callers. Source verified the configured legacy route.");
  console.info(`Compact deltas (brief / total): from baseline ${compactInitial - baselineInitial} / ${compactTotal - baselineTotal}, from scoped ${compactInitial - scopedInitial} / ${compactTotal - scopedTotal}.`);
  expect(compactInitial).toBeLessThan(baselineInitial);
  expect(compactTotal).toBeLessThan(baselineTotal);
  expect(compactInitial).toBeLessThan(scopedInitial);
  expect(compactTotal).toBeLessThan(scopedTotal);
}, 90_000);
