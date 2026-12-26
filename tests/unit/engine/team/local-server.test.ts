// Pre-flight check of a local model server before a host starts, and pair comparison with `server`.
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkLocalModel, findLocalModels, isLoopbackServerUrl, LOCAL_DISCOVERY_TIMEOUT_MS, LOCAL_ROLE_TOOLS, LOCAL_SERVER_CANDIDATES, LOCAL_SERVER_TIMEOUT_MS, LOCAL_SESSION_VARIABLES, localRoleInstruction, localServerCandidates, type LocalServerFetch, localSessionEnvironment, localSessionOf, OPERATIONS, registerHostModels, sameRoleModel, servedCodeGraphToolNames, subagentRolesOf, withoutLocalSessionVariables, withRoleModels } from "../../../../src/engine/index.ts";
import { openRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const SERVER = "http://127.0.0.1:11434";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("checkLocalModel", () => {
  test("exports a short positive timeout constant", () => {
    expect(LOCAL_SERVER_TIMEOUT_MS).toBeGreaterThan(0);
    expect(LOCAL_SERVER_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  test("refuses when the server does not answer, naming the address and saying to start it", async () => {
    const failing: LocalServerFetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const refusal = await checkLocalModel(SERVER, "qwen3:8b", { fetch: failing });
    expect(refusal).toContain(SERVER);
    expect(refusal).toMatch(/start the server/i);
  });

  test("refuses when /v1/models does not return a model list", async () => {
    const badStatus: LocalServerFetch = async () => new Response("nope", { status: 503 });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badStatus })).toContain(SERVER);

    const badJson: LocalServerFetch = async () => new Response("<html>hi</html>", { status: 200 });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badJson })).toMatch(/start the server/i);

    const badShape: LocalServerFetch = async () => jsonResponse({ models: ["qwen3:8b"] });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: badShape })).toMatch(/start the server/i);
  });

  test("refuses a model not in the server's list, naming the listed models", async () => {
    const fetcher: LocalServerFetch = async (url) => {
      expect(url).toBe(`${SERVER}/v1/models`);
      return jsonResponse({ data: [{ id: "llama3:8b" }, { id: "mistral:latest" }] });
    };
    const refusal = await checkLocalModel(SERVER, "qwen3:8b", { fetch: fetcher });
    expect(refusal).toContain("qwen3:8b");
    expect(refusal).toContain("llama3:8b, mistral:latest");

    const empty: LocalServerFetch = async () => jsonResponse({ data: [] });
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: empty })).toContain("lists no models");
  });

  test("says how an effort is written when an unlisted model's name ends in one", async () => {
    const refusalOf = (model: string) => checkLocalModel(SERVER, model, { fetch: async () => jsonResponse({ data: [{ id: "qwen3:8b" }] }) });
    for (const effort of ["high", "ultra"]) {
      const refusal = await refusalOf(`qwen3:8b:${effort}`);
      expect(refusal).toContain(`"qwen3:8b, ${effort} effort at ${SERVER}"`);
      expect(refusal).toContain(`--model qwen3:8b --effort ${effort}`);
    }
    expect(await refusalOf("phi3:medium")).toContain(`"phi3, medium effort at ${SERVER}"`);
    for (const model of ["llama3:latest", "phi3", "qwen3:8b:q4"]) expect(await refusalOf(model)).not.toContain("effort");
  });

  test("matches a model with no :tag against <name>:latest, and requires exact tag when given", async () => {
    const fetcher: LocalServerFetch = async (url) => {
      if (url.endsWith("/v1/models")) return jsonResponse({ data: [{ id: "qwen3:latest" }] });
      return new Response(null, { status: 404 });
    };
    expect(await checkLocalModel(SERVER, "qwen3", { fetch: fetcher })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: fetcher })).toContain("qwen3:latest");
  });

  test("refuses when /api/show returns 200 with capabilities lacking tools, and passes otherwise", async () => {
    const seenBodies: unknown[] = [];
    const withShow = (showResponse: () => Promise<Response>): LocalServerFetch => async (url, init) => {
      if (url.endsWith("/v1/models")) return jsonResponse({ data: [{ id: "qwen3:8b" }] });
      expect(url).toBe(`${SERVER}/api/show`);
      expect(init?.method).toBe("POST");
      seenBodies.push(JSON.parse(String(init?.body)));
      return showResponse();
    };

    const noTools = await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["completion", "thinking"] })) });
    expect(noTools).toMatch(/cannot call tools/i);
    expect(seenBodies).toEqual([{ model: "qwen3:8b" }]);

    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["completion", "tools"] })) })).toBeNull();
    // Setup leaves a model without completion out; a start takes the server's word that it calls tools.
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["tools"] })) })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ capabilities: ["embedding"] })) })).toMatch(/cannot call tools/i);
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => new Response(null, { status: 404 })) })).toBeNull();
    expect(await checkLocalModel(SERVER, "qwen3:8b", { fetch: withShow(async () => jsonResponse({ details: {} })) })).toBeNull();
    expect(
      await checkLocalModel(SERVER, "qwen3:8b", {
        fetch: withShow(async () => {
          throw new Error("connection reset");
        }),
      }),
    ).toBeNull();
  });
});

