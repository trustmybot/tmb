import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { Runtime, consumeBotobEnrollmentResult, managedBotobProvider, prepareBotobEnrollment } from "../../../src/cli/program/index.ts";
import { botobEnrollmentHandoff } from "../../../src/cli/program/botob-enrollment-helper.ts";
import { botobServiceIdentity } from "../../../src/cli/program/botob-runtime.ts";
import { type GraphReads } from "../../../src/dashboard/graph/index.ts";
import { RequestGuard, type RouteRequest } from "../../../src/dashboard/http/index.ts";
import { type PullRequestRefresher, RecordQueries } from "../../../src/dashboard/record/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/index.ts";
import { type BotobServiceProvider, dispatchBotobWakes } from "../../../src/engine/index.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord, runTool, type TestRecord, withRecordAt } from "../../lib/record.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";
import { executableIn } from "../../lib/stand-in-process.ts";
import { askToolServer } from "../../lib/tool-server.ts";

setDefaultTimeout(30_000);

type Host = "claude-code" | "codex";
type Env = Record<string, string | undefined>;

let scratch: string;
let btb: StandInBtb;
let project: string;

/** A project whose record holds the setting as given; none leaves it unset. */
function newProject(name: string, enabled?: boolean): string {
  const folder = path.join(scratch, name);
  mkdirSync(folder);
  const record = openRecord({ host_roles: { "claude-code": "planner", codex: "planner" }, sync: { enabled: false }, ...(enabled === undefined ? {} : { botob: { enabled } }) }, folder);
  record.close();
  return folder;
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-hook-")));
  btb = standInBtb(scratch);
  project = newProject("project", true);
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** The environment of a session with the stand-in client on PATH, and nothing of the session that runs these tests. */
function environment(over: Env): Env {
  const env: Env = { ...process.env, TMB_NO_UPDATE: "1", PATH: `${btb.bin}${path.delimiter}${process.env.PATH}`, ...over };
  // What the session or the role that runs these tests has set.
  for (const name of Object.keys(env)) if (/^(CLAUDE_CODE_(SESSION_ID|ENTRYPOINT)|CODEX_THREAD_ID|TMB_(UNATTENDED|START_\w+|LOCAL_\w+))$/.test(name) && !(name in over)) delete env[name];
  return env;
}

function tmb(args: string[], cwd: string, over: Env = {}, input = ""): Promise<string> {
  const env = environment(over);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"], timeout: 25_000 });
    let [out, err] = ["", ""];
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    child.on("close", (code) => (code === 0 && err === "" ? resolve(out) : reject(new Error(`tmb ${args.join(" ")} exited ${code}: ${err}`))));
    child.stdin.end(input);
  });
}

const hook = (host: Host, name: string, input: Record<string, unknown>, env: Env = {}) => tmb(["hook", name, "--host", host], String(input.cwd), env, JSON.stringify(input));

/** A prompt in Claude Code's command line, unless `env` or `extra` says otherwise. */
const claudePrompt = (session: string, { env = {}, extra = {}, folder = project }: { env?: Env; extra?: object; folder?: string } = {}) =>
  hook("claude-code", "user-prompt-submit", { session_id: session, cwd: folder, hook_event_name: "UserPromptSubmit", prompt: "hi", ...extra }, { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: session, ...env });

/** A prompt in a Codex thread whose rollout opens with `meta`; none writes no rollout. */
function codexPrompt(session: string, meta: object | null, env: Env = {}): Promise<string> {
  const rollout = path.join(scratch, `rollout-${session}.jsonl`);
  if (meta !== null) writeFileSync(rollout, `${JSON.stringify({ timestamp: "2026-01-02T03:04:05.000Z", type: "session_meta", payload: { id: session, originator: "codex-tui", source: "cli", thread_source: "user", ...meta } })}\n`);
  return hook("codex", "user-prompt-submit", { session_id: session, turn_id: "t", transcript_path: rollout, cwd: project, hook_event_name: "UserPromptSubmit", model: "gpt-6-luna", prompt: "hi" }, { CODEX_THREAD_ID: session, ...env });
}

const filesOf = (folder = project) => (existsSync(path.join(folder, ".tmb", "botob")) ? readdirSync(path.join(folder, ".tmb", "botob")) : []);
const list = async (folder = project) => JSON.parse(await tmb(["session", "list", "--json"], folder)) as { address: string; botob?: { state: string; verified_at?: string } }[];
const standings = async (folder = project) => (await list(folder)).map(({ botob }) => botob?.state).sort();

const plannerGuidance = /^Use the following tmb Planner guidance\. It supersedes earlier tmb Planner guidance\./;
const claudeGuidance = {
  hookSpecificOutput: {
    hookEventName: "UserPromptSubmit",
    additionalContext: expect.stringMatching(plannerGuidance),
  },
};

describe("a source run with the setting unset or off", () => {
  test.each([["absent", undefined], ["false", false]])("%s: no client call, no file, and only one Planner guidance refresh", async (name, enabled) => {
    const off = newProject(`setting-${name}`, enabled);
    expect(JSON.parse(await claudePrompt("chat", { folder: off }))).toEqual(claudeGuidance);
    expect(await claudePrompt("chat", { folder: off })).toBe("");
    expect(btb.calls()).toEqual([]);
    expect(filesOf(off)).toEqual([]);
    expect(await list(off)).toEqual([{ address: "claude-code", shown_name: null, host: "claude-code", state: "at_work" }] as never);
    expect(await tmb(["session", "list"], off)).toBe("claude-code  claude-code  at work\n");
  });
});

describe("ordinary hooks without a managed enrollment helper", () => {
  test("Claude refreshes Planner guidance once with no model-run join or PATH call", async () => {
    expect(JSON.parse(await claudePrompt("chat"))).toEqual(claudeGuidance);
    expect(await claudePrompt("chat")).toBe("");
    expect(await standings()).toEqual([undefined]);
    expect(btb.calls()).toEqual([]);
    expect(filesOf()).toEqual([]);
  });

  test.each([
    { originator: "Codex Desktop", source: "vscode" },
    { originator: "codex-tui", source: "cli" },
  ])("Codex refreshes Planner guidance once with no model-run join or PATH call", async meta => {
    expect(await codexPrompt("chat", meta)).toMatch(plannerGuidance);
    expect(await codexPrompt("chat", meta)).toBe("");
    expect(await standings()).toEqual([undefined]);
    expect(btb.calls()).toEqual([]);
    expect(filesOf()).toEqual([]);
  });
});

