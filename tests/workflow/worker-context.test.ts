import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TaskBrief, TaskCloseResult } from "../../src/engine/index.ts";
import { startWorkerContext, workerContext, workerContextProcesses } from "../lib/worker-context.ts";

setDefaultTimeout(30_000);

test("a concise worker task handles an unresolved graph anchor and records a verified close", () => {
  const processes = workerContextProcesses();
  try {
    const { run, scope } = startWorkerContext(processes, "baseline");
    expect(scope.freshness.commit).toBe(run.base);
    expect(scope.draft.files).toEqual(expect.arrayContaining(["shipping.ts", "checkout.ts", "quote.ts"]));
    expect(scope.unresolvedAnchors).toEqual(["legacyQuote"]);

    const worker = workerContext(processes, run);
    const handoff = worker.brief();
    const brief = JSON.parse(handoff) as TaskBrief;
    expect(brief).toMatchObject({ id: run.id, projectFolder: run.worktree, state: "in_progress" });
    expect(brief.spec).not.toHaveProperty("scopeEvidence");
    const lookup = worker.graph("code_graph_symbol", { name: "shippingFeeCents" });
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
    expect(worker.report()).toMatchObject({
      handoff: { calls: 1, responseBytes: Buffer.byteLength(handoff) },
      followupLookups: { calls: 1, responseBytes: Buffer.byteLength(lookup) },
      source: { calls: 5, responseBytes: Buffer.byteLength(legacyRoute + sources.map(({ source }) => source).join("") + testSource + shippingSource) },
      tools: { calls: 6 },
      checkInvocations: { worker: 2, close: 1 },
      status: "done",
      landed: true,
      changedFiles: ["checkout.ts", "quote.ts", "shipping.ts"],
      checklist,
      acceptancePassed: true,
    });
  } finally {
    processes.cleanup();
  }
});