describe("sameRoleModel and withRoleModels with server", () => {
  test("sameRoleModel distinguishes pairs by server", () => {
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b", server: SERVER })).toBe(true);
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b" })).toBe(false);
    expect(sameRoleModel({ model: "qwen3:8b", server: SERVER }, { model: "qwen3:8b", server: "http://127.0.0.1:8080" })).toBe(false);
  });

  test("withRoleModels and subagentRolesOf leave a pair with a server out, matching no pair set", () => {
    registerHostModels("host-local-files", { takesServer: true });
    const unsetRecord = openRecord({ host_roles: { "host-local-files": "planner" } });
    const localRecord = openRecord({
      host_roles: { "host-local-files": "planner" },
      role_models: { "host-local-files": { worker: { model: "qwen3:8b", effort: "low", server: SERVER } } },
    });
    try {
      const fromUnset = subagentRolesOf(unsetRecord.store, "host-local-files");
      const fromLocal = subagentRolesOf(localRecord.store, "host-local-files");
      expect(fromLocal).toEqual(fromUnset);
      expect(withRoleModels(fromUnset, { "host-local-files": { worker: { model: "qwen3:8b", server: SERVER } } }, "host-local-files")).toEqual(fromUnset);
    } finally {
      unsetRecord.close();
      localRecord.close();
      registerHostModels("host-local-files", {});
    }
  });
});

