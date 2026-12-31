import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { completeBotobEnrollment } from "../../../src/cli/program/botob-completion.ts";
import { prepareBotobEnrollment } from "../../../src/cli/program/botob-lifecycle.ts";
import { setupBotobForTerminal } from "../../../src/cli/program/botob-setup.ts";
import type { Runtime } from "../../../src/cli/program/runtime.ts";
import { managedBotobProvider } from "../../../src/cli/program/botob-provider.ts";
import { botobServiceIdentity } from "../../../src/cli/program/botob-runtime.ts";
import { HOST_ADAPTERS, openRecord, runTool, sendUserNotice, type TestRecord } from "../../lib/record.ts";
import type { BotobService } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);
const HOST_SESSIONS = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
] as const;
const [SENDER, FIRST, SECOND] = HOST_SESSIONS;
const settings = { enabled: true, deliver_requests: true };
const bindingRef = "1".repeat(32);
let project: TestRecord;
let scratch: string;
let managedDir: string;
let ids: Map<string, string>;
let notifications: Parameters<BotobService["notify"]>[];

beforeEach(() => {
  project = openRecord({ host_roles: { codex: "planner" }, botob: settings });
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-first-turn-")));
  managedDir = path.join(scratch, "botob-releases");
  for (const dir of ["", "enrollment", "enrollment/results", "services"]) {
    mkdirSync(path.join(managedDir, dir), { mode: 0o700 });
  }
  writeFileSync(botobServiceIdentity(managedDir, project.dir, path.join(scratch, ".btb"))!.credentialFile, "2".repeat(32), { mode: 0o600 });
  ids = new Map(HOST_SESSIONS.map(hostSessionId => [hostSessionId, project.store.openSession({ host: "codex", hostSessionId, role: "planner" })]));
  notifications = [];
});

afterEach(() => {
  project.close();
  rmSync(scratch, { recursive: true, force: true });
});

function writeResult(sessionId: string, overrides = {}) {
  const digest = createHash("sha256").update(project.dir + "\0" + path.join(scratch, ".btb")).digest("hex");
  const file = path.join(managedDir, "enrollment", "results", `${sessionId}-${digest}.json`);
  writeFileSync(file, JSON.stringify({
    version: 2, scope: project.dir, botobHome: path.join(scratch, ".btb"), nonce: "e".repeat(32), sessionId, name: `codex-${sessionId}`,
    bindingRef, occurredMs: Date.now(), ...overrides,
  }), { mode: 0o600 });
  return file;
}

const connections = () => ({
  sessions: HOST_SESSIONS.map(hostSessionId => ({ host: "codex", hostSessionId })), unnamed: false, namingHosts: ["codex"],
});

function provider() {
  return managedBotobProvider({
    projectDir: project.dir, stateDir: scratch, installedDev: true, env: { HOME: scratch },
  }, {
    inspect: () => ({
      status: "ready", integrationNoMigrate: true, managedDir, executable: path.join(managedDir, "published", "btb"),
      version: "0.1.0-dev.22.gh22", buildId: "3".repeat(40), supportedSchema: 14, storeSchema: 14, server: { state: "absent" },
    }),
    service: () => ({
      notify: (...args) => {
        notifications.push(args);
        return args[1].map(({ name }) => ({ recipient: name, status: "unknown" }));
      },
      receipt: () => [],
    }),
  })!;
}

function request(to: string) {
  return runTool("session_message", project.store, { kind: "agent", role: "planner", host: "codex", session: ids.get(SENDER)! },
    { action: "request", to: ids.get(to), text: "First request" },
    { projectDir: project.dir, botobService: provider(), connections });
}

function broadcast() {
  return sendUserNotice(project.store, { kind: "human" }, { connections }, "First Broadcast", undefined,
    { projectDir: project.dir, provider: provider() });
}

