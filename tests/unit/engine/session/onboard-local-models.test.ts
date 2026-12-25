// Local model discovery during onboarding: offering local models on hosts that take a local server,
// keeping them out on hosts that do not, reading answers back after the server stops, and skipping
// discovery in unattended runs or when no server answers.
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { hostStartPlan, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { hostStartOf } from "../../../../src/engine/tools/handlers/start-on.ts";
import { findLocalModels, type FoundLocalServer, HOST_DEFAULT_MODEL, MAX_LOCAL_MODEL_OPTIONS, onboardQuestionnaire, type Question, readSettings, registerHostModels, registerHostName, registerRoleCommand, writeSetting } from "../../../../src/engine/index.ts";
import { ADVICE, context, HUMAN, PLANNER, project, setUpEachTest, store } from "./onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

async function startStubOllama(models: { id: string; capabilities?: string[] }[]): Promise<{ url: string; close: () => Promise<void> }> {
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
        if (entry?.capabilities !== undefined) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ capabilities: entry.capabilities }));
          return;
        }
        res.writeHead(404);
        res.end();
        return;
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

describe("local models in onboardQuestionnaire", () => {
  const SERVER_A = "http://127.0.0.1:11434";
  const SERVER_B = "http://127.0.0.1:1234";

  test("adds local options after hosted ones, never recommended, disambiguates duplicate names across servers, notes unknown tool support, and lists excluded models in found", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const localModels: FoundLocalServer[] = [
        {
          name: "Ollama",
          url: SERVER_A,
          models: [{ model: "qwen3:8b", toolsKnown: true }],
          excluded: [{ model: "gemma:2b", reason: "cannot call tools" }],
        },
        {
          name: "LM Studio",
          url: SERVER_B,
          models: [
            { model: "qwen3:8b", toolsKnown: false },
            { model: "mistral-7b", toolsKnown: false },
          ],
          excluded: [],
        },
      ];
      const whole = onboardQuestionnaire(project, readSettings(store), { models: ADVICE, host: "host-local", localModels });
      const worker = whole.questions.find((q) => q.id === "role_model:worker")!;
      expect(worker.options.map((o) => ({ value: o.value, label: o.label, detail: o.detail, recommended: o.recommended ?? false }))).toEqual([
        { value: "model-a:mid", label: "Model A, mid effort", detail: "A fair pair for most work.", recommended: true },
        { value: "model-b", label: "Model B", detail: "A cheaper model for light work.", recommended: false },
        { value: "session", label: "Same as this session", detail: "The starting session's model, maybe the dearest", recommended: false },
        { value: `qwen3:8b at ${SERVER_A}`, label: "qwen3:8b (Ollama)", detail: "On this machine, through Ollama; free, slower", recommended: false },
        { value: `qwen3:8b at ${SERVER_B}`, label: "qwen3:8b (LM Studio)", detail: "On this machine, through LM Studio; tools not reported", recommended: false },
        { value: `mistral-7b at ${SERVER_B}`, label: "mistral-7b", detail: "On this machine, through LM Studio; tools not reported", recommended: false },
      ]);
      expect(worker.found).toEqual(["gemma:2b (cannot call tools)"]);
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("caps offered local options at MAX_LOCAL_MODEL_OPTIONS in server order and names overflow models in found", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const models = Array.from({ length: MAX_LOCAL_MODEL_OPTIONS + 3 }, (_, i) => ({ model: `m-${i}`, toolsKnown: true }));
      const whole = onboardQuestionnaire(project, readSettings(store), {
        host: "host-local",
        localModels: [{ name: "Ollama", url: SERVER_A, models, excluded: [] }],
      });
      const worker = whole.questions.find((q) => q.id === "role_model:worker")!;
      // 1 "Keep default" + MAX_LOCAL_MODEL_OPTIONS local options
      expect(worker.options).toHaveLength(1 + MAX_LOCAL_MODEL_OPTIONS);
      expect(worker.options.slice(1).map((o) => o.label)).toEqual(Array.from({ length: MAX_LOCAL_MODEL_OPTIONS }, (_, i) => `m-${i}`));
      expect(worker.found).toHaveLength(1);
      expect(worker.found[0]).toContain(`m-${MAX_LOCAL_MODEL_OPTIONS} at ${SERVER_A}`);
      expect(worker.found[0]).toContain(`m-${MAX_LOCAL_MODEL_OPTIONS + 2} at ${SERVER_A}`);
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("asks on a host without ModelAdvice when local models are found, with keep-default first and recommended, and never on a host that takes no local server", () => {
    registerHostModels("host-no-advice", { takesServer: true });
    registerHostName("host-no-advice", "HostNoAdvice");
    registerHostModels("host-no-server", { takesServer: false });
    try {
      const localModels: FoundLocalServer[] = [
        { name: "Ollama", url: SERVER_A, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] },
      ];
      const asked = onboardQuestionnaire(project, readSettings(store), { host: "host-no-advice", localModels }).questions.filter((q) => q.id.startsWith("role_model:"));
      expect(asked.map((q) => q.id)).toEqual(["role_model:worker", "role_model:reviewer"]);
      expect(asked[0]!.options[0]).toMatchObject({ value: HOST_DEFAULT_MODEL, label: "Keep HostNoAdvice's default", recommended: true });
      expect(asked[0]!.options[1]).toMatchObject({ value: `qwen3:8b at ${SERVER_A}`, label: "qwen3:8b" });

      const skipped = onboardQuestionnaire(project, readSettings(store), { host: "host-no-server", localModels }).questions.filter((q) => q.id.startsWith("role_model:"));
      expect(skipped).toEqual([]);
    } finally {
      registerHostModels("host-no-advice", {});
      registerHostModels("host-no-server", {});
    }
  });
});

describe("settings_questions and settings_answer with local servers", () => {
  test("unattended runs search no local server", async () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      let calls = 0;
      const ctx = {
        ...context({ ui: false, unattended: true }),
        localModels: async () => {
          calls++;
          return [];
        },
      };
      const result = await onboardQuestions(store, PLANNER, {}, ctx);
      expect(result.ask).toEqual([]);
      expect(calls).toBe(0);
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("with no server running or a server that accepts and never answers, questions are unchanged and search ends within its limit", async () => {
    registerHostModels("host-a", { takesServer: true });
    const sockets: Socket[] = [];
    const silent = createTcpServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const silentPort = (silent.address() as { port: number }).port;
    try {
      const baseline = (await onboardQuestions(store, PLANNER, {}, { ...context({ ui: false }), modelAdvice: ADVICE })).ask as Question[];
      const started = Date.now();
      const withSilent = (
        await onboardQuestions(store, PLANNER, {}, {
          ...context({ ui: false }),
          modelAdvice: ADVICE,
          localModels: (roleModels) =>
            findLocalModels({
              roleModels,
              candidates: [{ name: "Silent", url: `http://127.0.0.1:${silentPort}` }],
              timeoutMs: 150,
            }),
        })
      ).ask as Question[];
      expect(Date.now() - started).toBeLessThan(800);
      expect(withSilent).toEqual(baseline);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
      registerHostModels("host-a", {});
    }
  });

  test("answering by label or value works after the stub server has stopped, keep-default stores nothing, and role start names that server", async () => {
    registerHostModels("host-a", { takesServer: true });
    registerHostName("host-a", "HostA");
    registerRoleCommand("host-a", (role, prompt) => ({ argv: ["host-a", role.model ?? "", role.server ?? ""], stdin: prompt }));
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner" });
    const stub = await startStubOllama([
      { id: "qwen3:8b", capabilities: ["completion", "tools"] },
      { id: "gemma:2b", capabilities: ["completion"] },
      { id: "nomic-embed-text", capabilities: ["embedding"] },
    ]);
    try {
      const ctx = {
        ...context({ ui: false }),
        localModels: (roleModels: ReturnType<typeof readSettings>["role_models"]) =>
          findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: stub.url }] }),
      };
      const asked = (await onboardQuestions(store, PLANNER, {}, ctx)).ask as Question[];
      const workerQ = asked.find((q) => q.id === "role_model:worker")!;
      const reviewerQ = asked.find((q) => q.id === "role_model:reviewer")!;
      expect(workerQ.options.map((o) => o.label)).toEqual(["Keep HostA's default", "qwen3:8b"]);
      expect(workerQ.found).toEqual(["gemma:2b (cannot call tools)"]);
      expect(reviewerQ.found).toEqual(["gemma:2b (cannot call tools)"]);
      expect(JSON.stringify(workerQ)).not.toContain("nomic-embed-text");

      // Stop the stub server BEFORE answering.
      await stub.close();

      // Answer worker by label and reviewer with Keep HostA's default.
      const res1 = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "qwen3:8b", "role_model:reviewer": "Keep HostA's default" } }, ctx);
      expect(res1).toEqual({ stored: ["Worker model"], unchanged: ["Review model"] });
      expect(readSettings(store).role_models).toEqual({
        "host-a": { worker: { model: "qwen3:8b", server: stub.url } },
      });

      // Role start names that server for worker, and returns null (subagent) for reviewer.
      const hostPlanner = { ...PLANNER, host: "host-a" };
      const workerStart = hostStartOf(store, hostPlanner, "worker");
      expect(workerStart).not.toBeNull();
      expect(workerStart!("task_id=01TEST", project).command).toContain("role start worker");
      expect(hostStartOf(store, hostPlanner, "reviewer")).toBeNull();

      const issueId = store.createIssue(PLANNER, { title: "local-start" });
      const featureId = store.createFeature(PLANNER, { name: "feat/local-start", baseBranch: "trunk", baseCommit: "0000000000000000000000000000000000000000" });
      const taskId = store.appendTask(PLANNER, {
        issueId,
        featureId,
        title: "local-start",
        state: "in_progress",
        branch: "tmb/local-start",
        worktree: project,
        spec: "test",
        baseCommit: "0000000000000000000000000000000000000000",
      });
      const plan = hostStartPlan(store, project, { role: "worker", prompt: `task_id=${taskId}`, host: "host-a" });
      expect(plan.local).toEqual({ server: stub.url, model: "qwen3:8b" });

      // Answer reviewer by value after stub is gone.
      const res2 = onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": `qwen3:8b at ${stub.url}` } }, ctx);
      expect(res2).toEqual({ stored: ["Review model"], unchanged: [] });
      expect(readSettings(store).role_models).toEqual({
        "host-a": {
          worker: { model: "qwen3:8b", server: stub.url },
          reviewer: { model: "qwen3:8b", server: stub.url },
        },
      });
    } finally {
      await stub.close().catch(() => {});
      registerHostModels("host-a", {});
    }
  });

  test("host with hosted advice and card UI offers local model after hosted ones and stores by label after stub stops", async () => {
    registerHostModels("host-a", { takesServer: true });
    const stub = await startStubOllama([
      { id: "qwen3:8b", capabilities: ["completion", "tools"] },
      { id: "gemma:2b", capabilities: ["completion"] },
      { id: "nomic-embed-text", capabilities: ["embedding"] },
    ]);
    try {
      const ctx = {
        ...context({ ui: true }),
        modelAdvice: ADVICE,
        localModels: (roleModels: ReturnType<typeof readSettings>["role_models"]) =>
          findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: stub.url }] }),
      };
      const layout = (await onboardQuestions(store, PLANNER, {}, ctx)).ask as { cards: { questions: { header: string; question: string; options: { label: string }[] }[] }[] };
      const workerCard = layout.cards.flatMap((c) => c.questions).find((q) => q.header === "Worker model")!;
      expect(workerCard.options.map((o) => o.label)).toContain("qwen3:8b");
      expect(workerCard.options.map((o) => o.label)).not.toContain("gemma:2b");
      expect(workerCard.options.map((o) => o.label)).not.toContain("nomic-embed-text");

      await stub.close();

      const res = onboardAnswer(store, PLANNER, { answers: { [workerCard.question]: "qwen3:8b" } }, ctx);
      expect(res).toEqual({ stored: ["Worker model"], unchanged: [] });
      expect(readSettings(store).role_models).toEqual({
        "host-a": { worker: { model: "qwen3:8b", server: stub.url } },
      });
    } finally {
      await stub.close().catch(() => {});
      registerHostModels("host-a", {});
    }
  });

  test("host that takes no local server searches nothing and offers no local model", async () => {
    registerHostModels("host-no-srv", { takesServer: false });
    try {
      let searches = 0;
      const ctx = {
        ...context({ ui: false }),
        host: "host-no-srv",
        localModels: async () => {
          searches++;
          return [{ name: "Ollama", url: "http://127.0.0.1:11434", models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] }];
        },
      };
      const asked = (await onboardQuestions(store, PLANNER, {}, ctx)).ask as Question[];
      expect(searches).toBe(0);
      expect(asked.some((q) => q.id.startsWith("role_model:"))).toBe(false);
    } finally {
      registerHostModels("host-no-srv", {});
    }
  });

  test("marks a stored local model as stored without duplicating it when the server lists it again", () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      const server = "http://127.0.0.1:11434";
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "qwen3:8b", server } } });
      const whole = onboardQuestionnaire(project, readSettings(store), {
        models: ADVICE,
        host: "host-a",
        localModels: [{ name: "Ollama", url: server, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] }],
      });
      const worker = whole.questions.find((q) => q.id === "role_model:worker")!;
      const matching = worker.options.filter((o) => o.value === `qwen3:8b at ${server}`);
      expect(matching).toHaveLength(1);
      expect(matching[0]).toMatchObject({ label: "qwen3:8b", stored: true });
      expect(worker.options[0]).toBe(matching[0]);
    } finally {
      registerHostModels("host-a", {});
    }
  });
});
