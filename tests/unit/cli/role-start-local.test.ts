// End-to-end tests of `RoleStarter` with a stand-in host that takes a local server and a real stand-in HTTP server:
// pre-flight refusals before the host runs or the record changes, HostCommand.env precedence, and the finished run's record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter, HostRunReader } from "../../../src/adapters/index.ts";
import { RoleStarter } from "../../../src/cli/commands/role-start.ts";
import {
  handleEvent,
  type HostCommand,
  type HostRunReading,
  readSettings,
  recordHostRun,
  registerHostModels,
  registerRoleCommand,
  roleStartEnvironment,
  roleStartOf,
  type RoleRun,
  writeSetting,
} from "../../../src/engine/index.ts";
import { appendOpenTask } from "../adapters/task-fixtures.ts";
import { withRecordAt } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const LOCAL_HOST = "stand-in-local";
const NO_SERVER_HOST = "stand-in-cloud";
const PLANNER = { kind: "agent", role: "planner", host: LOCAL_HOST } as const;
const HUMAN = { kind: "human" } as const;

let project: string;
let server: ReturnType<typeof Bun.serve> | null = null;
let serverModels: string[] = [];
let serverCapabilities: Record<string, string[] | "404"> = {};

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-start-local-")));
  serverModels = ["qwen3:8b", "qwen3:latest", "embed-only:latest"];
  serverCapabilities = {
    "qwen3:8b": ["completion", "tools"],
    "qwen3:latest": ["completion", "tools"],
    "embed-only:latest": ["completion"],
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/v1/models" && request.method === "GET") {
        return Response.json({ data: serverModels.map((id) => ({ id })) });
      }
      if (url.pathname === "/api/show" && request.method === "POST") {
        const { model } = (await request.json()) as { model: string };
        const caps = serverCapabilities[model];
        if (caps === undefined || caps === "404") return new Response(null, { status: 404 });
        return Response.json({ capabilities: caps });
      }
      return new Response(null, { status: 404 });
    },
  });
  registerHostModels(LOCAL_HOST, { knownModels: ["cloud-only"], takesServer: true });
  registerHostModels(NO_SERVER_HOST, { knownModels: ["cloud-only"] });
});

afterEach(() => {
  server?.stop(true);
  server = null;
  registerHostModels(LOCAL_HOST, {});
  registerHostModels(NO_SERVER_HOST, {});
  rmSync(project, { recursive: true, force: true });
});

function serverUrl(): string {
  return `http://127.0.0.1:${server!.port}`;
}

function makeStandInAdapter(id: string, buildCommand: (role: RoleRun, prompt: string, folder: string) => HostCommand, reading: HostRunReading): HostAdapter {
  registerRoleCommand(id, (role, prompt, folder) => buildCommand(role, prompt, folder));
  const reader = (): HostRunReader => ({
    read: (line) => line.startsWith("EVENT:"),
    end: () => reading,
  });
  return {
    id,
    name: `Host ${id}`,
    command: process.execPath,
    roleCommand: (role: RoleRun, prompt: string, folder: string) => buildCommand(role, prompt, folder),
    runReader: reader,
  } as unknown as HostAdapter;
}

function hostReading(hostSessionId: string, usedAt: string): HostRunReading {
  return {
    report: {
      hostSessionId,
      models: ["claude-sonnet-5-5"],
      tokens: [{ model: "claude-sonnet-5-5", input_tokens: 120, output_tokens: 45 }],
      vendorReportedCost: { amount: 0.42, currency: "USD" },
      turns: 2,
      durationMs: 500,
      timeToFirstTokenMs: 100,
      stopReason: "end_turn",
      status: "completed",
      isError: false,
      error: null,
      serviceTier: null,
      events: {},
    },
    answer: "Done locally.",
    model: "claude-sonnet-5-5",
    provider: "anthropic",
    usage: [
      {
        model: "claude-sonnet-5-5",
        inputTokens: 120,
        outputTokens: 45,
        cacheReadTokens: 10,
        cacheWriteTokens: 0,
        firstUsedAt: usedAt,
        lastUsedAt: usedAt,
        parts: [{ firstUsedAt: usedAt, inputTokens: 120, outputTokens: 45, cacheReadTokens: 10, cacheWriteTokens: 0, tier: "standard", region: null, promptOver: null, promptUpTo: null }],
      },
    ],
    tools: { toolCalls: 1, tools: { bash: { calls: 1, resultChars: 12 } } },
    nestedTools: null,
  };
}