test("the first directed request consumes matching results for its sender and recipient only", async () => {
  const sender = writeResult(SENDER);
  const recipient = writeResult(FIRST);
  const unrelated = writeResult(SECOND);
  expect(await request(FIRST)).toMatchObject({ botob_delivery: [{ sessionId: ids.get(FIRST), enqueue: "unknown" }] });
  expect(notifications).toEqual([[expect.any(String), [{ name: `codex-${FIRST}`, bindingRef }]]]);
  expect([existsSync(sender), existsSync(recipient), existsSync(unrelated)]).toEqual([false, false, true]);
});

test("the first human Broadcast selects every newly enrolled open recipient", () => {
  const files = HOST_SESSIONS.map(id => writeResult(id));
  const notice = broadcast();
  expect(project.store.botobDelivery.routesForMessage(notice.id).map(({ name }) => name).sort())
    .toEqual(HOST_SESSIONS.map(id => `codex-${id}`));
  expect(files.some(existsSync)).toBe(false);
});

test("a single enrollment remains routable after six idle minutes", async () => {
  const occurredMs = Date.now();
  for (const hostSessionId of HOST_SESSIONS) {
    writeResult(hostSessionId, { occurredMs });
    expect(await completeBotobEnrollment({ stateDir: scratch, projectDir: project.dir, hostSessionId, occurredMs, botobHome: path.join(scratch, ".btb"), nonce: "e".repeat(32) })).toBe(true);
  }
  const clock = spyOn(Date, "now").mockReturnValue(occurredMs + 6 * 60_000);
  try {
    expect(await request(FIRST)).toMatchObject({ botob_delivery: [{ sessionId: ids.get(FIRST) }] });
    const notice = broadcast();
    expect(project.store.botobDelivery.routesForMessage(notice.id)).toHaveLength(3);
  } finally {
    clock.mockRestore();
  }
});

test("expired and mismatched results cannot route, but a fresh result can after a six-minute gap", async () => {
  writeResult(SENDER);
  writeResult(FIRST, { occurredMs: Date.now() - 6 * 60_000 });
  writeResult(SECOND, { sessionId: FIRST });
  expect(await request(FIRST)).not.toHaveProperty("botob_delivery");
  expect(await request(SECOND)).not.toHaveProperty("botob_delivery");
  expect(notifications).toEqual([]);
  writeResult(FIRST);
  expect(await request(FIRST)).toHaveProperty("botob_delivery");
  expect(notifications).toHaveLength(1);
});

test("disabled projects leave private results unconsumed", async () => {
  const files = HOST_SESSIONS.map(id => writeResult(id));
  project.set("botob", { enabled: false, deliver_requests: true });
  expect(await request(FIRST)).not.toHaveProperty("botob_delivery");
  expect(project.store.botobDelivery.routesForMessage(broadcast().id)).toEqual([]);
  expect(files.every(existsSync)).toBe(true);
  expect(notifications).toEqual([]);
});

test.each([{ TMB_START_ID: "" }, { TMB_START_UNKNOWN_ROLE: "" }])("role marker %o stops hooks and setup before any checks", (env) => {
  const touched: string[] = [];
  const runtime = {
    env, compiled: true, installed: "/tmp/tmb-dev", attended: true, ports: { platform: "darwin", pid: 10 },
    cwd: () => project.dir, out: () => touched.push("out"), err: () => touched.push("err"),
    updaterOptions: () => { touched.push("updater"); throw new Error("unexpected updater lookup"); },
  } as unknown as Runtime;
  const codex = HOST_ADAPTERS.find(adapter => adapter.id === "codex")!;
  expect(prepareBotobEnrollment(runtime, codex, "UserPromptSubmit", "{}", Date.now())).toBeNull();
  setupBotobForTerminal(runtime, { active: true, program: { channel: "dev" }, options: { stateDir: scratch } }, {},
    { foreground: () => { touched.push("foreground"); return false; } });
  expect(touched).toEqual([]);
});
