import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BotobCompletionCommand } from "../../../src/cli/commands/botob-completion.ts";
import type { Runtime } from "../../../src/cli/program/runtime.ts";
import { completeBotobEnrollment, startBotobCompletion } from "../../../src/cli/program/botob-completion.ts";
import { ChatRefusal, type KeptRefusal, refusalText } from "../../../src/cli/program/botob-refusals.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { claudeEnrollmentAnswer, placeSharedBtb } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const hostSessionId = "00000000-0000-4000-8000-000000000001";
const name = `codex-${hostSessionId}`;
const reference = "a".repeat(32);
let project: TestRecord;
let stateDir: string;
let sessionId: string;
let occurredMs: number;
let resultFile: string;
let botobHome: string;
const nonce = "e".repeat(32);

beforeEach(() => {
  project = openRecord({ host_roles: { codex: "planner" } });
  stateDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-completion-")));
  const managedDir = path.join(stateDir, "botob-releases");
  for (const dir of ["", "enrollment", "enrollment/results"]) mkdirSync(path.join(managedDir, dir), { mode: 0o700 });
  botobHome = path.join(stateDir, ".btb");
  resultFile = resultAt(botobHome);
  sessionId = project.store.openSession({ host: "codex", hostSessionId, role: "planner" });
  occurredMs = Date.now();
});

afterEach(() => {
  project.close();
  rmSync(stateDir, { recursive: true, force: true });
});

const request = () => ({ stateDir, projectDir: project.dir, hostSessionId, occurredMs, botobHome, nonce });
const resultAt = (home: string) => path.join(stateDir, "botob-releases", "enrollment", "results",
  `${hostSessionId}-${createHash("sha256").update(project.dir + "\0" + home).digest("hex")}.json`);
const binding = () => project.store.botobDelivery.getBinding(sessionId);
function fastClock() {
  let now = occurredMs;
  return { now: () => now, sleep: async (ms: number) => { now += ms; } };
}

function writeResult(overrides = {}, home = botobHome) {
  writeFileSync(resultAt(home), JSON.stringify({ version: 2, scope: project.dir, sessionId: hostSessionId, name, bindingRef: reference, occurredMs, nonce, botobHome: home, ...overrides }), { mode: 0o600 });
}

