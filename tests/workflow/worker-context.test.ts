import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TaskBrief, TaskCloseResult } from "../../src/engine/index.ts";
import { startWorkerContext, workerContext, workerContextProcesses, type WorkerContextMode } from "../lib/worker-context.ts";

setDefaultTimeout(30_000);

function runHandoff(mode: WorkerContextMode) {
  const processes = workerContextProcesses();
  try {
    const { run, scope } = startWorkerContext(processes, mode);
    const baseTree = processes.git(run.project, "rev-parse", `${run.base}^{tree}`);

    const worker = workerContext(processes, run);
    const handoff = worker.brief();
    const brief = JSON.parse(handoff) as TaskBrief;
    expect(brief).toMatchObject({ id: run.id, projectFolder: run.worktree, state: "in_progress" });
    const legacyHint = "The legacyQuote route is assembled from legacy-quote.json.";
    if (mode === "scoped") {
      expect(scope?.freshness.commit).toBe(run.base);
      expect(scope?.draft.files).toEqual(expect.arrayContaining(["shipping.ts", "checkout.ts", "quote.ts"]));
      expect(scope?.unresolvedAnchors).toEqual(["legacyQuote"]);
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
    const closed = JSON.parse(worker.close(checklist)) as TaskCloseResult;
    expect(closed).toMatchObject({
      brief: { state: "done", commitSha: commit, spec: { checklist } },
      checks: [{ command: "bun test ./shipping.test.ts", status: "passed" }],
      outsideSpec: [],
      cleanupProblems: [],
      fold: { from: run.base, to: commit, rebased: false },
    });
    expect(existsSync(run.worktree)).toBe(false);
    expect(processes.git(run.project, "rev-parse", "main")).toBe(run.base);
    const report = worker.report();
    expect(report).toMatchObject({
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

test("matched baseline and scoped Worker handoffs handle the legacy graph gap and land the same checked change", () => {
  const baseline = runHandoff("baseline");
  const scoped = runHandoff("scoped");

  expect(scoped.baseTree).toBe(baseline.baseTree);
  expect(scoped.landedTree).toBe(baseline.landedTree);
  expect(scoped.acceptance).toEqual(baseline.acceptance);
  expect(scoped.report.source).toEqual(baseline.report.source);
  expect(scoped.report.checkInvocations).toEqual(baseline.report.checkInvocations);

  console.info("Worker handoff comparison (UTF-8 payload bytes, requests and responses)", {
    baseline: baseline.report,
    scoped: scoped.report,
  });
  const handoffDelta = scoped.report.handoff.responseBytes - baseline.report.handoff.responseBytes;
  console.info(`Scoped minus baseline brief response bytes: ${handoffDelta}. The scoped brief carries graph provenance and freshness. Both modes needed the same source reads and checks.`);
});
