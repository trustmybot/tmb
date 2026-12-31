import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BotobCompletionCommand } from "../../../src/cli/commands/botob-completion.ts";
import type { Runtime } from "../../../src/cli/program/runtime.ts";
import { completeBotobEnrollment, startBotobCompletion } from "../../../src/cli/program/botob-completion.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const hostSessionId = "00000000-0000-4000-8000-000000000001";
const name = `codex-${hostSessionId}`;
const reference = "a".repeat(32);
let project: TestRecord;
let stateDir: string;
let sessionId: string;
let occurredMs: number;
let resultFile: string;

beforeEach(() => {
  project = openRecord({ host_roles: { codex: "planner" }, botob: { enabled: true } });
  stateDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-completion-")));
  const managedDir = path.join(stateDir, "botob-releases");
  for (const dir of ["", "enrollment", "enrollment/results"]) mkdirSync(path.join(managedDir, dir), { mode: 0o700 });
  const digest = createHash("sha256").update(project.dir).digest("hex");
  resultFile = path.join(managedDir, "enrollment", "results", `${hostSessionId}-${digest}.json`);
  sessionId = project.store.openSession({ host: "codex", hostSessionId, role: "planner" });
  occurredMs = Date.now();
});

afterEach(() => {
  project.close();
  rmSync(stateDir, { recursive: true, force: true });
});

const request = () => ({ stateDir, projectDir: project.dir, hostSessionId, occurredMs });
const binding = () => project.store.botobDelivery.getBinding(sessionId);

function writeResult(overrides = {}) {
  writeFileSync(resultFile, JSON.stringify({ version: 1, scope: project.dir, sessionId: hostSessionId, name, bindingRef: reference, occurredMs, ...overrides }), { mode: 0o600 });
}

test("launches the installed executable in the exact project with a minimal environment", () => {
  const calls: unknown[][] = [];
  const start: NonNullable<Parameters<typeof startBotobCompletion>[2]> = (...args) => (calls.push(args), 80);
  const completion = { ...request(), home: stateDir };
  startBotobCompletion("/Applications/tmb-dev", completion, start);
  startBotobCompletion("tmb-dev", completion, start);
  startBotobCompletion(null, completion, start);
  expect(calls).toEqual([[
    "/Applications/tmb-dev", ["complete-botob-enrollment", hostSessionId, String(occurredMs)],
    { HOME: stateDir, TMB_STATE_DIR: stateDir, TMB_NO_UPDATE: "1" }, project.dir,
  ]]);
});

test("waits for the exact result and consumes it once across concurrent completions", async () => {
  let now = occurredMs;
  const sleeping: (() => void)[] = [];
  const clock = { now: () => now, sleep: () => {
    if (sleeping.length < 2) return new Promise<void>(resolve => sleeping.push(resolve));
    now += 15_000;
    return Promise.resolve();
  } };
  const first = completeBotobEnrollment(request(), clock);
  const competing = completeBotobEnrollment(request(), clock);
  expect(sleeping).toHaveLength(2);
  writeResult();
  sleeping.forEach(resume => resume());
  expect((await Promise.all([first, competing])).filter(Boolean)).toHaveLength(1);
  expect(binding()).toMatchObject({ hostSessionId, name, bindingRef: reference });
  expect(existsSync(resultFile)).toBe(false);
});

test("stops waiting when the bounded completion window expires", async () => {
  let now = occurredMs;
  let sleeps = 0;
  expect(await completeBotobEnrollment(request(), {
    now: () => now,
    sleep: async ms => { now += ms; sleeps++; },
  })).toBe(false);
  expect(sleeps).toBe(150);
  expect(now).toBe(occurredMs + 15_000);
  expect(binding()).toBeNull();
});

test("rechecks project opt-in after a result appears", async () => {
  expect(await completeBotobEnrollment(request(), {
    sleep: async () => {
      project.set("botob", { enabled: false });
      writeResult();
    },
  })).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();
});

test.each([
  ["mismatched scope", () => ({ scope: stateDir })],
  ["expired", () => ({ occurredMs: occurredMs - 6 * 60_000 })],
])("ignores %s evidence", async (_name, overrides) => {
  writeResult(overrides());
  expect(await completeBotobEnrollment(request())).toBe(false);
  expect(binding()).toBeNull();
});

test("refuses to read a project record through a directory alias", async () => {
  const alias = path.join(stateDir, "other-project");
  symlinkSync(project.dir, alias, "dir");
  writeResult();
  expect(await completeBotobEnrollment({ ...request(), projectDir: alias })).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();
});

test("an older result cannot replace a newer binding", async () => {
  project.store.botobDelivery.saveBinding({
    sessionId, hostSessionId, name, scope: project.dir, bindingRef: "b".repeat(32),
    verifiedAt: new Date(occurredMs + 1).toISOString(),
  });
  writeResult();
  expect(await completeBotobEnrollment(request())).toBe(false);
  expect(binding()?.bindingRef).toBe("b".repeat(32));
});

test("the hidden command persists a valid result and ignores an unknown role marker", async () => {
  const runtime = {
    compiled: true, ports: { platform: "darwin" },
    cwd: () => project.dir,
    updaterOptions: () => ({ program: { channel: "dev" }, stateDir }),
  };
  const args = [hostSessionId, String(occurredMs)];
  writeResult();
  const worker = { ...runtime, env: { TMB_START_UNKNOWN_ROLE: "" } } as unknown as Runtime;
  expect(await new BotobCompletionCommand(worker).run(args)).toBe(0);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();

  const completion = { ...runtime, env: {} } as unknown as Runtime;
  expect(await new BotobCompletionCommand(completion).run(args)).toBe(0);
  expect(binding()).toMatchObject({ hostSessionId, bindingRef: reference });
});