describe("LOCAL_ROLE_TOOLS", () => {
  test("names the short tool lists for the planner, the worker, the reviewer and the curator, each a served tmb tool, and leaves created roles out", () => {
    expect(LOCAL_ROLE_TOOLS).toEqual({
      planner: [
        "issue_create",
        "issue_get",
        "issue_list",
        "issue_search",
        "issue_note",
        "issue_update",
        "feature_start",
        "feature_list",
        "feature_brief",
        "task_start",
        "task_brief",
        "task_close",
        "task_abandon",
        "check_dry_run",
        "run_list",
        "task_history",
        "settings_get",
        "code_graph_scope",
        "code_graph_find",
      ],
      worker: ["task_brief", "task_history", "task_close", "code_graph_find", "code_graph_symbol"],
      reviewer: ["feature_brief", "task_history", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"],
      curator: ["code_graph_area_list", "code_graph_area_set", "code_graph_area_remove", "code_graph_concept_list", "code_graph_concept_set", "code_graph_concept_remove", "code_graph_find", "code_graph_symbol"],
    });
    const allTools = new Set([...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()]);
    for (const tools of Object.values(LOCAL_ROLE_TOOLS)) {
      for (const tool of tools) expect(allTools.has(tool)).toBe(true);
    }
  });
});

describe("localRoleInstruction", () => {
  const hostTool = (tool: string) => `mcp__tmb__${tool}`;

  test("the curator's names its tools and offers no question_ask, which it may not call", () => {
    const curator = localRoleInstruction("curator", hostTool, undefined, true);
    expect(curator).toContain(LOCAL_ROLE_TOOLS.curator!.map(hostTool).join(", "));
    expect(curator).toContain('pass role "curator"');
    expect(curator).not.toContain("question_ask");
    expect(localRoleInstruction("designer", hostTool, undefined, true)).toContain("question_ask");
  });

  test("builds the planner instruction with its tools, role, host-neutral default or adapter-supplied startOn sentence, optional-input rule, and no unattended wording", () => {
    const planner = localRoleInstruction("planner", hostTool);
    expect(planner).not.toMatch(/without asking/i);
    expect(planner).not.toContain("Bash");
    expect(planner).toContain(`tmb's tools are named ${[...LOCAL_ROLE_TOOLS.planner!, "tool_call"].map(hostTool).join(", ")}.`);
    expect(planner).not.toContain("Reach these");
    expect(localRoleInstruction("planner", hostTool, undefined, true, ["doc", "task_list"])).toContain(
      "Reach these other tools of tmb's with mcp__tmb__tool_call: doc, task_list. Before a tool's first use, give its name alone to read its definition; then run it with name and input.",
    );
    expect(planner).toContain('On each call to a tool of tmb\'s, pass role "planner".');
    expect(planner).toContain("Start a worker or a reviewer only by running the startOn command of its brief, then read task_brief or feature_brief when it ends.");
    expect(planner).toContain("Leave out each optional input of a tool that you do not need.");

    const hostSentence = "Start a worker or a reviewer with escalated permissions, then read its brief.";
    const withHost = localRoleInstruction("planner", hostTool, hostSentence);
    expect(withHost).toContain(hostSentence);
    expect(withHost).not.toContain("running the startOn command of its brief,");
  });

  test("builds the worker instruction with host-named tools, role, task_close end and optional-input rule", () => {
    expect(localRoleInstruction("worker", hostTool)).toBe(
      `Do the whole task now, without asking anything. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_history, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("builds the reviewer instruction with host-named tools, role, feature_review end and optional-input rule", () => {
    expect(localRoleInstruction("reviewer", hostTool)).toBe(
      `Do the whole review now, without asking anything. tmb's tools are named mcp__tmb__feature_brief, mcp__tmb__task_history, mcp__tmb__feature_review, mcp__tmb__issue_get, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__code_graph_impact. On each call to a tool of tmb's, pass role "reviewer". You are done only when feature_review has recorded your verdict. Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("builds a created role's instruction with its role and no tool list or shipped-role end", () => {
    const designer = localRoleInstruction("designer", hostTool);
    expect(designer).toBe(
      `Do the whole work now, without asking anything. On each call to a tool of tmb's, pass role "designer". Leave out each optional input of a tool that you do not need.`,
    );
    expect(designer).not.toContain("call to one");
    expect(localRoleInstruction("toString", hostTool)).toBe(
      `Do the whole work now, without asking anything. On each call to a tool of tmb's, pass role "toString". Leave out each optional input of a tool that you do not need.`,
    );
  });

  test("uses the caller's tool-naming function for every tool in LOCAL_ROLE_TOOLS", () => {
    expect(localRoleInstruction("worker", (tool) => `host:${tool}`)).toContain(
      "tmb's tools are named host:task_brief, host:task_history, host:task_close, host:code_graph_find, host:code_graph_symbol.",
    );
  });
});

describe("localSessionEnvironment, localSessionOf and withoutLocalSessionVariables", () => {
  test("round-trips server, model and optional effort and strips them cleanly", () => {
    expect(LOCAL_SESSION_VARIABLES).toEqual(["TMB_LOCAL_SERVER", "TMB_LOCAL_MODEL", "TMB_LOCAL_EFFORT"]);
    const withEffort = localSessionEnvironment({ server: SERVER, model: "gpt-oss:20b", effort: "medium" });
    expect(localSessionOf(withEffort)).toEqual({ server: SERVER, model: "gpt-oss:20b", effort: "medium" });

    const withoutEffort = localSessionEnvironment({ server: SERVER, model: "gpt-oss:20b" });
    expect(localSessionOf(withoutEffort)).toEqual({ server: SERVER, model: "gpt-oss:20b" });

    expect(localSessionOf({})).toBeUndefined();
    expect(localSessionOf({ TMB_LOCAL_SERVER: SERVER })).toBeUndefined();
    expect(localSessionOf({ TMB_LOCAL_MODEL: "gpt-oss:20b" })).toBeUndefined();

    const stripped = withoutLocalSessionVariables({ ...withEffort, KEEP: "yes" });
    expect(stripped).toEqual({ KEEP: "yes" });
    expect(localSessionOf(stripped)).toBeUndefined();
  });
});

async function startStubHttp(handler: (req: IncomingMessage, body: string) => { status: number; headers?: Record<string, string>; body?: string }): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const reply = handler(req, Buffer.concat(chunks).toString("utf8"));
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("findLocalModels", () => {
  test("lists Ollama, LM Studio and llama.cpp as named candidates and exports a ~1s discovery timeout", () => {
    expect(LOCAL_SERVER_CANDIDATES).toEqual([
      { name: "Ollama", url: "http://127.0.0.1:11434" },
      { name: "LM Studio", url: "http://127.0.0.1:1234" },
      { name: "llama.cpp", url: "http://127.0.0.1:8080" },
    ]);
    expect(LOCAL_DISCOVERY_TIMEOUT_MS).toBeGreaterThanOrEqual(500);
    expect(LOCAL_DISCOVERY_TIMEOUT_MS).toBeLessThanOrEqual(2_000);
  });

  test("only accepts loopback addresses (localhost, 127.0.0.1, [::1]) and adds role_models loopback servers without duplicates", () => {
    expect(isLoopbackServerUrl("http://127.0.0.1:11434")).toBe(true);
    expect(isLoopbackServerUrl("http://localhost:9000")).toBe(true);
    expect(isLoopbackServerUrl("http://[::1]:11434")).toBe(true);
    expect(isLoopbackServerUrl("https://127.0.0.1:8443")).toBe(true);
    expect(isLoopbackServerUrl("http://192.168.1.20:11434")).toBe(false);
    expect(isLoopbackServerUrl("https://models.example.com")).toBe(false);
    expect(isLoopbackServerUrl("http://localhost.evil.com:11434")).toBe(false);
    expect(isLoopbackServerUrl("http://user:pass@127.0.0.1:11434")).toBe(false);

    const candidates = localServerCandidates({
      "claude-code": {
        worker: { model: "a", server: "http://127.0.0.1:11434/" },
        reviewer: { model: "b", server: "http://localhost:9000" },
      },
      codex: {
        worker: { model: "c", server: "http://[::1]:9001" },
        reviewer: { model: "d", server: "http://192.168.1.50:11434" },
      },
    });
    expect(candidates.map((c) => c.url)).toEqual([
      "http://127.0.0.1:11434",
      "http://127.0.0.1:1234",
      "http://127.0.0.1:8080",
      "http://localhost:9000",
      "http://[::1]:9001",
    ]);
  });

  test("one server under localhost and 127.0.0.1 is one candidate, by the first address role_models names, keeping its name and place", () => {
    const pair = (server: string) => ({ model: "a", server });
    expect(localServerCandidates({ "host-a": { worker: pair("http://localhost:11434"), reviewer: pair("http://127.0.0.1:11434") }, "host-b": { worker: pair("https://localhost:1234") } })).toEqual([
      { name: "Ollama", url: "http://localhost:11434" },
      { name: "LM Studio", url: "http://127.0.0.1:1234" },
      { name: "llama.cpp", url: "http://127.0.0.1:8080" },
      { name: "localhost:1234", url: "https://localhost:1234" },
    ]);
  });

  test("[::1] and 127.0.0.1 at one port are one server when both list the same models, by the address role_models names, else two", async () => {
    const found = (atIpv6: string) =>
      findLocalModels({
        roleModels: { "host-a": { worker: { model: "a", server: "http://[::1]:11434" } } },
        candidates: [{ name: "Ollama", url: "http://127.0.0.1:11434" }],
        fetch: async (url) => (url.endsWith("/v1/models") ? jsonResponse({ data: [{ id: url.includes("[::1]") ? atIpv6 : "a" }] }) : new Response(null, { status: 404 })),
      });
    expect((await found("a")).map(({ name, url }) => [name, url])).toEqual([["Ollama", "http://[::1]:11434"]]);
    expect((await found("b")).map(({ url }) => url)).toEqual(["http://127.0.0.1:11434", "http://[::1]:11434"]);
  });

  test("classifies models with tools, without tools, without capabilities (unknown), and embedding models (no completion)", async () => {
    const fetcher: LocalServerFetch = async (url, init) => {
      expect(init?.redirect).toBe("manual");
      if (url === "http://127.0.0.1:11434/v1/models") {
        return jsonResponse({ data: [{ id: "qwen3:8b" }, { id: "gemma:2b" }, { id: "nomic-embed-text" }, { id: "tools-only" }] });
      }
      if (url === "http://127.0.0.1:11434/api/show") {
        const { model } = JSON.parse(String(init?.body)) as { model: string };
        if (model === "qwen3:8b") return jsonResponse({ capabilities: ["completion", "tools"] });
        if (model === "gemma:2b") return jsonResponse({ capabilities: ["completion"] });
        if (model === "nomic-embed-text") return jsonResponse({ capabilities: ["embedding"] });
        if (model === "tools-only") return jsonResponse({ capabilities: ["tools"] });
      }
      if (url === "http://127.0.0.1:1234/v1/models") {
        return jsonResponse({ data: [{ id: "mistral-7b" }] });
      }
      if (url === "http://127.0.0.1:1234/api/show") {
        return new Response(null, { status: 404 });
      }
      throw new Error("ECONNREFUSED");
    };

    const found = await findLocalModels({ fetch: fetcher });
    expect(found).toEqual([
      {
        name: "Ollama",
        url: "http://127.0.0.1:11434",
        models: [{ model: "qwen3:8b", toolsKnown: true }],
        excluded: [{ model: "gemma:2b", reason: "cannot call tools" }],
      },
      {
        name: "LM Studio",
        url: "http://127.0.0.1:1234",
        models: [{ model: "mistral-7b", toolsKnown: false }],
        excluded: [],
      },
    ]);
  });

  test("never asks non-loopback addresses, sends no credential headers, does not follow redirects, and ignores HTTP_PROXY", async () => {
    const seen: { method: string | undefined; url: string | undefined; headers: IncomingMessage["headers"] }[] = [];
    const target = await startStubHttp((req) => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      if (req.url === "/v1/models") return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "qwen3:8b" }] }) };
      if (req.url === "/api/show") return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ capabilities: ["completion", "tools"] }) };
      return { status: 404 };
    });
    const redirector = await startStubHttp((req) => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      return { status: 302, headers: { location: `${target.url}/v1/models` } };
    });
    const proxyRequests: string[] = [];
    const fakeProxy = await startStubHttp((req) => {
      proxyRequests.push(req.url ?? "");
      return { status: 500 };
    });

    const previousProxy = process.env.HTTP_PROXY;
    const previousLower = process.env.http_proxy;
    process.env.HTTP_PROXY = fakeProxy.url;
    process.env.http_proxy = fakeProxy.url;
    try {
      const found = await findLocalModels({
        candidates: [
          { name: "Ollama", url: target.url },
          { name: "Redirect", url: redirector.url },
          { name: "Remote", url: "http://192.168.1.99:11434" },
        ],
        roleModels: {
          "claude-code": { worker: { model: "x", server: "https://models.example.com" } },
        },
      });
      expect(found).toEqual([
        {
          name: "Ollama",
          url: target.url,
          models: [{ model: "qwen3:8b", toolsKnown: true }],
          excluded: [],
        },
      ]);
      expect(proxyRequests).toEqual([]);
      expect(seen).toHaveLength(3);
      for (const req of seen) {
        expect(req.headers.authorization).toBeUndefined();
        expect(req.headers["x-api-key"]).toBeUndefined();
        expect(req.headers.cookie).toBeUndefined();
      }
    } finally {
      if (previousProxy === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = previousProxy;
      if (previousLower === undefined) delete process.env.http_proxy;
      else process.env.http_proxy = previousLower;
      await Promise.all([target.close(), redirector.close(), fakeProxy.close()]);
    }
  });

  test("ends within its time limit against a server that accepts and never answers, and against one with many slow models", async () => {
    const sockets: Socket[] = [];
    const silent = createTcpServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const port = (silent.address() as { port: number }).port;
    try {
      const started = Date.now();
      const found = await findLocalModels({
        candidates: [{ name: "Silent", url: `http://127.0.0.1:${port}` }],
        timeoutMs: 150,
      });
      const elapsed = Date.now() - started;
      expect(found).toEqual([]);
      expect(elapsed).toBeLessThan(800);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }

    const manyModels = Array.from({ length: 200 }, (_, i) => ({ id: `model-${i}` }));
    const slowFetch: LocalServerFetch = async (url, init) => {
      if (url.endsWith("/v1/models")) return jsonResponse({ data: manyModels });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    };
    const started = Date.now();
    const foundMany = await findLocalModels({
      candidates: [{ name: "Ollama", url: "http://127.0.0.1:11434" }],
      fetch: slowFetch,
      timeoutMs: 150,
    });
    expect(foundMany).toEqual([]);
    expect(Date.now() - started).toBeLessThan(800);
  });
});
