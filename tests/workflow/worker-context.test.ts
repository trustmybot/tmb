import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ToolAnswer } from "../lib/tmb-processes.ts";
import { startWorkerContext, workerContext, workerContextProcesses, type WorkerContextMode } from "../lib/worker-context.ts";

setDefaultTimeout(30_000);

type CloseReceipt = Extract<ToolAnswer<"task_close">, { checks: unknown }>;

function runHandoff(mode: WorkerContextMode) {
  const processes = workerContextProcesses();
  try {
    const { run, scope } = startWorkerContext(processes, mode);
    const baseTree = processes.git(run.project, "rev-parse", `${run.base}^{tree}`);

    const worker = workerContext(processes, run);
    const handoff = worker.brief();
    const brief = JSON.parse(handoff) as ToolAnswer<"task_brief">;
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
      total: { calls: 10, responseBytes: report.source.responseBytes + report.tools.responseBytes },
      handoff: { calls: 1, responseBytes: Buffer.byteLength(handoff) },
      followupLookups: { calls: 0, requestBytes: 0, responseBytes: 0 },
      source: { calls: 5, responseBytes: Buffer.byteLength(legacyRoute + sources.map(({ source }) => source).join("") + testSource + shippingSource) },
      tools: { calls: 5 },
      otherTools: { calls: 4 },
      checkInvocations: { worker: 2, close: 1 },
      status: "done",
      landed: true,
      changedFiles: ["checkout.ts", "quote.ts", "shipping.ts"],
      checklist,
      acceptancePassed: true,
    });
    const landedTree = processes.git(run.project, "rev-parse", `${commit}^{tree}`);
    const { criteria, files } = brief.spec;
    return { baseTree, landedTree, acceptance: { criteria, files, checks: brief.checks, checklist }, report };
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
    expect(comparison.report.source).toEqual(baseline.report.source);
    expect(comparison.report.checkInvocations).toEqual(baseline.report.checkInvocations);
  }

  const baselineInitial = baseline.report.handoff.responseBytes;
  const scopedInitial = scoped.report.handoff.responseBytes;
  const compactInitial = compact.report.handoff.responseBytes;
  const baselineTotal = baseline.report.total.responseBytes;
  const scopedTotal = scoped.report.total.responseBytes;
  const compactTotal = compact.report.total.responseBytes;
  console.info(`Received UTF-8 payload bytes (brief / total): baseline ${baselineInitial} / ${baselineTotal}, scoped ${scopedInitial} / ${scopedTotal}, compact ${compactInitial} / ${compactTotal}.`);
  console.info(`Compact deltas (brief / total): from baseline ${compactInitial - baselineInitial} / ${compactTotal - baselineTotal}, from scoped ${compactInitial - scopedInitial} / ${compactTotal - scopedTotal}.`);
  expect(compactInitial).toBeLessThan(baselineInitial);
  expect(compactTotal).toBeLessThan(baselineTotal);
  expect(compactInitial).toBeLessThan(scopedInitial);
  expect(compactTotal).toBeLessThan(scopedTotal);
}, 90_000);