describe("RoleStarter with a local model server", () => {
  test("refuses before the host runs and before the record changes: no answer, unlisted model, model without tools, host without takesServer", async () => {
    const marker = path.join(project, "host-ran");
    const task = withRecordAt(project, (store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner", [NO_SERVER_HOST]: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const script = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`;
    const localAdapter = makeStandInAdapter(LOCAL_HOST, () => ({ argv: [process.execPath, "-e", script] }), hostReading("s-1", new Date().toISOString()));
    const cloudAdapter = makeStandInAdapter(NO_SERVER_HOST, () => ({ argv: [process.execPath, "-e", script] }), hostReading("s-2", new Date().toISOString()));

    const runCase = async (request: Parameters<RoleStarter["start"]>[1]) => {
      const out: string[] = [];
      const err: string[] = [];
      const starter = new RoleStarter(
        { out: (line) => out.push(line), err: (line) => err.push(line) },
        [localAdapter, cloudAdapter],
        { env: process.env, stdin: {}, readStdin: async () => "", once: () => {} },
      );
      const code = await starter.start(project, request);
      return { code, out, err };
    };

    // 1. No answer from server
    const deadServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
    const deadUrl = `http://127.0.0.1:${deadServer.port}`;
    deadServer.stop(true);
    const noAnswer = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: deadUrl, model: "qwen3:8b" });
    expect(noAnswer.code).toBe(1);
    expect(noAnswer.err).toHaveLength(1);
    expect(noAnswer.err[0]).toContain(deadUrl);
    expect(noAnswer.err[0]).toMatch(/start the server/i);

    // 2. Model not listed by server
    const missingModel = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: serverUrl(), model: "missing:7b" });
    expect(missingModel.code).toBe(1);
    expect(missingModel.err).toHaveLength(1);
    expect(missingModel.err[0]).toContain("missing:7b");
    expect(missingModel.err[0]).toContain("qwen3:8b");

    // 3. Model without tools capability
    const noTools = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: serverUrl(), model: "embed-only:latest" });
    expect(noTools.code).toBe(1);
    expect(noTools.err).toHaveLength(1);
    expect(noTools.err[0]).toMatch(/cannot call tools/i);

    // 4. Host that takes no server
    const noServerHost = await runCase({ role: "worker", prompt: `task_id=${task}`, host: NO_SERVER_HOST, server: serverUrl(), model: "qwen3:8b" });
    expect(noServerHost.code).toBe(1);
    expect(noServerHost.err).toHaveLength(1);
    expect(noServerHost.err[0]).toContain(`${NO_SERVER_HOST} takes no local server`);

    // Neither the host ran nor the record changed in any of the 4 cases.
    expect(existsSync(marker)).toBe(false);
    withRecordAt(project, (store) => {
      expect(store.listTaskRuns(task)).toEqual([]);
      expect(readSettings(store).role_models).toBeNull();
    });
  });

  test("starts a stand-in host with HostCommand.env applied last, and records a finished local run with provider local, no reported cost, and amount missing with no_price", async () => {
    const seenFile = path.join(project, "seen-env.json");
    const hostSessionId = "local-session-1";
    const task = withRecordAt(project, (store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner" });
      writeSetting(store, HUMAN, "role_models", {
        [LOCAL_HOST]: { worker: { model: "qwen3:8b", effort: "low", server: serverUrl() } },
      });
      // Seed a price row for claude-sonnet-5-5 under anthropic to prove local runs never pick it up.
      store.prices.addPrices({
        prices: [
          {
            vendor: "anthropic",
            model: "claude-sonnet-5-5",
            kind: "input",
            cacheTtl: null,
            tier: "standard",
            promptOver: null,
            promptUpTo: null,
            region: null,
            amount: 3,
            currency: "USD",
            validFrom: "2025-01-01T00:00:00Z",
            validFromBasis: "announced",
            fetchedAt: "2026-01-01T00:00:00Z",
            source: "test",
          },
        ],
        days: [],
      });
      return appendOpenTask(store, project, PLANNER);
    });

    const usedAt = new Date().toISOString();
    const reading = hostReading(hostSessionId, usedAt);
    const seenRuns: RoleRun[] = [];
    // Stand-in host process: records the env it received, claims the run using roleStartOf(process.env), and prints an event line.
    const enginePath = path.resolve(import.meta.dir, "../../../src/engine/index.ts");
    const childScript = `
      import { writeFileSync } from "node:fs";
      import { handleEvent, roleStartOf } from ${JSON.stringify(enginePath)};
      const start = roleStartOf(process.env);
      writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
        start,
        added: process.env.LOCAL_URL ?? null,
        overridden: process.env.OVERRIDE_ME ?? null,
        removed: Object.hasOwn(process.env, "STRIP_ME"),
      }));
      handleEvent({ type: "session-start", projectDir: ${JSON.stringify(project)}, unattended: false, host: ${JSON.stringify(LOCAL_HOST)}, hostSessionId: ${JSON.stringify(hostSessionId)}, folder: process.cwd(), start, prompt: start.line, requestedModel: "claude-sonnet-5-5" });
      console.log("EVENT:done");
    `;

    const adapter = makeStandInAdapter(
      LOCAL_HOST,
      (role) => {
        seenRuns.push(role);
        return {
          argv: [process.execPath, "-e", childScript],
          env: {
            LOCAL_URL: role.server,
            OVERRIDE_ME: "from-command",
            STRIP_ME: undefined,
          },
        };
      },
      reading,
    );

    const out: string[] = [];
    const err: string[] = [];
    const starter = new RoleStarter(
      { out: (line) => out.push(line), err: (line) => err.push(line) },
      [adapter],
      {
        env: { ...process.env, OVERRIDE_ME: "from-parent", STRIP_ME: "secret" },
        stdin: {},
        readStdin: async () => "",
        once: () => {},
      },
    );

    const code = await starter.start(project, { role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST });
    expect({ code, out, err }).toEqual({ code: 0, out: ["Done locally."], err: [] });
    expect(seenRuns).toEqual([{ name: "worker", model: "qwen3:8b", effort: "low", server: serverUrl() }]);

    const seenEnv = JSON.parse(readFileSync(seenFile, "utf8")) as { start: unknown; added: string | null; overridden: string | null; removed: boolean };
    expect(seenEnv).toEqual({
      start: { line: `task_id=${task}`, id: expect.any(String), requestedModel: "qwen3:8b", effort: "low" },
      added: serverUrl(),
      overridden: "from-command",
      removed: false,
    });

    withRecordAt(project, (store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({
        role: "worker",
        host: LOCAL_HOST,
        requestedModel: "qwen3:8b",
        model: "qwen3:8b",
        effort: "low",
        provider: "local",
        vendorReportedCost: null,
        amountSource: null,
      });
      expect(run!.cost).toEqual([
        expect.objectContaining({
          model: "qwen3:8b",
          inputTokens: 120,
          outputTokens: 45,
          cacheReadTokens: 10,
          cacheWriteTokens: 0,
        }),
      ]);
      expect(run!.amount).toEqual({
        lines: [],
        missing: [{ model: "qwen3:8b", day: usedAt.slice(0, 10), why: "no_price" }],
      });
      expect(store.sessionOf(LOCAL_HOST, hostSessionId)?.provider).toBe("local");
    });
  });

  test("relabeled transcript usage and no-effort local start do not inherit the header's effort or the host's provider", () => {
    const hostSessionId = "local-session-2";
    const usedAt = new Date().toISOString();
    const task = withRecordAt(project, (store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const worktree = path.join(project, ".tmb", "worktrees", "a");
    const env = roleStartEnvironment({ line: `task_id=${task}`, id: "start-local-2", requestedModel: "qwen3:latest" }, project);
    const start = roleStartOf(env)!;
    expect(start).toEqual({ line: `task_id=${task}`, id: "start-local-2", requestedModel: "qwen3:latest" });

    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: LOCAL_HOST, hostSessionId, folder: worktree, start, prompt: start.line, requestedModel: "claude-sonnet-5-5" });
    handleEvent({
      type: "main-agent-stop",
      projectDir: project,
      host: LOCAL_HOST,
      hostSessionId,
      read: () => ({
        cost: [
          {
            model: "claude-sonnet-5-5",
            inputTokens: 200,
            outputTokens: 80,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            firstUsedAt: usedAt,
            lastUsedAt: usedAt,
            parts: [{ firstUsedAt: usedAt, inputTokens: 200, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, tier: "standard", region: null, promptOver: null, promptUpTo: null }],
          },
        ],
        provider: "anthropic",
      }),
    });

    recordHostRun(
      { projectDir: project, host: LOCAL_HOST, startId: "start-local-2", localModel: "qwen3:latest" },
      hostReading(hostSessionId, usedAt),
      { exitCode: 0, signal: null, wallMs: 400 },
    );

    withRecordAt(project, (store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({
        requestedModel: "qwen3:latest",
        model: "qwen3:latest",
        effort: null,
        provider: "local",
        vendorReportedCost: null,
        amountSource: null,
        usageSource: "transcript",
      });
      expect(run!.cost).toEqual([expect.objectContaining({ model: "qwen3:latest", inputTokens: 200, outputTokens: 80 })]);
      expect(run!.amount).toEqual({
        lines: [],
        missing: [{ model: "qwen3:latest", day: usedAt.slice(0, 10), why: "no_price" }],
      });
      expect(store.sessionOf(LOCAL_HOST, hostSessionId)?.provider).toBe("local");
    });
  });
});