test("launches the installed executable in the exact project with a minimal environment", () => {
  const calls: unknown[][] = [];
  const start: NonNullable<Parameters<typeof startBotobCompletion>[2]> = (...args) => (calls.push(args), 80);
  const completion = { ...request(), home: stateDir };
  startBotobCompletion("/Applications/tmb-dev", completion, start);
  startBotobCompletion("tmb-dev", completion, start);
  startBotobCompletion(null, completion, start);
  expect(calls).toEqual([[
    "/Applications/tmb-dev", ["complete-botob-enrollment", hostSessionId, String(occurredMs), nonce],
    { HOME: stateDir, BTB_HOME: botobHome, TMB_STATE_DIR: stateDir, TMB_NO_UPDATE: "1" }, project.dir,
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

test.skipIf(process.platform !== "darwin")("a program replaced after it enrolled changes nothing for the result, and completion never runs it", async () => {
  const btb = placeSharedBtb(stateDir);
  const clock = fastClock();
  expect(await completeBotobEnrollment(request(), { ...clock, sleep: async ms => {
    btb.replace();
    writeResult();
    await clock.sleep(ms);
  } })).toBe(true);
  expect(binding()?.bindingRef).toBe(reference);
  expect(btb.calls()).toEqual([]);
});

test("an enrollment that a replaced program stopped leaves no result and no binding, and the next attempt binds", async () => {
  expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
  expect(binding()).toBeNull();
  const next = { nonce: "f".repeat(32), occurredMs: Date.now() };
  writeResult(next);
  expect(await completeBotobEnrollment({ ...request(), ...next })).toBe(true);
  expect(binding()?.bindingRef).toBe(reference);
});

test("another BoToB home cannot claim this conversation's pending result", async () => {
  const alternateHome = path.join(stateDir, "other-store");
  writeResult();
  let now = occurredMs;
  expect(await completeBotobEnrollment({ ...request(), botobHome: alternateHome }, {
    now: () => now,
    sleep: async ms => { now += ms; },
  })).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();
});

test("overlapping homes and attempts consume only their own pending result", async () => {
  const alternateHome = path.join(stateDir, "store-é");
  const newerNonce = "f".repeat(32);
  writeResult({ nonce: newerNonce });
  writeResult({}, alternateHome);
  expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  expect(await completeBotobEnrollment({ ...request(), botobHome: alternateHome })).toBe(true);
  expect(existsSync(resultAt(alternateHome))).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  await completeBotobEnrollment({ ...request(), nonce: newerNonce }, fastClock());
  expect(existsSync(resultFile)).toBe(false);
});

test("waits for the requested attempt while the previous result is pending", async () => {
  const priorNonce = "d".repeat(32);
  writeResult({ nonce: priorNonce, occurredMs: occurredMs - 1 });
  const clock = fastClock();
  expect(await completeBotobEnrollment(request(), {
    ...clock,
    sleep: async ms => {
      expect(binding()).toBeNull();
      expect(existsSync(resultFile)).toBe(true);
      writeResult();
      await clock.sleep(ms);
    },
  })).toBe(true);
  expect(binding()?.bindingRef).toBe(reference);
  expect(existsSync(resultFile)).toBe(false);
});

test("retries an exact result while its native writer still holds the lock", async () => {
  const lock = botobHome + ".tmb-writer.lock";
  mkdirSync(lock, { mode: 0o700 });
  writeResult();
  const clock = fastClock();
  expect(await completeBotobEnrollment(request(), {
    ...clock,
    sleep: async ms => {
      expect(existsSync(resultFile)).toBe(true);
      expect(binding()).toBeNull();
      rmSync(lock, { recursive: true });
      await clock.sleep(ms);
    },
  })).toBe(true);
  expect(existsSync(resultFile)).toBe(false);
});

/** Holds the writer's lock until `action`, which runs once `heldMs` have passed on a clock that moves in big steps. */
function busyWriter(heldMs: number, action: () => void) {
  mkdirSync(botobHome + ".tmb-writer.lock", { mode: 0o700 });
  let now = occurredMs;
  let isHeld = true;
  return { now: () => now, sleep: async () => {
    expect(binding()).toBeNull();
    now += 5_000;
    if (!isHeld || now < occurredMs + heldMs) return;
    isHeld = false;
    action();
  } };
}
const releaseWriter = () => rmSync(botobHome + ".tmb-writer.lock", { recursive: true });

test.each([20_000, 55_000])("stores a result that arrived in time once a writer that held the lock for %d ms is done", async heldMs => {
  writeResult();
  expect(await completeBotobEnrollment(request(), busyWriter(heldMs, releaseWriter))).toBe(true);
  expect(binding()?.bindingRef).toBe(reference);
  expect(existsSync(resultFile)).toBe(false);
});

test.each([
  ["the writer is busy for 60 seconds", 60_000, () => undefined, 60_000],
  ["another process took the result", 20_000, () => { rmSync(resultFile); releaseWriter(); }, 20_000],
])("stops storing an arrived result when %s", async (_name, heldMs, action, endsMs) => {
  writeResult();
  const clock = busyWriter(heldMs, action);
  expect(await completeBotobEnrollment(request(), clock)).toBe(false);
  expect(clock.now()).toBe(occurredMs + endsMs);
  expect(binding()).toBeNull();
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

test("rechecks the session after a result appears", async () => {
  expect(await completeBotobEnrollment(request(), {
    sleep: async () => {
      project.set("host_roles", { codex: "reviewer" });
      writeResult();
    },
  })).toBe(false);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();
});

test.each([
  ["mismatched scope", () => ({ scope: stateDir })],
  ["mismatched home", () => ({ botobHome: stateDir })],
  ["unscoped format", () => ({ version: 1 })],
  ["expired", () => ({ occurredMs: occurredMs - 6 * 60_000 })],
])("ignores %s evidence", async (_name, overrides) => {
  writeResult(overrides());
  expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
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
  expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
  expect(binding()?.bindingRef).toBe("b".repeat(32));
});

test("the hidden command persists a valid result and ignores an unknown role marker", async () => {
  const runtime = {
    compiled: true, ports: { platform: "darwin" },
    cwd: () => project.dir,
    updaterOptions: () => ({ program: { channel: "dev" }, stateDir }),
  };
  const args = [hostSessionId, String(occurredMs), nonce];
  writeResult();
  const worker = { ...runtime, env: { TMB_START_UNKNOWN_ROLE: "" } } as unknown as Runtime;
  expect(await new BotobCompletionCommand(worker).run(args)).toBe(0);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();

  const completion = { ...runtime, env: { BTB_HOME: botobHome } } as unknown as Runtime;
  const memory = path.join(stateDir, "botob-releases", "botob-home.json");
  writeFileSync(memory, JSON.stringify({ botobHome: path.join(stateDir, "other") }), { mode: 0o600 });
  expect(await new BotobCompletionCommand(completion).run(args)).toBe(0);
  expect(existsSync(resultFile)).toBe(true);
  expect(binding()).toBeNull();
  rmSync(memory);

  expect(await new BotobCompletionCommand(completion).run(args)).toBe(0);
  expect(binding()).toMatchObject({ hostSessionId, bindingRef: reference });
});

describe("the answer a shared program in place of a Claude Code hook writes", () => {
  let answerFile: string;
  let refusal: ChatRefusal;
  const claudeBinding = () => project.store.botobDelivery.getBinding(project.store.sessionOf("claude-code", hostSessionId)!.id);
  const answer = (over: object = {}) => writeFileSync(answerFile, JSON.stringify({ ...claudeEnrollmentAnswer(hostSessionId, reference), ...over }));

  beforeEach(() => {
    project.set("host_roles", { codex: "planner", "claude-code": "planner" });
    project.store.openSession({ host: "claude-code", hostSessionId, role: "planner", launchFolder: "." });
    refusal = new ChatRefusal(path.join(stateDir, "botob-releases"), "claude-code", hostSessionId);
    refusal.keep({ count: 1, at: occurredMs, reason: "no_answer", program: "p" });
    answerFile = path.join(path.dirname(resultFile), `claude-code-${hostSessionId}-${nonce}.json`);
    writeFileSync(answerFile, "", { mode: 0o600 });
  });

  test("is waited for while it is empty or half written, then recorded at the time it was written, and removed", async () => {
    const clock = fastClock();
    let waits = 0;
    let writtenAt = "";
    expect(await completeBotobEnrollment(request(), { ...clock, sleep: async (ms) => {
      if (++waits === 1) writeFileSync(answerFile, '{"version":2,');
      else {
        answer();
        writtenAt = statSync(answerFile).mtime.toISOString();
      }
      await clock.sleep(ms);
    } })).toBe(true);
    expect(claudeBinding()).toMatchObject({ hostSessionId, name: `cc-${hostSessionId}`, bindingRef: reference, scope: project.dir, verifiedAt: writtenAt });
    expect(binding()).toBeNull();
    expect(existsSync(answerFile)).toBe(false);
    expect(refusal.read()).toBeNull();
  });

  test.each([["a name somebody chose", "Desk_1.a"], ["a name made from another chat's id", "cc-00000000-0000-4000-8000-000000000002"]])("is recorded with %s as BoToB gives it", async (_name, given) => {
    answer({ name: given });
    expect(await completeBotobEnrollment(request(), fastClock())).toBe(true);
    expect(claudeBinding()).toMatchObject({ hostSessionId, name: given, bindingRef: reference });
  });

  test.each([["is recorded for a session with no launch folder, as a prompt recorded it first", null, true], ["is not recorded for a session with a subfolder as its launch folder", "src", false]])("%s", async (_name, launchFolder, isRecorded) => {
    const other = "00000000-0000-4000-8000-000000000003";
    const session = project.store.openSession({ host: "claude-code", hostSessionId: other, role: "planner", launchFolder });
    writeFileSync(path.join(path.dirname(answerFile), `claude-code-${other}-${nonce}.json`), JSON.stringify(claudeEnrollmentAnswer(other, reference)), { mode: 0o600 });
    expect(await completeBotobEnrollment({ ...request(), hostSessionId: other }, fastClock())).toBe(isRecorded);
    expect(project.store.botobDelivery.getBinding(session)?.name).toBe(isRecorded ? `cc-${other}` : undefined);
  });

  test.each<[string, object, KeptRefusal["reason"]]>([
    ["a code of BoToB", { error: "binding_conflict" }, "binding_conflict"],
    ["words of its own", { error: "no, /Users/somebody" }, "refused"],
    ["no code", {}, "refused"],
  ])("with %s, a refusal is kept by its reason code alone, for the try that got it", async (_name, over, reason) => {
    answer({ result: "error", ...over });
    await completeBotobEnrollment(request(), fastClock());
    expect(refusal.read()).toEqual({ sessionId: hostSessionId, count: 1, at: occurredMs, reason, program: "p" });

    refusal.keep({ count: 2, at: occurredMs + 1, reason: "no_answer", program: "p" });
    writeFileSync(answerFile, "", { mode: 0o600 });
    answer({ result: "error", ...over });
    await completeBotobEnrollment(request(), fastClock());
    expect(refusal.read()).toMatchObject({ count: 2, reason: "no_answer" });
  });

  test("with a name that a newer chat holds is not recorded, and the kept reason says so", async () => {
    const other = "00000000-0000-4000-8000-000000000002";
    const holder = project.store.openSession({ host: "claude-code", hostSessionId: other, role: "planner", launchFolder: "." });
    const held = { sessionId: holder, hostSessionId: other, name: "desk-a", scope: project.dir, bindingRef: "b".repeat(32), verifiedAt: new Date(occurredMs + 60_000).toISOString() };
    project.store.botobDelivery.saveBinding(held);
    answer({ name: "desk-a" });
    expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
    expect([claudeBinding(), project.store.botobDelivery.getBinding(holder)]).toEqual([null, held]);
    expect(refusal.read()).toMatchObject({ count: 1, reason: "name_moved" });
    expect(refusalText(refusal.read()!)).toBe("The name that BoToB gave the chat belongs to a newer chat now.");
  });

  test("that refuses a chat registered a moment before changes no binding and counts as no failure", async () => {
    const session = project.store.sessionOf("claude-code", hostSessionId)!;
    project.store.botobDelivery.saveBinding({ sessionId: session.id, hostSessionId, name: `cc-${hostSessionId}`, scope: project.dir, bindingRef: reference, verifiedAt: new Date().toISOString() });
    const saved = claudeBinding();
    answer({ result: "error", error: "session_unverified" });
    expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
    expect(claudeBinding()).toEqual(saved);
    expect(refusal.read()).toBeNull();
  });

  test.each<[string, object]>([
    ["another version", { version: 1 }],
    ["a refusal", { result: "error" }],
    ["another host", { host_app: "codex" }],
    ["another session", { session_id: "00000000-0000-4000-8000-000000000002" }],
    ["a name with a space", { name: "desk a" }],
    ["a name that is too long", { name: "a".repeat(65) }],
    ["the name of BoToB itself", { name: "BTB" }],
    ["no name", { name: undefined }],
    ["no binding", { bound: false }],
    ["no reference", { binding_ref: undefined }],
    ["a reference of another shape", { binding_ref: "B".repeat(32) }],
  ])("is dropped at once for %s", async (_name, over) => {
    answer(over);
    const clock = fastClock();
    expect(await completeBotobEnrollment(request(), clock)).toBe(false);
    expect([claudeBinding(), existsSync(answerFile), clock.now()]).toEqual([null, false, occurredMs]);
  });

  test("is dropped when others can read it, when nothing came in time, and when the chat is no planner any more", async () => {
    answer();
    chmodSync(answerFile, 0o644);
    expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
    expect(existsSync(answerFile)).toBe(false);

    writeFileSync(answerFile, "", { mode: 0o600 });
    const clock = fastClock();
    expect(await completeBotobEnrollment(request(), clock)).toBe(false);
    expect([existsSync(answerFile), clock.now()]).toEqual([false, occurredMs + 15_000]);
    expect(refusal.read()).toMatchObject({ count: 1, reason: "no_answer" });

    writeFileSync(answerFile, "", { mode: 0o600 });
    answer();
    project.set("host_roles", { codex: "planner", "claude-code": "reviewer" });
    expect(await completeBotobEnrollment(request(), fastClock())).toBe(false);
    expect([claudeBinding(), existsSync(answerFile)]).toEqual([null, false]);
    expect(refusal.read()).toMatchObject({ count: 1, reason: "not_recorded" });
  });
});
