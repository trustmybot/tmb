// Local models on each role's model question: offering them on hosts that take a local server, keeping them
// out on hosts that do not, and reading the answers of an older session's card back after the server stops.
import { createServer as createHttpServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { olderSessionQuestions, type Shown } from "../../../lib/setup-questions.ts";
import { hostStartPlan, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { hostStartOf } from "../../../../src/engine/tools/handlers/start-on.ts";
import { findLocalModels, type FoundLocalServer, HOST_DEFAULT_MODEL, LOCAL_MODEL_CHOICE, MAX_EXCLUDED_NAMED, type OnboardInputs, onboardQuestionnaire, type Question, readSettings, registerHostModels, registerHostName, registerRoleCommand, writeSetting } from "../../../../src/engine/index.ts";
import { ADVICE, context, HUMAN, PLANNER, project, questionUi, setUpEachTest, store } from "../../../lib/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();
// The names are the process's own, and other files' tests expect a host with none to go by its id.
afterEach(() => registerHostName("host-a", "host-a"));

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

  const modelsOf = (inputs: OnboardInputs) => {
    const { questions } = onboardQuestionnaire(project, readSettings(store), { host: "host-local", ...inputs });
    return { worker: questions.find((q) => q.id === "role_model:worker")!, local: questions.find((q) => q.id === "local_model:worker") };
  };

  test("adds one option for a local model after the hosted ones, and a question that gives each with its server, notes unknown tool support and lists excluded models in found", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const localModels: FoundLocalServer[] = [
        { name: "Ollama", url: SERVER_A, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [{ model: "gemma:2b", reason: "cannot call tools" }] },
        { name: "LM Studio", url: SERVER_B, models: [{ model: "qwen3:8b", toolsKnown: false }, { model: "mistral-7b", toolsKnown: false }], excluded: [] },
      ];
      const { worker, local } = modelsOf({ models: ADVICE, localModels });
      expect(worker.options.map((o) => [o.value, o.label, o.recommended ?? false])).toEqual([
        ["model-a:mid", "Model A, mid effort", true],
        ["model-b", "Model B", false],
        ["session", "Same as this session", false],
        [LOCAL_MODEL_CHOICE, "A local model", false],
      ]);
      expect(worker.found).toEqual([]);
      expect(local!.question).toBe("Which local model for the worker?");
      expect(local!.options.map((o) => ({ value: o.value, label: o.label, detail: o.detail }))).toEqual([
        { value: `qwen3:8b at ${SERVER_A}`, label: `qwen3:8b at ${SERVER_A}`, detail: "On this machine, through Ollama; free, slower" },
        { value: `qwen3:8b at ${SERVER_B}`, label: `qwen3:8b at ${SERVER_B}`, detail: "On this machine, through LM Studio; tools not reported" },
        { value: `mistral-7b at ${SERVER_B}`, label: `mistral-7b at ${SERVER_B}`, detail: "On this machine, through LM Studio; tools not reported" },
      ]);
      expect(local!.found).toEqual(["gemma:2b (cannot call tools)"]);
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("gives at most four local models, the stored one first and the rest in the order found, and names the others in found", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const models = Array.from({ length: 6 }, (_, i) => ({ model: `m-${i}`, toolsKnown: true }));
      const localModels = [{ name: "Ollama", url: SERVER_A, models, excluded: [] }];
      const labels = () => modelsOf({ localModels }).local!.options.map((o) => o.label.split(" at ")[0]);
      expect(labels()).toEqual(["m-0", "m-1", "m-2", "m-3"]);
      expect(modelsOf({ localModels }).local!.found).toEqual([`more local models available as typed answers: m-4 at ${SERVER_A}, m-5 at ${SERVER_A}`]);
      for (const [model, others] of [["m-5", ["m-0", "m-1", "m-2"]], ["gone", ["m-0", "m-1", "m-2"]]] as const) {
        writeSetting(store, HUMAN, "role_models", { "host-local": { worker: { model, server: SERVER_A } } });
        expect(labels()).toEqual([model, ...others]);
        expect(modelsOf({ localModels }).local!.options[0]!.stored).toBe(true);
        expect(modelsOf({ localModels }).worker.options.map((o) => o.value)).toEqual([`${model} at ${SERVER_A}`, HOST_DEFAULT_MODEL, LOCAL_MODEL_CHOICE]);
      }
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("with no usable local model, offers none and says on the role's question what was left out", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const { worker, local } = modelsOf({ models: ADVICE, localModels: [{ name: "Ollama", url: SERVER_A, models: [], excluded: [{ model: "gemma:2b", reason: "cannot call tools" }] }] });
      expect(worker.options.map((o) => o.value)).toEqual(["model-a:mid", "model-b", "session"]);
      expect(worker.found).toEqual(["gemma:2b (cannot call tools)"]);
      expect(local).toBeUndefined();
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("names up to MAX_EXCLUDED_NAMED models left out, across servers, and counts the rest", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const foundWith = (count: number) => {
        const excluded = Array.from({ length: count }, (_, i) => ({ model: `x-${i}`, reason: "cannot call tools" }));
        const localModels: FoundLocalServer[] = [
          { name: "Ollama", url: SERVER_A, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: excluded.slice(0, 2) },
          { name: "LM Studio", url: SERVER_B, models: [], excluded: excluded.slice(2) },
        ];
        return onboardQuestionnaire(project, readSettings(store), { host: "host-local", localModels }).questions.find((q) => q.id === "local_model:worker")!.found;
      };
      const named = Array.from({ length: MAX_EXCLUDED_NAMED }, (_, i) => `x-${i} (cannot call tools)`);
      expect(foundWith(MAX_EXCLUDED_NAMED)).toEqual(named);
      expect(foundWith(MAX_EXCLUDED_NAMED + 1)).toEqual([...named, "1 more local model left out"]);
      expect(foundWith(MAX_EXCLUDED_NAMED + 95)).toEqual([...named, "95 more local models left out"]);
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("asks on a host without ModelAdvice when local models are found, with the host's default first, recommended and marked as stored, and never on a host that takes no local server", () => {
    registerHostModels("host-no-advice", { takesServer: true });
    registerHostName("host-no-advice", "HostNoAdvice");
    registerHostModels("host-no-server", { takesServer: false });
    try {
      const localModels: FoundLocalServer[] = [
        { name: "Ollama", url: SERVER_A, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] },
      ];
      const asked = onboardQuestionnaire(project, readSettings(store), { host: "host-no-advice", localModels }).questions.filter((q) => q.id.startsWith("role_model:"));
      expect(asked.map((q) => q.id)).toEqual(["role_model:worker", "role_model:reviewer"]);
      expect(asked[0]!.options[0]).toMatchObject({ value: HOST_DEFAULT_MODEL, label: "Use HostNoAdvice's default", recommended: true, stored: true });
      expect(asked[0]!.options[1]).toMatchObject({ value: LOCAL_MODEL_CHOICE });

      const skipped = onboardQuestionnaire(project, readSettings(store), { host: "host-no-server", localModels }).questions.filter((q) => q.id.startsWith("role_model:"));
      expect(skipped).toEqual([]);
    } finally {
      registerHostModels("host-no-advice", {});
      registerHostModels("host-no-server", {});
    }
  });
});

describe("the model question's hint for a typed answer", () => {
  const hintOn = (host: string) => onboardQuestionnaire(project, readSettings(store), { models: ADVICE, host }).questions.find((question) => question.id === "role_model:worker")!.other!;

  test("gives the local form on a host that takes a local server, which typed as shown stores the model, effort and server", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const form = /<model>.*<server>/.exec(hintOn("host-local"))![0];
      const server = "http://127.0.0.1:11434";
      const typed = form.replace("<model>", "phi3:medium").replace("<effort>", "high").replace("<server>", server);
      onboardAnswer(store, PLANNER, { answers: { "role_model:worker": typed } }, { ...context(), host: "host-local", modelAdvice: ADVICE });
      expect(readSettings(store).role_models?.["host-local"]?.worker).toEqual({ model: "phi3:medium", effort: "high", server });
    } finally {
      registerHostModels("host-local", {});
    }
  });

  test("stays as it was on a host that takes none", () => {
    expect(hintOn("host-a")).toBe("a model, or model:effort");
  });
});

describe("settings_answer with local servers", () => {
  test("answering by label or value works after the stub server has stopped, the host's default is no pair, and role start names that server", async () => {
    registerHostModels("host-a", { takesServer: true });
    registerRoleCommand("host-a", (role, prompt) => ({ argv: ["host-a", role.model ?? "", role.server ?? ""], stdin: prompt }));
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner" });
    const stub = await startStubOllama([
      { id: "qwen3:8b", capabilities: ["completion", "tools"] },
      { id: "gemma:2b", capabilities: ["completion"] },
      { id: "nomic-embed-text", capabilities: ["embedding"] },
    ]);
    try {
      const ctx = context({ ui: "as-given" });
      const localModels = await findLocalModels({ roleModels: null, candidates: [{ name: "Ollama", url: stub.url }] });
      const asked = olderSessionQuestions(store, project, { host: "host-a", localModels }).questions;
      const workerQ = asked.find((q) => q.id === "role_model:worker")!;
      const reviewerQ = asked.find((q) => q.id === "role_model:reviewer")!;
      expect(workerQ.options.map((o) => o.label)).toEqual(["Use host-a's default", `qwen3:8b at ${stub.url}`]);
      expect(reviewerQ.options).toEqual(workerQ.options);
      expect(JSON.stringify(workerQ)).not.toContain("nomic-embed-text");

      // Stop the stub server BEFORE answering.
      await stub.close();

      // Answer worker by label and reviewer with the host's default.
      const res1 = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": `qwen3:8b at ${stub.url}`, "role_model:reviewer": "Use host-a's default" } }, ctx);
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
      const ctx = { ...context({ ui: true }), modelAdvice: ADVICE };
      const localModels = await findLocalModels({ roleModels: null, candidates: [{ name: "Ollama", url: stub.url }] });
      const layout = questionUi.layOut(olderSessionQuestions(store, project, { models: ADVICE, host: "host-a", localModels })) as { cards: { questions: { header: string; question: string; options: { label: string }[] }[] }[] };
      const workerCard = layout.cards.flatMap((c) => c.questions).find((q) => q.header === "Worker model")!;
      expect(workerCard.options.map((o) => o.label)).toContain(`qwen3:8b at ${stub.url}`);
      expect(workerCard.options.map((o) => o.label).join()).not.toContain("gemma:2b");
      expect(workerCard.options.map((o) => o.label).join()).not.toContain("nomic-embed-text");

      await stub.close();

      const res = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": `qwen3:8b at ${stub.url}` } }, ctx);
      expect(res).toEqual({ stored: ["Worker model"], unchanged: [] });
      expect(readSettings(store).role_models).toEqual({
        "host-a": { worker: { model: "qwen3:8b", server: stub.url } },
      });
    } finally {
      await stub.close().catch(() => {});
      registerHostModels("host-a", {});
    }
  });

  test("the host's default removes a stored pair and leaves the other roles' and hosts', and changes nothing with none stored", () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      const answer = (given: string) => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": given } }, context({ ui: false }));
      expect(answer("Use host-a's default")).toEqual({ stored: [], unchanged: ["Worker model"] });
      expect(readSettings(store).role_models).toBeNull();
      const pair = { model: "qwen3:8b", server: "http://127.0.0.1:11434" };
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: pair, reviewer: pair }, "host-b": { worker: { model: "m" } } });
      expect(answer("Use host-a's default")).toEqual({ stored: ["Worker model"], unchanged: [] });
      expect(readSettings(store).role_models).toEqual({ "host-a": { reviewer: pair }, "host-b": { worker: { model: "m" } } });
      expect(answer(HOST_DEFAULT_MODEL)).toEqual({ stored: [], unchanged: ["Worker model"] });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("a model named with no server is stored with a word on naming one, unless the host offers it or knows it", () => {
    const answer = (given: string) => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": given } }, { ...context({ ui: false }), modelAdvice: ADVICE });
    try {
      registerHostModels("host-a", { takesServer: true });
      expect(answer("qwen3:8b").next).toContain("answer again with <model> at <server>");
      expect(answer("qwen3:8b")).toEqual({ stored: [], unchanged: ["Worker model"] });
      for (const known of ["Model B", "session", "qwen3:8b at http://127.0.0.1:11434"]) expect(answer(known)).toEqual({ stored: ["Worker model"], unchanged: [] });
      registerHostModels("host-a", { takesServer: true, knownModels: ["model-c"] });
      expect(answer("model-c").next).toBeUndefined();
      expect(answer("qwen3:8b").next).toContain("answer again with <model> at <server>");
      expect(readSettings(store).role_models?.["host-a"]?.worker).toEqual({ model: "qwen3:8b" });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("marks a stored local model as stored once, also when its server is found under its other loopback name", () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      for (const server of ["http://127.0.0.1:11434", "http://localhost:11434"]) {
        writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "qwen3:8b", server } } });
        const localModels = [{ name: "Ollama", url: "http://127.0.0.1:11434", models: [{ model: "a:1b", toolsKnown: true }, { model: "qwen3:8b", toolsKnown: true }], excluded: [] }];
        const { questions } = onboardQuestionnaire(project, readSettings(store), { models: ADVICE, host: "host-a", localModels });
        const local = questions.find((q) => q.id === "local_model:worker")!;
        expect(local.options.map((o) => [o.value, o.stored ?? false])).toEqual([[`qwen3:8b at ${server}`, true], ["a:1b at http://127.0.0.1:11434", false]]);
        expect(questions.find((q) => q.id === "role_model:worker")!.options.map((o) => [o.value, o.stored ?? false])).toEqual([[`qwen3:8b at ${server}`, true], ["model-a:mid", false], ["model-b", false], ["session", false], [LOCAL_MODEL_CHOICE, false]]);
      }
    } finally {
      registerHostModels("host-a", {});
    }
  });
});

