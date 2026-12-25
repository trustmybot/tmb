// Local model discovery at setup across Claude Code, Codex and Antigravity: what each host offers,
// storing picks by label or value after the stub server stops, and the role's start naming that server.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapterById } from "../../../src/adapters/index.ts";
import type { AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { hostStartPlan, onboardAnswer, onboardQuestions } from "../../../src/engine/tools/handlers/index.ts";
import { hostStartOf } from "../../../src/engine/tools/handlers/start-on.ts";
import { findLocalModels, type Question, readSettings, type Store } from "../../../src/engine/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const claudeCode = adapterById("claude-code");
const codex = adapterById("codex");
const antigravity = adapterById("antigravity");

async function startStubServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const models = [
    { id: "qwen3:8b", capabilities: ["completion", "tools"] },
    { id: "gemma:2b", capabilities: ["completion"] },
    { id: "nomic-embed-text", capabilities: ["embedding"] },
  ];
  const byId = new Map(models.map((m) => [m.id, m]));
  const server: Server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: models.map((m) => ({ id: m.id })) }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/show") {
        const { model } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string };
        const entry = byId.get(model);
        if (entry !== undefined) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ capabilities: entry.capabilities }));
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-local-onboard-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const opened = openRecord({ host_roles: { "claude-code": "planner", codex: "planner", antigravity: "planner" } }, project);
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("settings_questions and settings_answer with local models across hosts", () => {
  test("Claude Code offers the tool-capable model, names the non-tool model with its reason, omits embeddings, stores picks after the stub stops, and role start names the server", async () => {
    const stub = await startStubServer();
    const planner: Actor = { kind: "agent", role: "planner", host: claudeCode.id };
    const ctx = {
      projectDir: project,
      host: claudeCode.id,
      questionUi: claudeCode.askHuman,
      modelAdvice: claudeCode.recommendModels,
      localModels: (roleModels: ReturnType<typeof readSettings>["role_models"]) =>
        findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: stub.url }] }),
    };

    try {
      const layout = (await onboardQuestions(store, planner, {}, ctx)).ask as AskUserQuestionLayout;
      const asked = layout.cards.flatMap((card) => card.questions);
      const workerParts = asked.filter((q) => q.header.startsWith("Worker"));
      const reviewerParts = asked.filter((q) => q.header.startsWith("Review"));
      expect(workerParts.length).toBeGreaterThanOrEqual(2);
      expect(reviewerParts.length).toBeGreaterThanOrEqual(2);

      const workerLocalPart = workerParts.find((part) => part.options.some((o) => o.label === "qwen3:8b"))!;
      expect(workerLocalPart).toBeDefined();
      expect(workerLocalPart.question).toContain("gemma:2b (cannot call tools)");
      expect(workerLocalPart.question).not.toContain("nomic-embed-text");
      const allLabels = workerParts.flatMap((part) => part.options.map((o) => o.label));
      expect(allLabels).toContain("qwen3:8b");
      expect(allLabels).not.toContain("gemma:2b");
      expect(allLabels).not.toContain("nomic-embed-text");
      expect(workerLocalPart.options.find((o) => o.label === "qwen3:8b")!.description).toContain("Ollama");

      // Stop the stub server BEFORE answering.
      await stub.close();

      // Answer worker by card text + label, and reviewer by question id + value.
      const answerResult = onboardAnswer(
        store,
        planner,
        {
          answers: {
            [workerLocalPart.question]: "qwen3:8b",
            "role_model:reviewer": `qwen3:8b at ${stub.url}`,
          },
        },
        ctx,
      );
      expect(answerResult).toEqual({ stored: ["Worker model", "Review model"], unchanged: [] });
      expect(readSettings(store).role_models).toEqual({
        "claude-code": {
          worker: { model: "qwen3:8b", server: stub.url },
          reviewer: { model: "qwen3:8b", server: stub.url },
        },
      });

      // Role start then names that server.
      const start = hostStartOf(store, planner, "worker");
      expect(start).not.toBeNull();
      const startOn = start!("task_id=01TEST", project);
      expect(startOn.host).toBe("claude-code");
      expect(startOn.command).toContain("role start worker");

      // Verify hostStartPlan resolves the stored local server for a task.
      const issueId = store.createIssue(planner, { title: "test" });
      const featureId = store.createFeature(planner, { name: "feat/local", baseBranch: "main", baseCommit: "0000000000000000000000000000000000000000" });
      const taskId = store.appendTask(planner, {
        issueId,
        featureId,
        title: "test",
        state: "in_progress",
        branch: "tmb/test",
        worktree: project,
        spec: "test",
        baseCommit: "0000000000000000000000000000000000000000",
      });
      const plan = hostStartPlan(store, project, { role: "worker", prompt: `task_id=${taskId}`, host: "claude-code" });
      expect(plan.local).toEqual({ server: stub.url, model: "qwen3:8b" });
    } finally {
      await stub.close().catch(() => {});
    }
  });

  test("Codex offers Keep Codex's default (Recommended) and the tool-capable model, names the non-tool model, omits embeddings, stores after stub stops, and role start names the server", async () => {
    const stub = await startStubServer();
    const planner: Actor = { kind: "agent", role: "planner", host: codex.id };
    const ctx = {
      projectDir: project,
      host: codex.id,
      questionUi: codex.askHuman,
      modelAdvice: codex.recommendModels,
      localModels: (roleModels: ReturnType<typeof readSettings>["role_models"]) =>
        findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: stub.url }] }),
    };

    try {
      const asked = (await onboardQuestions(store, planner, {}, ctx)).ask as Question[];
      const workerQ = asked.find((q) => q.id === "role_model:worker")!;
      const reviewerQ = asked.find((q) => q.id === "role_model:reviewer")!;
      expect(workerQ).toBeDefined();
      expect(reviewerQ).toBeDefined();
      expect(workerQ.options.map((o) => ({ label: o.label, recommended: o.recommended ?? false }))).toEqual([
        { label: "Keep Codex's default", recommended: true },
        { label: "qwen3:8b", recommended: false },
      ]);
      expect(workerQ.found).toEqual(["gemma:2b (cannot call tools)"]);
      expect(JSON.stringify(workerQ)).not.toContain("nomic-embed-text");

      await stub.close();

      const res = onboardAnswer(
        store,
        planner,
        {
          answers: {
            "role_model:worker": "qwen3:8b",
            "role_model:reviewer": "Keep Codex's default",
          },
        },
        ctx,
      );
      expect(res).toEqual({ stored: ["Worker model"], unchanged: ["Review model"] });
      expect(readSettings(store).role_models).toEqual({
        codex: { worker: { model: "qwen3:8b", server: stub.url } },
      });

      const workerStart = hostStartOf(store, planner, "worker");
      expect(workerStart).not.toBeNull();
      expect(hostStartOf(store, planner, "reviewer")).toBeNull();

      const issueId = store.createIssue(planner, { title: "test" });
      const featureId = store.createFeature(planner, { name: "feat/codex-local", baseBranch: "main", baseCommit: "0000000000000000000000000000000000000000" });
      const taskId = store.appendTask(planner, {
        issueId,
        featureId,
        title: "test",
        state: "in_progress",
        branch: "tmb/codex-test",
        worktree: project,
        spec: "test",
        baseCommit: "0000000000000000000000000000000000000000",
      });
      const plan = hostStartPlan(store, project, { role: "worker", prompt: `task_id=${taskId}`, host: "codex" });
      expect(plan.local).toEqual({ server: stub.url, model: "qwen3:8b" });
    } finally {
      await stub.close().catch(() => {});
    }
  });

  test("Antigravity offers no local model and searches no local server", async () => {
    const planner: Actor = { kind: "agent", role: "planner", host: antigravity.id };
    let searches = 0;
    const ctx = {
      projectDir: project,
      host: antigravity.id,
      questionUi: antigravity.askHuman,
      modelAdvice: antigravity.recommendModels,
      localModels: async () => {
        searches++;
        return [{ name: "Ollama", url: "http://127.0.0.1:11434", models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] }];
      },
    };
    const asked = (await onboardQuestions(store, planner, {}, ctx)).ask as Question[];
    expect(searches).toBe(0);
    expect(asked.some((q) => q.id.startsWith("role_model:"))).toBe(false);
  });
});