describe("managed Codex enrollment", () => {
  const sessionId = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
  const reference = "a".repeat(32);
  const adapter = adapterById("codex");

  function fixture({ dir = project, event = "UserPromptSubmit", meta = {}, hook = {}, env = {}, role = "planner",
      trusted = true, ready = true, integrationNoMigrate = true, supported = true, channel = "dev", compiled = true, age = 0, launchFolder = ".",
      chatId = sessionId, rolloutId = chatId, page, ppid = 42, compacted = false, codexHome = path.join(scratch, "home", ".codex") }: {
    dir?: string; event?: string; meta?: object; hook?: object; env?: Env; role?: string;
    chatId?: string; rolloutId?: string; page?: string; ppid?: number; compacted?: boolean; codexHome?: string;
    trusted?: boolean; ready?: boolean; integrationNoMigrate?: boolean; supported?: boolean; channel?: "dev" | "stable"; compiled?: boolean; age?: number; launchFolder?: string | null;
  } = {}) {
    const home = path.join(scratch, "home");
    const stateDir = path.join(home, "state");
    const sessions = path.join(codexHome, "sessions");
    const managedDir = path.join(stateDir, "botob-releases");
    const executable = path.join(managedDir, "0.1.0-dev.22.gh22-arm64", "btb");
    const results = path.join(managedDir, "enrollment", "results");
    mkdirSync(results, { recursive: true, mode: 0o700 });
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    const rollout = path.join(sessions, `rollout-fixture-${rolloutId}${page === undefined ? "" : `_${page}`}.jsonl`);
    writeFileSync(rollout, JSON.stringify({
      type: "session_meta", payload: { id: rolloutId, cwd: dir, originator: "codex-tui", source: "cli", thread_source: "user", ...meta },
    }) + "\n", { mode: 0o600 });
    if (compacted) writeFileSync(rollout, JSON.stringify({ type: "compacted", payload: { message: "Summary" } }) + "\n", { flag: "a" });
    withRecordAt(dir, store => store.openSession({ host: "codex", hostSessionId: chatId, role, launchFolder }));
    const runtime = new Runtime({
      main: compiled ? "/$bunfs/root/tmb" : CLI_ENTRY, env: { HOME: home, CODEX_THREAD_ID: chatId, ...env },
      cwd: () => dir, ppid, platform: supported ? "darwin" : "linux", stderr: process.stderr, stdout: process.stdout,
      stdin: process.stdin, execPath: process.execPath, pid: process.pid, readStdin: async () => "",
      once: () => {}, exit: () => {},
    });
    const options = runtime.updaterOptions();
    runtime.updaterOptions = () => ({ ...options, stateDir, program: { name: "tmb-dev", channel } });
    const occurredMs = Date.now() - age;
    const source = JSON.stringify({ session_id: chatId, cwd: dir, transcript_path: rollout, hook_event_name: event, ...hook });
    const calls = { probes: 0, handoffs: [] as unknown[], completions: 0 };
    const helper = path.join(managedDir, "enrollment", "tmb-codex-enrollment");
    const prepare = (ports: Parameters<typeof prepareBotobEnrollment>[5] = {}) => prepareBotobEnrollment(
      runtime, adapter, event === "SessionStart" ? "session-start" : "user-prompt-submit", source, occurredMs, {
        trustedParent: pid => trusted && pid === ppid,
        onPrepared: () => { calls.completions++; },
        ...ports,
      },
    );
    const outcome = (fixtureHandoff?: typeof botobEnrollmentHandoff) => prepare({
      inspect: () => {
        calls.probes++;
        return ready
          ? { status: "ready", integrationNoMigrate, managedDir, executable, version: "0.1.0-dev.22.gh22", buildId: "fixture", supportedSchema: 14, storeSchema: 14, server: { state: "absent" } }
          : { status: "blocked", reason: "Store schema differs." };
      },
      handoff: input => {
        calls.handoffs.push(input);
        return fixtureHandoff ? fixtureHandoff(input) : { helper, args: [helper, "e".repeat(32)] };
      },
    });
    const resultFile = path.join(results, `${chatId}-${createHash("sha256").update(dir + "\0" + (env.BTB_HOME ?? path.join(home, ".btb"))).digest("hex")}.json`);
    const writeResult = (patch = {}) => writeFileSync(resultFile, JSON.stringify({
      version: 2, scope: dir, botobHome: env.BTB_HOME ?? path.join(home, ".btb"), nonce: "e".repeat(32), sessionId: chatId, name: `codex-${chatId}`, bindingRef: reference, occurredMs, ...patch,
    }), { mode: 0o600 });
    const recordId = () => withRecordAt(dir, store => store.sessionOf("codex", chatId)!.id);
    const binding = () => withRecordAt(dir, store => store.botobDelivery.getBinding(store.sessionOf("codex", chatId)!.id));
    return { calls, outcome, prepare, occurredMs, home, codexHome, managedDir, executable, helper, results, resultFile, rollout, writeResult, binding, recordId };
  }

  test("the default enrollment refuses a chat without an active pin and leaves its pending result alone", () => {
    const f = fixture({ event: "SessionStart" });
    f.writeResult();
    expect(f.prepare()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(f.binding()).toBeNull();
    expect(existsSync(f.resultFile)).toBe(true);
    expect(readdirSync(f.results)).toEqual([path.basename(f.resultFile)]);
  });

  /** Selects a build whose client logs the BoToB folder of each call. */
  function stageLoggingClient(f: { home: string; managedDir: string }) {
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const version = "0.1.0-dev.23.gh23";
    const buildId = "a".repeat(40);
    const release = path.join(f.managedDir, `${version}-${arch}`);
    const client = path.join(release, "btb");
    const source = path.join(f.home, "client.c");
    mkdirSync(release, { mode: 0o700 });
    const report = (result: string, fields: object) => JSON.stringify(JSON.stringify({ version: 1, result, ...fields }));
    const capabilities = report("capabilities", { capabilities: [
      "enrollment", "integration_enrollment", "enrollment_binding_references", "service_notifications",
      "service_notification_directories", "service_receipts", "integration_no_migrate_v1",
    ] });
    const runtime = report("runtime", {
      client: { version, build_id: buildId, supported_schema: 14 },
      store: { state: "present", schema: 14 },
      server: { state: "absent" },
      compatibility: { client_store: "compatible", server_store: "not_applicable" },
    });
    writeFileSync(source, `
      #include <stdio.h>
      #include <stdlib.h>
      #include <string.h>
      int main(int argc, char **argv) {
        char name[4096];
        snprintf(name, sizeof name, "%s/client.log", getenv("HOME"));
        FILE *log = fopen(name, "a");
        fprintf(log, "%s\\n", getenv("BTB_HOME"));
        fclose(log);
        if (argc != 3 || strcmp(argv[2], "--json")) return 1;
        if (!strcmp(argv[1], "capabilities")) puts(${capabilities});
        else if (!strcmp(argv[1], "runtime")) puts(${runtime});
        else return 1;
        return 0;
      }
    `);
    const built = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-arch", arch === "arm64" ? arch : "x86_64", source, "-o", client]);
    expect(built.exitCode).toBe(0);
    chmodSync(client, 0o700);
    const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const executableSha256 = sha256(readFileSync(client));
    writeFileSync(path.join(release, "release.json"), JSON.stringify({
      version, commit: buildId, arch, archiveId: 1, checksumId: 2, archiveDigest: null, checksumDigest: null, executableSha256,
    }), { mode: 0o600 });
    writeFileSync(path.join(f.managedDir, `selection-${arch}.json`), JSON.stringify({ version }));
    const calls = () => (existsSync(path.join(f.home, "client.log")) ? readFileSync(path.join(f.home, "client.log"), "utf8").trim().split("\n") : []);
    return { arch, version, buildId, client, executableSha256, sha256, calls };
  }

  test.skipIf(process.platform !== "darwin")("the default hook activates the selected build by itself, retries after a busy writer, and still needs enrollment approval", () => {
    const f = fixture({ event: "SessionStart" });
    const off = fixture({ event: "SessionStart", dir: newProject("off-with-selection", false) });
    const optedOut = fixture({ event: "SessionStart", env: { TMB_NO_BOTOB_INSTALL: "1" } });
    const botobHome = path.join(f.home, ".btb");
    const { arch, version, buildId, client, executableSha256, sha256 } = stageLoggingClient(f);
    const pinFile = botobHome + ".tmb-active.json";
    const writerLock = botobHome + ".tmb-writer.lock";
    const marker = botobServiceIdentity(f.managedDir, project, botobHome)!.credentialFile + ".enrollment";
    mkdirSync(path.dirname(marker), { mode: 0o700 });
    const artifact = Buffer.from("#!/bin/sh\nexit 1\n");
    const bindingName = "TMB_BOTOB_ENROLLMENT_HELPER";
    const previous = Object.getOwnPropertyDescriptor(globalThis, bindingName);
    Object.defineProperty(globalThis, bindingName, { configurable: true, value: {
      sha256: sha256(artifact), data: artifact.toString("base64"),
    } });
    try {
      expect(off.prepare()).toBeNull();
      expect(optedOut.prepare()).toBeNull();
      mkdirSync(writerLock, { mode: 0o700 });
      expect(f.prepare()).toBeNull();
      expect(existsSync(pinFile)).toBe(false);
      rmSync(writerLock, { recursive: true });
      expect(f.prepare()).toBeNull();
      expect(JSON.parse(readFileSync(pinFile, "utf8"))).toEqual({ format: 1, botobHome, executable: client, version, buildId, arch, executableSha256 });
      expect(existsSync(marker)).toBe(false);
      expect(readdirSync(f.results)).toEqual([]);
      writeFileSync(marker, "", { mode: 0o600 });
      const handoff = f.prepare();
      expect(handoff?.args.slice(0, -1)).toEqual([f.helper, "SessionStart", sessionId, project, client, String(f.occurredMs)]);
      expect(f.calls.completions).toBe(1);
      const nonce = handoff?.args.at(-1);
      expect(nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.parse(readFileSync(path.join(f.results, nonce + ".handoff"), "utf8"))).toMatchObject({
        sessionId, executable: client, rollout: f.rollout, botobHome,
      });
    } finally {
      if (previous) Object.defineProperty(globalThis, bindingName, previous);
      else Reflect.deleteProperty(globalThis, bindingName);
    }
  });

  test.skipIf(process.platform !== "darwin").each([
    ["BTB_HOME is missing", "separate", undefined, false],
    ["BTB_HOME names another folder", "separate", "other", false],
    ["TMB_STATE_DIR is missing and the user's own state meets a separate folder", undefined, "separate", false],
    ["an earlier build set the user's own state up", undefined, "separate", true],
  ])("the hook leaves another BoToB folder alone when %s", (_name, first, second, earlierBuild) => {
    const at = (name?: string) => fixture({ env: name === undefined ? {} : { BTB_HOME: path.join(scratch, name) } });
    const right = at(first);
    const folder = (name?: string) => (name === undefined ? path.join(right.home, ".btb") : path.join(scratch, name));
    for (const name of [first, second]) if (name !== undefined) mkdirSync(folder(name), { mode: 0o700 });
    const { calls } = stageLoggingClient(right);
    expect(right.prepare()).toBeNull();
    const made = calls();
    expect(new Set(made)).toEqual(new Set([folder(first)]));
    if (earlierBuild) rmSync(path.join(right.managedDir, "botob-home.json"), { force: true });

    const wrong = at(second);
    wrong.writeResult();
    expect(wrong.prepare()).toBeNull();
    expect(wrong.outcome()).toBeNull();
    expect(wrong.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(calls()).toEqual(made);
    expect(existsSync(folder(second) + ".tmb-active.json")).toBe(false);
    expect(existsSync(wrong.resultFile)).toBe(true);
    expect(wrong.binding()).toBeNull();
    expect(right.outcome()).not.toBeNull();
  });

  test("fixture enrollment requires the advertised no-migration capability before preparing the helper", () => {
    const f = fixture({ integrationNoMigrate: false });
    f.writeResult();
    expect(f.outcome()).toBeNull();
    expect(f.calls).toEqual({ probes: 1, handoffs: [], completions: 0 });
    expect(f.binding()).toBeNull();
    expect(existsSync(f.resultFile)).toBe(true);
  });

  test.each(["SessionStart", "UserPromptSubmit"])("the normal %s selects the explicit client and records a prior fresh result once", event => {
    const f = fixture({ event, env: { OPENAI_API_KEY: "excluded-test-value" } });
    f.writeResult();
    expect(f.outcome()).toEqual({ helper: f.helper, args: [f.helper, "e".repeat(32)], env: {
      HOME: f.home, BTB_HOME: path.join(f.home, ".btb"), CODEX_HOME: path.join(f.home, ".codex"), CODEX_THREAD_ID: sessionId,
    } });
    expect(f.calls).toEqual({ probes: 1, completions: 1, handoffs: [{
      managedDir: f.managedDir, executable: f.executable, scope: project, sessionId, event, occurredMs: f.occurredMs, botobHome: path.join(f.home, ".btb"), rollout: f.rollout,
    }] });
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId, scope: project, name: `codex-${sessionId}`, bindingRef: reference });
    expect(existsSync(f.resultFile)).toBe(false);
    expect(withRecordAt(project, store => consumeBotobEnrollmentResult(store, { managedDir: f.managedDir, projectDir: project, hostSessionId: sessionId, botobHome: path.join(f.home, ".btb") }))).toBe(false);
  });

  test("a missing config file probes nothing, and one deleted during the probe keeps the pending result", () => {
    const f = fixture();
    f.writeResult();
    const file = path.join(project, ".tmb", "config.toml");
    const kept = readFileSync(file, "utf8");
    unlinkSync(file);
    expect(f.outcome()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    writeFileSync(file, kept);
    expect(f.prepare({
      inspect: () => {
        unlinkSync(file);
        return { status: "ready", integrationNoMigrate: true, managedDir: f.managedDir, executable: f.executable, version: "0.1.0-dev.22.gh22", buildId: "fixture", supportedSchema: 14, storeSchema: 14, server: { state: "absent" } };
      },
    })).toBeNull();
    expect(f.calls.completions).toBe(0);
    expect(f.binding()).toBeNull();
    expect(existsSync(f.resultFile)).toBe(true);
  });

  test("the default Codex folder is under the canonical home", () => {
    const linkedHome = path.join(scratch, "linked-home");
    symlinkSync(path.join(scratch, "home"), linkedHome);
    const f = fixture({ env: { HOME: linkedHome } });
    expect(f.outcome()?.env).toEqual({
      HOME: f.home, BTB_HOME: path.join(f.home, ".btb"), CODEX_HOME: path.join(f.home, ".codex"), CODEX_THREAD_ID: sessionId,
    });
  });

  test("an absolute CODEX_HOME replaces the default folder for the rollout and the helper", () => {
    const codexHome = path.join(scratch, "other-codex");
    const f = fixture({ codexHome, env: { CODEX_HOME: codexHome } });
    expect(f.outcome()?.env).toEqual({
      HOME: f.home, BTB_HOME: path.join(f.home, ".btb"), CODEX_HOME: codexHome, CODEX_THREAD_ID: sessionId,
    });
    expect(f.calls.handoffs).toMatchObject([{ rollout: f.rollout }]);
  });

  test("a rollout in the default folder is refused when CODEX_HOME names another", () => {
    const codexHome = path.join(scratch, "other-codex");
    mkdirSync(path.join(codexHome, "sessions"), { recursive: true });
    const f = fixture({ env: { CODEX_HOME: codexHome } });
    expect(f.outcome()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
  });

  test("a relative CODEX_HOME is refused even when it leads to the rollout", () => {
    const f = fixture({ env: { CODEX_HOME: path.relative(process.cwd(), path.join(scratch, "home", ".codex")) } });
    expect(f.outcome()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
  });

  function handoffFixture(options?: Parameters<typeof fixture>[0]) {
    const f = fixture(options);
    const botobHome = path.join(f.home, ".btb");
    const marker = botobServiceIdentity(f.managedDir, options?.dir ?? project, botobHome)!.credentialFile + ".enrollment";
    mkdirSync(path.dirname(f.executable), { recursive: true, mode: 0o700 });
    mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
    writeFileSync(f.executable, "", { mode: 0o700 });
    writeFileSync(f.helper, "", { mode: 0o700 });
    const prepare = () => f.outcome(input => botobEnrollmentHandoff(input, () => f.helper));
    return { ...f, botobHome, marker, prepare };
  }

  test("an approved hook creates only a private handoff for that event", () => {
    const f = handoffFixture({ event: "SessionStart", env: { OPENAI_API_KEY: "excluded-test-value" } });
    expect(f.prepare()).toBeNull();
    expect(readdirSync(f.results)).toEqual([]);
    writeFileSync(f.marker, "", { mode: 0o600 });

    const first = f.prepare();
    expect(first?.env).toEqual({
      HOME: f.home, BTB_HOME: f.botobHome, CODEX_HOME: path.join(f.home, ".codex"), CODEX_THREAD_ID: sessionId,
    });
    const nonce = first?.args.at(-1);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(first?.args.slice(0, -1)).toEqual([f.helper, "SessionStart", sessionId, project, f.executable, String(f.occurredMs)]);
    const file = path.join(f.results, nonce + ".handoff");
    expect(readdirSync(f.results)).toEqual([nonce + ".handoff"]);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      event: "SessionStart", sessionId, scope: project, executable: f.executable, occurredMs: f.occurredMs, botobHome: f.botobHome, rollout: f.rollout,
    });

    const next = f.prepare()?.args.at(-1);
    expect(next).toMatch(/^[0-9a-f]{32}$/);
    expect(next).not.toBe(nonce);
    expect(readdirSync(f.results).sort()).toEqual([nonce + ".handoff", next + ".handoff"].sort());
  });

  test.each(["wrong home", "linked marker", "public marker", "unsafe results", "stale hook"])("%s prevents a real handoff", reason => {
    const f = handoffFixture(reason === "wrong home" ? { env: { BTB_HOME: scratch } } : reason === "stale hook" ? { age: 11_000 } : undefined);
    if (reason === "linked marker") {
      const target = path.join(scratch, "other-marker");
      writeFileSync(target, "", { mode: 0o600 });
      symlinkSync(target, f.marker);
    } else {
      writeFileSync(f.marker, "", { mode: reason === "public marker" ? 0o644 : 0o600 });
    }
    if (reason === "unsafe results") chmodSync(f.results, 0o755);
    expect(f.prepare()).toBeNull();
    expect(readdirSync(f.results)).toEqual([]);
    expect(f.calls.completions).toBe(0);
  });

  test("an approved home still gets no runtime calls or handoff for a disabled project", () => {
    const f = handoffFixture({ dir: newProject("off-with-grant", false) });
    writeFileSync(f.marker, "", { mode: 0o600 });
    expect(f.prepare()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(readdirSync(f.results)).toEqual([]);
  });

  test("the same chat retains its identity across runtime relaunch and compaction", () => {
    const started = handoffFixture({ event: "SessionStart", hook: { source: "startup" } });
    writeFileSync(started.marker, "", { mode: 0o600 });
    started.writeResult();
    expect(started.prepare()?.args[2]).toBe(sessionId);
    expect(started.binding()?.bindingRef).toBe(reference);
    const firstId = started.recordId();

    for (const source of ["resume", "compact"]) {
      const later = handoffFixture({ event: "SessionStart", hook: { source }, ppid: 43, compacted: source === "compact" });
      expect(later.prepare()?.args[2]).toBe(sessionId);
      expect(later.recordId()).toBe(firstId);
      expect(later.binding()?.bindingRef).toBe(reference);
    }
  });

  test.each([["a new chat", {}], ["a user fork", { forked_from_id: sessionId }]])("%s can only enroll its own verified chat UUID", (_label, meta) => {
    const root = handoffFixture();
    writeFileSync(root.marker, "", { mode: 0o600 });
    root.writeResult();
    expect(root.prepare()?.args[2]).toBe(sessionId);

    const chatId = "aac26009-2d7d-45f6-b08b-6130dbec0311";
    const ownChat = handoffFixture({ chatId, meta });
    expect(ownChat.recordId()).not.toBe(root.recordId());
    expect(ownChat.prepare()?.args[2]).toBe(chatId);
    expect(ownChat.binding()).toBeNull();

    ownChat.writeResult({ bindingRef: "b".repeat(32) });
    expect(ownChat.prepare()?.args[2]).toBe(chatId);
    expect(ownChat.binding()).toMatchObject({ hostSessionId: chatId, bindingRef: "b".repeat(32) });
    expect(root.binding()).toMatchObject({ hostSessionId: sessionId, bindingRef: reference });
  });

  test("a fork reporting the shared root session ID cannot consume the root's pending result", () => {
    const root = handoffFixture();
    writeFileSync(root.marker, "", { mode: 0o600 });
    root.writeResult();
    expect(root.prepare()?.args[2]).toBe(sessionId);

    root.writeResult({ bindingRef: "b".repeat(32) });
    const fork = handoffFixture({
      rolloutId: "aac26009-2d7d-45f6-b08b-6130dbec0311", meta: { forked_from_id: sessionId }, env: { CODEX_THREAD_ID: undefined },
    });
    expect(readdirSync(path.dirname(root.rollout)).sort()).toEqual([path.basename(root.rollout), path.basename(fork.rollout)].sort());
    expect(fork.prepare()).toBeNull();
    expect(fork.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(existsSync(root.resultFile)).toBe(true);
    expect(root.binding()?.bindingRef).toBe(reference);
  });

  describe("paginated history", () => {
    const page = "bbc26009-2d7d-45f6-b08b-6130dbec0311";
    const paginated = { history_mode: "paginated" };
    const nextPage = "ccc26009-2d7d-45f6-b08b-6130dbec0311";
    const basedOn = (thread_id: string) => ({ ...paginated, history_base: { thread_id, end_ordinal_exclusive: 4, end_byte_offset: 900 } });
    const laterPage = basedOn(sessionId);
    let state: Database | undefined;

    function mapTo(f: { codexHome: string }, rollout: string, archived = 0) {
      if (state === undefined) {
        state = new Database(path.join(f.codexHome, "state_5.sqlite"));
        state.exec("PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, cwd TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, archived_at INTEGER)");
      }
      state.query("INSERT OR REPLACE INTO threads (id, rollout_path, cwd, archived) VALUES (?, ?, ?, ?)").run(sessionId, rollout, project, archived);
    }

    afterEach(() => {
      state?.close();
      state = undefined;
    });

    test.each([["SessionStart", "startup"], ["SessionStart", "resume"], ["UserPromptSubmit", undefined]])("%s %s hands over the original current page under the conversation's ID", (event, source) => {
      const f = handoffFixture({ event, page, meta: laterPage, hook: source === undefined ? {} : { source } });
      writeFileSync(f.marker, "", { mode: 0o600 });
      mapTo(f, f.rollout);
      const args = f.prepare()?.args;
      expect(args?.[2]).toBe(sessionId);
      expect(JSON.parse(readFileSync(path.join(f.results, `${args?.at(-1)}.handoff`), "utf8"))).toMatchObject({ sessionId, rollout: f.rollout });
    });

    test("only the page Codex maps now is accepted, before and after a rotation", () => {
      const first = fixture({ meta: paginated });
      mapTo(first, first.rollout);
      expect(first.outcome()).not.toBeNull();
      const second = fixture({ page, meta: laterPage });
      expect(second.outcome()).toBeNull();
      mapTo(second, second.rollout);
      expect(second.outcome()).not.toBeNull();
      expect(first.outcome()).toBeNull();
      expect(first.calls.handoffs).toHaveLength(1);
    });

    test("after a second rewind only the third page is handed over, under the conversation's ID", () => {
      const pages = [handoffFixture({ meta: paginated }), handoffFixture({ page, meta: laterPage }), handoffFixture({ page: nextPage, meta: basedOn(page) })] as const;
      const third = pages[2];
      writeFileSync(third.marker, "", { mode: 0o600 });
      mapTo(third, third.rollout);
      expect(pages.map((f) => f.prepare()?.args[2])).toEqual([undefined, undefined, sessionId]);
    });

    test.each<[string, object]>([["paginated", paginated], ["plain", {}]])("a %s conversation whose exact path is archived is refused", (_name, meta) => {
      const f = fixture({ meta });
      mapTo(f, f.rollout, 1);
      expect(f.outcome()).toBeNull();
      expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
      mapTo(f, f.rollout);
      expect(f.outcome()).not.toBeNull();
    });

    test("a plain conversation is accepted without Codex's state and refused by state that lacks its row", () => {
      const f = fixture();
      expect(f.outcome()).not.toBeNull();
      mapTo(f, f.rollout);
      state!.exec("DELETE FROM threads");
      expect(f.outcome()).toBeNull();
    });

    test.each<[string, (f: { codexHome: string; rollout: string }) => void]>([
      ["replaced", (f) => mapTo(f, path.join(path.dirname(f.rollout), "rollout-next.jsonl"))],
      ["archived", (f) => mapTo(f, f.rollout, 1)],
    ])("a page %s during the runtime check gets no handoff", (_name, change) => {
      const f = fixture({ page, meta: laterPage });
      mapTo(f, f.rollout);
      let handoffs = 0;
      expect(f.prepare({
        inspect: () => {
          change(f);
          return { status: "ready", integrationNoMigrate: true, managedDir: f.managedDir, executable: f.executable, version: "0.1.0-dev.22.gh22", buildId: "fixture", supportedSchema: 14, storeSchema: 14, server: { state: "absent" } };
        },
        handoff: () => { handoffs++; return null; },
      })).toBeNull();
      expect(handoffs).toBe(0);
    });

    test.each([["no base", paginated], ["a base in the root", laterPage], ["a base in a later page", basedOn(page)]])("a same-directory fork that reports the shared root ID is refused without CODEX_THREAD_ID, with %s", (_name, history) => {
      const root = fixture({ page, meta: laterPage });
      mapTo(root, root.rollout);
      const fork = fixture({ rolloutId: "aac26009-2d7d-45f6-b08b-6130dbec0311", meta: { ...history, forked_from_id: sessionId, session_id: sessionId }, env: { CODEX_THREAD_ID: undefined } });
      expect(fork.outcome()).toBeNull();
      expect(fork.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    });

    test("missing metadata is refused and creates no database", () => {
      const f = fixture({ page, meta: laterPage });
      expect(f.outcome()).toBeNull();
      expect(f.calls.probes).toBe(0);
      expect(readdirSync(f.codexHome)).toEqual(["sessions"]);
    });

    test("a disabled project makes no runtime or metadata check", () => {
      const f = fixture({ dir: newProject("paginated-off", false), page, meta: laterPage });
      mapTo(f, f.rollout);
      expect(f.outcome()).toBeNull();
      expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    });
  });

  test.each<[string, NonNullable<Parameters<typeof fixture>[0]>]>([
    ["a worker record", { role: "worker" }],
    ["a different recorded launch directory", { launchFolder: "other" }],
    ["a subagent hook", { hook: { agent_id: "child" } }],
    ["an unknown hook role", { hook: { agent_type: "other" } }],
    ["unattended", { env: { TMB_UNATTENDED: "1" } }],
    ["a role launch", { env: { TMB_START_ID: "" } }],
    ["a local model", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
    ["another host session", { env: { CLAUDE_CODE_SESSION_ID: "other" } }],
    ["a stale hook", { age: 11_000 }],
    ["a different environment thread", { env: { CODEX_THREAD_ID: "other" } }],
    ["a mismatched rollout", { meta: { id: "other" } }],
    ["an app-generated rollout", { meta: { originator: "Codex Desktop", source: "exec" } }],
    ["a review rollout", { meta: { thread_source: "subagent" } }],
    ["a missing rollout", { hook: { transcript_path: null } }],
    ["a different event", { hook: { hook_event_name: "Stop" } }],
    ["unknown ancestry", { trusted: false }],
    ["another platform", { supported: false }],
    ["a stable build", { channel: "stable" }],
    ["a source run", { compiled: false }],
    ["a relative home", { env: { HOME: "." } }],
    ["an empty BTB_HOME", { env: { BTB_HOME: "" } }],
    ["a relative BTB_HOME", { env: { BTB_HOME: "btb" } }],
    ["an empty CODEX_HOME", { env: { CODEX_HOME: "" } }],
    ["a missing CODEX_HOME folder", { env: { CODEX_HOME: "/nonexistent/codex" } }],
  ])("%s causes no runtime probe or helper handoff", (_name, options) => {
    const f = fixture(options);
    f.writeResult();
    expect(f.outcome()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(f.binding()).toBeNull();
    expect(existsSync(f.resultFile)).toBe(true);
  });

  test("accepts an older record without a launch folder when the rollout and fresh result verify it", () => {
    const f = fixture({ launchFolder: null });
    f.writeResult();
    expect(f.outcome()).not.toBeNull();
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId, scope: project });
  });

  test("a project that leaves the setting unset enrolls its eligible session", () => {
    const f = fixture({ dir: newProject("unset") });
    f.writeResult();
    expect(f.outcome()).not.toBeNull();
    expect(f.calls).toMatchObject({ probes: 1, completions: 1 });
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId });
  });

  test("disabled, blocked and stale evidence cannot establish a binding", () => {
    const off = fixture({ dir: newProject("disabled", false) });
    off.writeResult();
    expect(off.outcome()).toBeNull();
    expect(off.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(off.binding()).toBeNull();

    const blocked = fixture({ ready: false });
    blocked.writeResult();
    expect(blocked.outcome()).toBeNull();
    expect(blocked.calls).toEqual({ probes: 1, handoffs: [], completions: 0 });
    expect(blocked.binding()).toBeNull();

    const ready = fixture();
    ready.writeResult({ occurredMs: Date.now() - 6 * 60_000 });
    expect(ready.outcome()).not.toBeNull();
    expect(ready.binding()).toBeNull();
    expect(existsSync(ready.resultFile)).toBe(false);
  });
});

function managedClientFixture() {
  const managedDir = path.join(scratch, "botob-releases");
  mkdirSync(managedDir, { mode: 0o700 });
  mkdirSync(path.join(managedDir, "services"), { mode: 0o700 });
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const activeVersion = "0.1.0-dev.23.gh23";
  const stagedVersion = "0.1.0-dev.24.gh24";
  const botobHome = path.join(scratch, ".btb");
  const credential = botobServiceIdentity(managedDir, project, botobHome)!.credentialFile;
  writeFileSync(credential, "1".repeat(32), { mode: 0o600 });
  const buildId = "2".repeat(40);
  const pinFile = botobHome + ".tmb-active.json";
  const trace = path.join(scratch, "client.jsonl");
  const source = path.join(scratch, "client.m");
  const binary = path.join(scratch, "fixture-client");
  writeFileSync(trace, "");
  writeFileSync(source, `
    #import <Foundation/Foundation.h>
    int main(int argc, const char **argv) {
      @autoreleasepool {
        if (argc < 2) return 1;
        NSString *command = @(argv[1]);
        NSString *folder = [@(argv[0]) stringByDeletingLastPathComponent].lastPathComponent;
        NSString *version = [folder substringToIndex:folder.length - ${arch.length + 1}];
        NSDictionary *env = NSProcessInfo.processInfo.environment;
        NSMutableDictionary *call = [@{@"command": command, @"version": version} mutableCopy];
        NSDictionary *answer;
        if ([command isEqual:@"capabilities"]) {
          NSMutableArray *capabilities = [@[@"enrollment", @"integration_enrollment", @"enrollment_binding_references",
            @"service_notifications", @"service_notification_directories", @"service_receipts"] mutableCopy];
          if ([version isEqual:@"${activeVersion}"]) [capabilities addObject:@"integration_no_migrate_v1"];
          answer = @{@"version": @1, @"result": command, @"capabilities": capabilities};
        } else if ([command isEqual:@"runtime"]) {
          answer = @{@"version": @1, @"result": command,
            @"client": @{@"version": version, @"build_id": @"${buildId}", @"supported_schema": @14},
            @"store": @{@"state": @"present", @"schema": @14}, @"server": @{@"state": @"absent"},
            @"compatibility": @{@"client_store": @"compatible", @"server_store": @"not_applicable"}};
        } else {
          BOOL notify = [command isEqual:@"service-notify"];
          NSData *input = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
          NSDictionary *request = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
          call[@"args"] = [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(1, argc - 1)];
          call[@"locked"] = @([NSFileManager.defaultManager fileExistsAtPath:[env[@"BTB_HOME"] stringByAppendingString:@".tmb-writer.lock"]]);
          call[@"recipients"] = request[@"recipients"];
          call[@"keys"] = [request.allKeys sortedArrayUsingSelector:@selector(compare:)];
          NSMutableArray *results = [NSMutableArray array];
          for (id recipient in request[@"recipients"]) {
            [results addObject:notify
              ? @{@"recipient": recipient[@"name"], @"enqueue": @"queued", @"delivery": @"host_accepted"}
              : @{@"recipient": recipient, @"status": @"recorded", @"delivery": @"host_accepted"}];
          }
          answer = @{@"version": request[@"version"], @"results": results};
        }
        NSFileHandle *log = [NSFileHandle fileHandleForWritingAtPath:[env[@"HOME"] stringByAppendingPathComponent:@"client.jsonl"]];
        [log seekToEndOfFile];
        [log writeData:[NSJSONSerialization dataWithJSONObject:call options:0 error:NULL]];
        [log writeData:[NSData dataWithBytes:"\\n" length:1]];
        [log closeFile];
        NSData *reply = [NSJSONSerialization dataWithJSONObject:answer options:0 error:NULL];
        return fwrite(reply.bytes, 1, reply.length, stdout) != reply.length;
      }
    }
  `);
  const build = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-arch", arch === "x64" ? "x86_64" : arch,
    "-fobjc-arc", "-framework", "Foundation", source, "-o", binary]);
  expect(build.stderr.toString()).toBe("");
  expect(build.exitCode).toBe(0);
  const executableSha256 = createHash("sha256").update(readFileSync(binary)).digest("hex");
  function stage(version: string) {
    const release = path.join(managedDir, `${version}-${arch}`);
    mkdirSync(release, { mode: 0o700 });
    const file = path.join(release, "btb");
    copyFileSync(binary, file);
    chmodSync(file, 0o700);
    writeFileSync(path.join(release, "release.json"), JSON.stringify({
      version, commit: buildId, arch, archiveId: 1, checksumId: 2, archiveDigest: null, checksumDigest: null, executableSha256,
    }), { mode: 0o600 });
    return file;
  }
  const activeExecutable = stage(activeVersion);
  stage(stagedVersion);
  const selection = path.join(managedDir, `selection-${arch}.json`);
  writeFileSync(selection, JSON.stringify({ version: stagedVersion }), { mode: 0o600 });
  const activate = () => writeFileSync(pinFile, JSON.stringify({
    format: 1, botobHome, executable: activeExecutable, version: activeVersion, buildId, arch, executableSha256,
  }), { mode: 0o600 });
  const log = () => readFileSync(trace, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const resolve = managedBotobProvider({
    projectDir: project, installedDev: true, stateDir: scratch, env: { HOME: scratch, PATH: "/stale", BTB_HOME: botobHome },
  })!;
  return { activeVersion, stagedVersion, botobHome, selection, activate, log, resolve };
}

describe("production BoToB dispatch", () => {
  let record: TestRecord;
  const peers = ["first", "second", "sender"] as const;
  const bindingRef = "0".repeat(32);
  const connections = () => ({ sessions: peers.map(hostSessionId => ({ host: "codex", hostSessionId })), unnamed: false, namingHosts: ["codex"] });
  let ids: Record<(typeof peers)[number], string>;

  async function sendBroadcast(botobService: BotobServiceProvider, woken: string[]) {
    const db = new Database(record.path, { readonly: true });
    try {
      const guard = new RequestGuard();
      guard.listenOn(7477);
      const sideEffects = { refresh: () => undefined, route: () => () => new Response(null) };
      const routes = new DashboardRoutes(
        record.store, { kind: "human" }, new RecordQueries(db), guard,
        sideEffects as unknown as GraphReads, sideEffects as unknown as PullRequestRefresher,
        { projectDir: project, botobService, sessionWakers: () => id => void woken.push(id) },
        undefined, connections,
      ).table(null);
      const input = Object.assign(new Request("http://127.0.0.1:7477/api/broadcasts", {
        method: "POST",
        headers: { host: "127.0.0.1:7477", "content-type": "application/json", "x-tmb-token": guard.token },
        body: JSON.stringify({ text: "private work" }),
      }), { params: {} });
      const response = await (routes["/api/broadcasts"].POST as (req: RouteRequest) => Promise<Response>)(input);
      expect(response.status).toBe(200);
      return await response.json() as { id: string; botob_delivery?: unknown[] };
    } finally {
      db.close();
    }
  }

  beforeEach(() => {
    project = path.join(scratch, "delivery-project");
    mkdirSync(project);
    record = openRecord({ host_roles: { codex: "planner" }, botob: { enabled: true, deliver_requests: true } }, project);
    ids = Object.fromEntries(peers.map(hostSessionId => {
      const sessionId = record.store.openSession({ host: "codex", hostSessionId, role: "planner" });
      expect(record.store.botobDelivery.saveBinding({
        sessionId, hostSessionId, scope: project, name: hostSessionId, bindingRef, verifiedAt: new Date().toISOString(),
      })).toBe(true);
      return [hostSessionId, sessionId];
    })) as typeof ids;
  });

  afterEach(() => record.close());

  test.skipIf(process.platform !== "darwin")("production process uses the pinned build for directed and Broadcast wakes and sends each route once", async () => {
    const f = managedClientFixture();
    expect(f.resolve(project)).toBeUndefined();
    expect(f.log()).toEqual([]);
    f.activate();

    const woken: string[] = [];
    const directed = await runTool("session_message", record.store, { kind: "agent", role: "planner", host: "codex", session: ids.sender },
      { action: "request", to: ids.first, text: "private work" },
      { projectDir: project, botobService: f.resolve, connections, sessionWakers: () => id => void woken.push(id) }) as { id: string };
    expect(directed).toMatchObject({ botob_delivery: [{ sessionId: ids.first, enqueue: "queued", delivery: "host_accepted" }] });
    expect(woken).toEqual([]);
    unlinkSync(f.selection);
    const signs = { connections };
    const broadcast = await sendBroadcast(f.resolve, woken);
    expect(broadcast.botob_delivery).toHaveLength(3);
    expect(woken).toEqual([]);
    const dispatch = (id: string) => dispatchBotobWakes(record.store, id, project, signs, f.resolve);
    dispatch(broadcast.id);
    dispatch(directed.id);

    const calls = f.log().filter(call => call.command === "service-notify");
    const expected = (name: string) => ({ name, expected_binding_ref: bindingRef });
    expect(calls.map(call => call.recipients.sort((a: {name: string}, b: {name: string}) => a.name.localeCompare(b.name)))).toEqual([
      [expected("first")], ["first", "second", "sender"].map(expected),
    ]);
    for (const sent of calls) {
      expect(sent).toMatchObject({ version: f.activeVersion, args: ["service-notify", "--no-migrate"], locked: true,
        keys: ["credential", "event_key", "recipients", "service", "version"] });
    }
    expect(f.log().every(call => call.version === f.activeVersion)).toBe(true);
    expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(false);
  });

  test.skipIf(process.platform !== "darwin")("a Dashboard Broadcast takes ordinary wakes while the shared-home writer is busy", async () => {
    const f = managedClientFixture();
    f.activate();
    const lock = f.botobHome + ".tmb-writer.lock";
    mkdirSync(lock, { mode: 0o700 });
    const woken: string[] = [];
    const answer = await sendBroadcast(f.resolve, woken);
    expect(answer).not.toHaveProperty("botob_delivery");
    expect(record.store.botobDelivery.routesForMessage(answer.id)).toEqual([]);
    expect(woken.sort()).toEqual([...peers].sort());
    expect(f.log()).toEqual([]);
    expect(existsSync(lock)).toBe(true);
  });

  test.skipIf(process.platform !== "darwin")("a Dashboard Broadcast takes ordinary wakes when the state remembers another BoToB folder", async () => {
    const f = managedClientFixture();
    f.activate();
    writeFileSync(path.join(scratch, "botob-releases", "botob-home.json"), JSON.stringify({ botobHome: path.join(scratch, "separate") }), { mode: 0o600 });
    const woken: string[] = [];
    const answer = await sendBroadcast(f.resolve, woken);
    expect(answer).not.toHaveProperty("botob_delivery");
    expect(woken.sort()).toEqual([...peers].sort());
    expect(f.log()).toEqual([]);
  });

  test.skipIf(process.platform !== "darwin")("production receipt lookup works with only a verified staged client and sends no notification", () => {
    const f = managedClientFixture();
    expect(f.resolve.receiptLookup!(project)?.receipt("event", ["first"])).toEqual([
      { recipient: "first", status: "recorded", delivery: "host_accepted" },
    ]);
    expect(f.log().filter(call => call.command.startsWith("service-"))).toEqual([
      expect.objectContaining({ version: f.stagedVersion, args: ["service-receipt"], locked: false, recipients: ["first"] }),
    ]);
  });

});

describe("a request through the tool server", () => {
  async function writeLegacyProofs(host: Host): Promise<void> {
    await claudePrompt("to");
    await (host === "codex" ? codexPrompt("from", {}) : claudePrompt("from"));
    withRecordAt(project, (store) => {
      const proofDir = path.join(store.folder, "botob");
      mkdirSync(proofDir);
      const at = new Date().toISOString();
      for (const [owner, id] of [[host, "from"], ["claude-code", "to"]] as const) {
        const session = store.sessionOf(owner, id)!;
        writeFileSync(path.join(proofDir, `${session.id}.json`), JSON.stringify({ asked_at: at, proven_at: at, checks: 1 }));
      }
    });
  }

  async function ask(host: Host, to: string) {
    const program = executableIn(path.join(scratch, "bin"), "tmb", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
    const env = environment(host === "codex" ? {} : { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ID: "from" });
    const id = withRecordAt(project, (store) => store.sessionOf("claude-code", to)!.id);
    const meta = host === "codex" ? { sessionId: "from" } : undefined;
    const [answer] = await askToolServer(program, project, env, [{ name: "session_message", args: { action: "request", text: "Run the export tests", to: id } }], { host, ...(meta === undefined ? {} : { meta }) });
    expect(answer).toMatchObject({ ok: true });
    return answer!.json as { id: string; botob?: string };
  }
  const deliver = () => writeFileSync(path.join(project, ".tmb", "config.toml"), readFileSync(path.join(project, ".tmb", "config.toml"), "utf8").replace("# deliver_requests = false", "deliver_requests = true"));

  test.each<Host>(["claude-code", "codex"])("ignores legacy proof from %s and leaves the request for the recipient", async (host) => {
    await writeLegacyProofs(host);
    deliver();
    const answer = await ask(host, "to");
    expect(answer).not.toHaveProperty("botob");
    expect(answer).not.toHaveProperty("botob_delivery");
    expect(btb.calls()).toEqual([]);
    expect(await claudePrompt("to")).toContain(answer.id);
  });
});

describe("is never asked", () => {
  test.each<[string, { env?: Env; extra?: object }]>([
    ["Claude Code headless, sdk-cli", { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }],
    ["Claude Code headless, sdk-ts", { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" } }],
    ["Claude Code on an unknown surface", { env: { CLAUDE_CODE_ENTRYPOINT: "new-surface" } }],
    ["Claude Code that names no surface", { env: { CLAUDE_CODE_ENTRYPOINT: undefined } }],
    ["a run no one can answer", { env: { TMB_UNATTENDED: "1" } }],
    ["a session variable that names another session", { env: { CLAUDE_CODE_SESSION_ID: "other" } }],
    ["a role start for another session", { env: { TMB_START_LINE: "task_id=01ARZ3NDEKTSV4RRFFQ69G5FAV", TMB_START_ID: "start-1" } }],
    ["part of a role start", { env: { TMB_START_ID: "start-1" } }],
    ["a local planner session", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
    ["a worker", { extra: { agent_type: "worker" } }],
    ["a reviewer", { extra: { agent_type: "reviewer" } }],
    ["a created role", { extra: { agent_type: "tester" } }],
    ["an agent the user named", { extra: { agent_type: "my-agent" } }],
    ["a subagent's prompt", { extra: { agent_id: "a1", agent_type: "worker" } }],
  ])("%s", async (_kind, given) => {
    withRecordAt(project, (store) => store.createRole({ kind: "human" }, { name: "tester", purpose: "Tests.", prompt: "You test." }));
    expect(await claudePrompt("chat", given)).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });
  });

  test.each<[string, { meta: object | null; env?: Env }]>([
    ["exec", { meta: { originator: "codex_exec", source: "exec" } }],
    ["desktop exec", { meta: { originator: "Codex Desktop", source: "exec" } }],
    ["desktop with the command line's source", { meta: { originator: "Codex Desktop", source: "cli" } }],
    ["review", { meta: { source: { subagent: "review" }, thread_source: "subagent" } }],
    ["child", { meta: { parent_thread_id: "p" } }],
    ["unknown client's", { meta: { originator: "new-client" } }],
    ["thread source unknown", { meta: { thread_source: undefined } }],
    ["rollout-less", { meta: null }],
    ["mismatched", { meta: {}, env: { CODEX_THREAD_ID: "other" } }],
  ])("a Codex thread: %s", async (_kind, { meta, env }) => {
    expect(await codexPrompt("thread", meta, env)).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });
  });

  test.each<[string, (env: Env) => Promise<string>, string]>([
    ["Claude Code session with Codex's", (env) => claudePrompt("chat", { env }), "CODEX_THREAD_ID"],
    ["Codex session with Claude Code's", (env) => codexPrompt("chat", {}, env), "CLAUDE_CODE_SESSION_ID"],
  ])("a %s session variable set too", async (_kind, prompt, variable) => {
    expect(await prompt({ [variable]: "outer" })).not.toContain("btb");
    expect({ calls: btb.calls(), files: filesOf() }).toEqual({ calls: [], files: [] });
    expect(await standings()).toEqual([undefined]);
  });
});
