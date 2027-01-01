import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobEnrollmentHandoff } from "../../../src/cli/program/botob-enrollment-helper.ts";
import { completeBotobEnrollment } from "../../../src/cli/program/botob-completion.ts";
import { prepareBotobEnrollment } from "../../../src/cli/program/botob-lifecycle.ts";
import { setupBotobForTerminal } from "../../../src/cli/program/botob-setup.ts";
import type { Runtime } from "../../../src/cli/program/runtime.ts";
import { managedBotobProvider } from "../../../src/cli/program/botob-provider.ts";
import { botobServiceIdentity } from "../../../src/cli/program/botob-runtime.ts";
import { HOST_ADAPTERS, openRecord, type TestRecord } from "../../lib/record.ts";
import { builtEnrollmentHelper, enrollmentAnswer, placeSharedBtb, startCodex } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);
const HOST_SESSIONS = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
] as const;
const [, FIRST, SECOND] = HOST_SESSIONS;
const settings = { enabled: true, deliver_requests: true };
const bindingRef = "1".repeat(32);
let project: TestRecord;
let scratch: string;
let managedDir: string;
let ids: Map<string, string>;

beforeEach(() => {
  project = openRecord({ host_roles: { codex: "planner" }, botob: settings });
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-first-turn-")));
  managedDir = path.join(scratch, "botob-releases");
  for (const dir of ["", "enrollment", "enrollment/results", "services"]) {
    mkdirSync(path.join(managedDir, dir), { mode: 0o700 });
  }
  writeFileSync(botobServiceIdentity(managedDir, project.dir, path.join(scratch, ".btb"))!.credentialFile, "2".repeat(32), { mode: 0o600 });
  ids = new Map(HOST_SESSIONS.map(hostSessionId => [hostSessionId, project.store.openSession({ host: "codex", hostSessionId, role: "planner" })]));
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

/** Consumes what the enrollment of the session left, and tells whether the session is bound then. */
function enrolls(hostSessionId: string): boolean {
  const { store, dir } = project;
  managedBotobProvider({ projectDir: dir, stateDir: scratch, installedDev: true, env: { HOME: scratch } })!.consumeEnrollment!(store, store.getSession(ids.get(hostSessionId)!)!, dir);
  return store.botobDelivery.getBinding(ids.get(hostSessionId)!) !== null;
}

test("a session consumes its own matching result only", () => {
  const files = HOST_SESSIONS.map(id => writeResult(id));
  expect(enrolls(FIRST)).toBe(true);
  expect(files.map(existsSync)).toEqual([true, false, true]);
});

test.skipIf(process.platform !== "darwin")("the built helper enrolls a session through the shared program, and only that session is bound", async () => {
  const botobHome = path.join(scratch, ".btb");
  const btb = placeSharedBtb(scratch);
  btb.answer("enroll", enrollmentAnswer(FIRST, bindingRef));
  writeFileSync(botobServiceIdentity(managedDir, project.dir, botobHome)!.credentialFile + ".enrollment", "", { mode: 0o600 });
  const helper = path.join(managedDir, "enrollment", "tmb-codex-enrollment");
  copyFileSync(builtEnrollmentHelper(), helper);
  chmodSync(helper, 0o700);
  const sessions = path.join(scratch, ".codex", "sessions");
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const rollout = path.join(sessions, `rollout-first-${FIRST}.jsonl`);
  writeFileSync(rollout, JSON.stringify({ type: "session_meta", payload: { id: FIRST, cwd: project.dir, originator: "codex-tui", source: "cli", thread_source: "user" } }) + "\n", { mode: 0o600 });

  const codex = await startCodex(project.dir, { HOME: scratch, BTB_HOME: botobHome });
  const handoff = botobEnrollmentHandoff({
    managedDir, home: scratch, executable: btb.program, scope: project.dir, botobHome, sessionId: FIRST, event: "UserPromptSubmit", occurredMs: Date.now(), rollout,
  }, () => helper);
  await codex.run(handoff!.args);
  expect(HOST_SESSIONS.map(enrolls)).toEqual([false, true, false]);
  expect(btb.calls().map(({ args }) => args)).toEqual(["runtime --json", "capabilities --json", "enroll --json --host codex --binding-ref --no-migrate"]);
});

test("a completed enrollment stays bound after six idle minutes", async () => {
  const occurredMs = Date.now();
  writeResult(FIRST, { occurredMs });
  expect(await completeBotobEnrollment({ stateDir: scratch, projectDir: project.dir, hostSessionId: FIRST, occurredMs, botobHome: path.join(scratch, ".btb"), nonce: "e".repeat(32) })).toBe(true);
  const clock = spyOn(Date, "now").mockReturnValue(occurredMs + 6 * 60_000);
  try {
    expect(enrolls(FIRST)).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

test("expired and mismatched results bind nothing, but a fresh result can after a six-minute gap", () => {
  writeResult(FIRST, { occurredMs: Date.now() - 6 * 60_000 });
  writeResult(SECOND, { sessionId: FIRST });
  expect([FIRST, SECOND].map(enrolls)).toEqual([false, false]);
  writeResult(FIRST);
  expect(enrolls(FIRST)).toBe(true);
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