describe("the models asked for by id", () => {
  const SERVER = "http://127.0.0.1:11434";
  const IDS = ["role_model:worker", "role_model:reviewer"];
  const LOCAL_IDS = ["local_model:worker", "local_model:reviewer"];
  const found = (...models: string[]): FoundLocalServer[] => [{ name: "Ollama", url: SERVER, models: models.map((model) => ({ model, toolsKnown: true })), excluded: [] }];
  let searches = 0;
  const on = (servers: FoundLocalServer[] = found("m-0", "m-1", "m-2", "m-3", "m-4")) => ({ ...context({ ui: "as-given" }), modelAdvice: ADVICE, localModels: async () => (searches++, servers) });
  const asked = async (ask: string[], using = on()) => ((await onboardQuestions(store, PLANNER, { ask }, using)).ask as Shown<Question[]>).flatMap(({ group, show }) => show.map((question) => ({ group, ...question })));
  const answered = (answers: Record<string, string>) => onboardAnswer(store, PLANNER, { answers }, on());

  beforeEach(() => {
    searches = 0;
    registerHostModels("host-a", { takesServer: true });
  });
  afterEach(() => registerHostModels("host-a", {}));

  test("are a question a role of at most four options, the stored pair first and a local model last, what does not fit typed; a plain call lists none", async () => {
    expect(JSON.stringify((await onboardQuestions(store, PLANNER, {}, on())).may_ask)).not.toContain("model");
    expect(searches).toBe(0);
    writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "own" } } });
    const [worker, reviewer] = await asked(IDS);
    expect(searches).toBe(1);
    expect(worker!.group).toBe("models");
    expect(worker!.options.map(({ value }) => value)).toEqual(["own", "model-a:mid", "model-b", LOCAL_MODEL_CHOICE]);
    expect(worker!.found).toEqual(["more answers to type: Same as this session"]);
    expect(reviewer!.options.map(({ value }) => value)).toEqual(["model-a:mid", "model-b", "session", LOCAL_MODEL_CHOICE]);
    expect(answered({ "role_model:worker": "Same as this session" }).stored).toEqual(["Worker model"]);
    expect(readSettings(store).role_models!["host-a"]!.worker).toEqual({ model: "session" });
  });

  test("a local model picked stores nothing and leads to one question a role, whose pick, or typed text, is stored with its server", async () => {
    const picked = answered({ "role_model:worker": "A local model", "role_model:reviewer": "A local model" });
    expect(picked).toEqual({ stored: [], unchanged: [], next: expect.stringContaining(`call settings_questions with ask ${JSON.stringify(LOCAL_IDS)}`) });
    expect(readSettings(store).role_models).toBeNull();
    const local = await asked(LOCAL_IDS);
    expect(local.map(({ id, options }) => [id, options.length])).toEqual(LOCAL_IDS.map((id) => [id, 4]));
    expect(answered({ "local_model:worker": local[0]!.options[1]!.label, "local_model:reviewer": `m-4 at ${SERVER}` })).toEqual({ stored: ["Worker model", "Review model"], unchanged: [] });
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "m-1", server: SERVER }, reviewer: { model: "m-4", server: SERVER } } });
  });

  test("a local model named with no server is refused, and that question alone asked again", () => {
    const { stored, refused, next } = answered({ "local_model:worker": "m-1", "role_model:reviewer": "Model B" });
    expect(stored).toEqual(["Review model"]);
    expect(refused).toMatchObject([{ id: "local_model:worker", why: expect.stringContaining("<model>") }]);
    expect(next).toContain('ask ["local_model:worker"]');
    expect(answered({ "role_model:worker": "A local model", "local_model:worker": "m-1", "role_model:reviewer": "Model B" }).next!.match(/settings_questions/g)).toHaveLength(1);
  });

  test("with no local model found, or on a host that takes no server, offer none, and the local question is refused with what to do", async () => {
    expect((await asked(["role_model:worker"], on([])))[0]!.options.map(({ value }) => value)).toEqual(["model-a:mid", "model-b", "session"]);
    await expect(onboardQuestions(store, PLANNER, { ask: ["local_model:worker"] }, on([]))).rejects.toThrow("no local model it can use was found on this machine");
    registerHostModels("host-a", {});
    searches = 0;
    expect((await asked(["role_model:worker"]))[0]!.options.map(({ value }) => value)).not.toContain(LOCAL_MODEL_CHOICE);
    expect(searches).toBe(0);
  });

  test("hold at most four questions in a call, setup's included, and none in an unattended run", async () => {
    await expect(onboardQuestions(store, PLANNER, { ask: [...IDS, ...LOCAL_IDS, "checks"] }, on())).rejects.toThrow("a call that asks about models takes at most 4 questions, and 5 are picked");
    expect(await asked([...IDS, "checks", "shared_folders"])).toHaveLength(4);
    searches = 0;
    expect((await onboardQuestions(store, PLANNER, { ask: IDS }, { ...on(), unattended: true })).ask).toBeUndefined();
    expect(searches).toBe(0);
  });
});
