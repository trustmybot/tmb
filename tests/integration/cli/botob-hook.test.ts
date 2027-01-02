import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { ChatRefusal, Runtime, completeBotobEnrollment, consumeBotobEnrollmentResult, managedBotobProvider, prepareBotobEnrollment, prepareDirectBotobEnrollment } from "../../../src/cli/program/index.ts";
import { botobEnrollmentHandoff } from "../../../src/cli/program/botob-enrollment-helper.ts";
import { botobServiceIdentity, type BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord, type TestRecord, withRecordAt } from "../../lib/record.ts";
import { BTB_BUILD, BTB_CAPABILITIES, BTB_CAPABILITIES_EXIT_ZERO, BTB_CAPABILITIES_V2, BTB_VERSION, builtEnrollmentHelper, capabilitiesAnswer, claudeEnrollmentAnswer, enrollmentAnswer, placeSharedBtb, runtimeAnswer, startCodex } from "../../lib/shared-btb.ts";
import { type ClaudeHook, standInClaude } from "../../lib/stand-in-claude.ts";
import { until } from "../../lib/stand-in-process.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";

setDefaultTimeout(30_000);

type Host = "claude-code" | "codex";
type Env = Record<string, string | undefined>;

let scratch: string;
let btb: StandInBtb;
let project: string;

function newProject(name: string): string {
  const folder = path.join(scratch, name);
  mkdirSync(folder);
  const record = openRecord({ host_roles: { "claude-code": "planner", codex: "planner" }, sync: { enabled: false } }, folder);
  record.close();
  return folder;
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-hook-")));
  btb = standInBtb(scratch);
  project = newProject("project");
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

test("a source run makes no client call and no file, and lists the session with no word of BoToB", async () => {
  expect(JSON.parse(await claudePrompt("chat"))).toEqual(claudeGuidance);
  expect(await claudePrompt("chat")).toBe("");
  expect(btb.calls()).toEqual([]);
  expect(filesOf()).toEqual([]);
  expect(await list()).toEqual([{ address: "claude-code", shown_name: null, host: "claude-code", state: "at_work" }] as never);
  expect(await tmb(["session", "list"], project)).toBe("claude-code  claude-code  at work\n");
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
      trusted = true, ready = true, supported = true, channel = "dev", compiled = true, age = 0, launchFolder = ".",
      chatId = sessionId, rolloutId = chatId, page, ppid = 42, compacted = false, codexHome = path.join(scratch, "home", ".codex") }: {
    dir?: string; event?: string; meta?: object; hook?: object; env?: Env; role?: string;
    chatId?: string; rolloutId?: string; page?: string; ppid?: number; compacted?: boolean; codexHome?: string;
    trusted?: boolean; ready?: boolean; supported?: boolean; channel?: "dev" | "stable"; compiled?: boolean; age?: number; launchFolder?: string | null;
  } = {}) {
    const home = path.join(scratch, "home");
    const stateDir = path.join(home, "state");
    const sessions = path.join(codexHome, "sessions");
    const managedDir = path.join(stateDir, "botob-releases");
    const executable = path.join(home, ".local", "bin", "btb");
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
    const usable: BotobRuntime = {
      status: "ready", executable, identity: "fixture", version: BTB_VERSION, buildId: BTB_BUILD, resumeDelivery: false, capabilities: BTB_CAPABILITIES,
      supportedSchema: 14, storeSchema: 14, server: { state: "absent" },
    };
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
        return ready ? usable : { status: "blocked", code: "store_unusable", reason: "Store schema differs." };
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
    return { calls, usable, outcome, prepare, occurredMs, home, codexHome, managedDir, executable, helper, results, resultFile, rollout, writeResult, binding, recordId };
  }

  test("the default enrollment refuses a chat without the shared program and leaves its pending result alone", () => {
    const f = fixture({ event: "SessionStart" });
    f.writeResult();
    expect(f.prepare()).toBeNull();
    expect(f.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(f.binding()).toBeNull();
    expect(existsSync(f.resultFile)).toBe(true);
    expect(readdirSync(f.results)).toEqual([path.basename(f.resultFile)]);
  });

  /** Bundles `bytes` as the enrollment helper for the time of `run`. */
  async function withHelper(bytes: Buffer, run: () => unknown): Promise<void> {
    const bindingName = "TMB_BOTOB_ENROLLMENT_HELPER";
    const previous = Object.getOwnPropertyDescriptor(globalThis, bindingName);
    Object.defineProperty(globalThis, bindingName, { configurable: true, value: {
      sha256: createHash("sha256").update(bytes).digest("hex"), data: bytes.toString("base64"),
    } });
    try {
      await run();
    } finally {
      if (previous) Object.defineProperty(globalThis, bindingName, previous);
      else Reflect.deleteProperty(globalThis, bindingName);
    }
  }

  const approve = (f: { managedDir: string; home: string }) => {
    const marker = botobServiceIdentity(f.managedDir, project, path.join(f.home, ".btb"))!.credentialFile + ".enrollment";
    mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
    writeFileSync(marker, "", { mode: 0o600 });
  };

  test.skipIf(process.platform !== "darwin")("the default hook hands over the shared program once the owner approved, remembers the BoToB folder, and the built helper enrolls the chat", async () => {
    const botobHome = path.join(scratch, "home", ".btb");
    const btb = placeSharedBtb(path.join(scratch, "home"));
    btb.answer("enroll", enrollmentAnswer(sessionId, reference));
    const other = fixture({ event: "SessionStart", dir: newProject("other") });
    const env = { HOME: other.home, CODEX_HOME: other.codexHome, BTB_HOME: botobHome, CODEX_THREAD_ID: sessionId };
    await withHelper(readFileSync(builtEnrollmentHelper()), async () => {
      const memory = path.join(other.managedDir, "botob-home.json");
      expect(existsSync(memory)).toBe(false);

      const codex = await startCodex(project, env);
      try {
        const f = fixture({ event: "SessionStart" });
        expect(f.prepare()).toBeNull();
        expect(JSON.parse(readFileSync(memory, "utf8"))).toEqual({ botobHome });
        expect(readdirSync(f.results)).toEqual([]);

        approve(f);
        const handoff = f.prepare();
        expect(handoff?.env).toEqual(env);
        expect(handoff?.args.slice(0, -1)).toEqual([f.helper, "SessionStart", sessionId, project, btb.program, String(f.occurredMs)]);
        expect(f.calls.completions).toBe(1);
        await codex.run(handoff!.args);
        expect(btb.calls().at(-1)).toMatchObject({ args: "enroll --json --host codex --binding-ref --no-migrate", botobHome, locked: true });
        expect(withRecordAt(project, store => consumeBotobEnrollmentResult(store, { managedDir: f.managedDir, projectDir: project, hostSessionId: sessionId, botobHome }))).toBe(true);
        expect(f.binding()).toMatchObject({ hostSessionId: sessionId, bindingRef: reference });
      } finally {
        codex.stop();
      }
    });
  });

  test.skipIf(process.platform !== "darwin")("a program replaced while the hook checks it gets no handoff, and the next hook takes the new one", async () => {
    const f = fixture();
    const btb = placeSharedBtb(f.home);
    approve(f);
    await withHelper(Buffer.from("helper"), () => {
      btb.replaceDuring("runtime");
      expect(f.prepare()).toBeNull();
      expect(readdirSync(f.results)).toEqual([]);
      unlinkSync(path.join(f.home, "stand-in-btb", "runtime.sh"));
      expect(f.prepare()?.args[4]).toBe(btb.program);
    });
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
    const { calls } = placeSharedBtb(right.home);
    expect(right.prepare()).toBeNull();
    const made = calls();
    expect(new Set(made.map(({ botobHome }) => botobHome))).toEqual(new Set([folder(first)]));
    if (earlierBuild) {
      unlinkSync(path.join(right.managedDir, "botob-home.json"));
      writeFileSync(path.join(right.managedDir, "last-activation.json"), JSON.stringify({ status: "activated", version: BTB_VERSION, botobHome: folder(first), at: new Date().toISOString() }));
    }

    const wrong = at(second);
    wrong.writeResult();
    expect(wrong.prepare()).toBeNull();
    expect(wrong.outcome()).toBeNull();
    expect(wrong.calls).toEqual({ probes: 0, handoffs: [], completions: 0 });
    expect(calls()).toEqual(made);
    expect(existsSync(wrong.resultFile)).toBe(true);
    expect(wrong.binding()).toBeNull();
    expect(right.outcome()).not.toBeNull();
    expect(JSON.parse(readFileSync(path.join(right.managedDir, "botob-home.json"), "utf8"))).toEqual({ botobHome: folder(first) });
  });

  test.each(["SessionStart", "UserPromptSubmit"])("the normal %s selects the explicit client and records a prior fresh result once", event => {
    const f = fixture({ event, env: { OPENAI_API_KEY: "excluded-test-value" } });
    f.writeResult();
    expect(f.outcome()).toEqual({ helper: f.helper, args: [f.helper, "e".repeat(32)], env: {
      HOME: f.home, BTB_HOME: path.join(f.home, ".btb"), CODEX_HOME: path.join(f.home, ".codex"), CODEX_THREAD_ID: sessionId,
    } });
    expect(f.calls).toEqual({ probes: 1, completions: 1, handoffs: [{
      managedDir: f.managedDir, home: f.home, executable: f.executable, scope: project, sessionId, event, occurredMs: f.occurredMs, botobHome: path.join(f.home, ".btb"), rollout: f.rollout,
    }] });
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId, scope: project, name: `codex-${sessionId}`, bindingRef: reference });
    expect(existsSync(f.resultFile)).toBe(false);
    expect(withRecordAt(project, store => consumeBotobEnrollmentResult(store, { managedDir: f.managedDir, projectDir: project, hostSessionId: sessionId, botobHome: path.join(f.home, ".btb") }))).toBe(false);
  });

  test("the name of a result is recorded as BoToB gives it, and moves to a newer chat and back", () => {
    const otherChat = "00000000-0000-4000-8000-000000000002";
    const name = `codex-${otherChat}`;
    const register = (chatId: string) => {
      const f = fixture({ chatId });
      f.writeResult({ name });
      expect(f.outcome()).not.toBeNull();
      return f;
    };
    const first = register(sessionId);
    expect(first.binding()).toMatchObject({ hostSessionId: sessionId, name });
    const second = register(otherChat);
    expect([first.binding(), second.binding()?.name]).toEqual([null, name]);
    register(sessionId);
    expect([first.binding()?.name, second.binding()]).toEqual([name, null]);
  });

  test("a missing config file holds no enrollment back", () => {
    const f = fixture();
    f.writeResult();
    unlinkSync(path.join(project, ".tmb", "config.toml"));
    expect(f.outcome()).not.toBeNull();
    expect(f.calls).toMatchObject({ probes: 1, completions: 1 });
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId });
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
          return f.usable;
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

  test("a project whose file still says enabled = false enrolls its eligible session", () => {
    const dir = newProject("former-switch");
    const file = path.join(dir, ".tmb", "config.toml");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n[botob]\nenabled = false\n`);
    const f = fixture({ dir });
    f.writeResult();
    expect(f.outcome()).not.toBeNull();
    expect(f.calls).toMatchObject({ probes: 1, completions: 1 });
    expect(f.binding()).toMatchObject({ hostSessionId: sessionId });
  });

  test("blocked and stale evidence cannot establish a binding", () => {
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

function sharedClientFixture() {
  const managedDir = path.join(scratch, "botob-releases");
  mkdirSync(path.join(managedDir, "services"), { recursive: true, mode: 0o700 });
  const botobHome = path.join(scratch, ".btb");
  const credential = botobServiceIdentity(managedDir, project, botobHome)!.credentialFile;
  writeFileSync(credential, "1".repeat(32), { mode: 0o600 });
  const resolve = managedBotobProvider({
    projectDir: project, installedDev: true, stateDir: scratch, env: { HOME: scratch, PATH: "/stale", BTB_HOME: botobHome },
  })!;
  const place = () => {
    const shared = placeSharedBtb(scratch);
    shared.answer("service-notify", { version: 2, results: [{ recipient: "first", enqueue: "queued", delivery: "host_accepted" }] });
    shared.answer("service-receipt", { version: 1, results: [{ recipient: "first", status: "recorded", delivery: "host_accepted" }] });
    return { ...shared, sent: () => shared.calls().filter(({ args }) => args.startsWith("service-")) };
  };
  return { botobHome, resolve, place };
}

describe("Claude Code enrollment", () => {
  const chat = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
  const reference = "b".repeat(32);

  const open = (over: object = {}) => withRecordAt(project, (store) => store.openSession({ host: "claude-code", hostSessionId: chat, role: "planner", launchFolder: ".", ...over }));
  const bindingOf = (id = chat) => withRecordAt(project, (store) => {
    const session = store.sessionOf("claude-code", id);
    return session === null ? null : store.botobDelivery.getBinding(session.id);
  });

  describe.skipIf(process.platform !== "darwin")("in a real process below a stand-in Claude Code", () => {
    function fixture() {
      const home = path.join(scratch, "home");
      mkdirSync(path.join(home, ".claude"), { recursive: true });
      const env = { HOME: home, TMB_STATE_DIR: path.join(home, "state"), CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"), BTB_HOME: path.join(home, ".btb"), CLAUDE_PROJECT_DIR: project, TMB_TEST: "1", TMB_NO_UPDATE: "1", TMB_NO_FEEDBACK: "1" };
      const claude = standInClaude(scratch);
      const shared = placeSharedBtb(home);
      shared.answer("capabilities", capabilitiesAnswer(BTB_CAPABILITIES_V2));
      shared.answer("enroll", claudeEnrollmentAnswer(chat, reference));
      const answers = () => readdirSync(scratch, { recursive: true }).filter((name) => /claude-code-.*\.json$/.test(String(name)));
      const input = { session_id: chat, cwd: project, hook_event_name: "UserPromptSubmit", prompt: "hi" };
      const run = (over: Partial<ClaudeHook> = {}) => claude.run({ event: "botob-enroll-prompt", sessionId: chat, cwd: project, input, ...over, env: { ...env, ...over.env } });
      const enrollments = () => shared.calls().filter(({ args }) => args.startsWith("enroll"));
      const refusals = path.join(env.TMB_STATE_DIR, "botob-releases", "enrollment", "refusals");
      const kept = (id = chat) => JSON.parse(readFileSync(path.join(refusals, `${id}.claude-code.json`), "utf8"));
      const keptStart = (id = chat) => JSON.parse(readFileSync(path.join(refusals, `${id}.claude-code.start.json`), "utf8"));
      return { claude, shared, run, answers, enrollments, input, home, env, refusals, kept, keptStart };
    }

    test.each([["the desktop app", false], ["a terminal", true]])("in %s the shared program is Claude Code's own child, gets the event unread, and its answer reaches the record and not the chat", async (_name, terminal) => {
      open();
      const f = fixture();
      f.shared.complainOnEnroll("a word on standard error");
      const { ms: _ms, pid, ...told } = f.run({ terminal });
      expect(told).toEqual({ out: "", err: "a word on standard error", status: 0 });
      expect(f.shared.enrolledWith()).toEqual({ parent: pid, cwd: project, sessionId: chat, scope: project, input: "socket", mode: "blocking" });
      expect(f.enrollments()).toEqual([{ args: "enroll --json --binding-ref --no-migrate", botobHome: f.env.BTB_HOME, locked: false, input: JSON.stringify(f.input) }]);
      await until(() => bindingOf() !== null);
      expect(bindingOf()).toMatchObject({ hostSessionId: chat, name: `cc-${chat}`, bindingRef: reference, scope: project });
      await until(() => f.answers().length === 0);
      expect(await tmb(["session", "list"], project)).toContain(`BoToB: cc-${chat}, verified at `);

      const lists = f.claude.lists();
      expect(f.run({ terminal })).toMatchObject({ out: "", err: "", status: 0 });
      expect([f.enrollments().length, f.claude.lists()]).toEqual([1, lists]);
    });

    test("the first chat registers when the stand-in starts without a store", async () => {
      open();
      const f = fixture();
      f.shared.answer("runtime", runtimeAnswer({
        store: { state: "absent" },
        compatibility: { client_store: "not_applicable", server_store: "not_applicable" },
      }));
      f.shared.answer("capabilities", capabilitiesAnswer(BTB_CAPABILITIES_EXIT_ZERO));
      writeFileSync(path.join(f.home, "stand-in-btb", "enroll.sh"), 'mkdir -m 700 "$BTB_HOME"\n');
      expect(existsSync(f.env.BTB_HOME)).toBe(false);
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      expect(f.enrollments()).toEqual([{
        args: "enroll --json --binding-ref --exit-zero --no-migrate", botobHome: f.env.BTB_HOME, locked: false, input: JSON.stringify(f.input),
      }]);
      expect(existsSync(f.env.BTB_HOME)).toBe(true);
      await until(() => bindingOf() !== null);
      expect(bindingOf()).toMatchObject({ hostSessionId: chat, name: `cc-${chat}`, bindingRef: reference, scope: project });
      await until(() => f.answers().length === 0);
    });

    test.each([["a subfolder", "project/src/deep"], ["a repo below the project", "project/shop"], ["a task's worktree", "project/.tmb/worktrees/one"], ["a worktree beside the project", "beside"]])("a prompt whose agent works in %s registers the chat for the project's own folder, with the event unread and its standard error kept", async (_name, place) => {
      open();
      const f = fixture();
      const folder = path.join(scratch, place);
      mkdirSync(folder, { recursive: true });
      f.shared.complainOnEnroll("a word on standard error");
      const input = { ...f.input, cwd: folder };
      const { pid, out, err, status } = f.run({ cwd: folder, input });
      expect({ out, err, status }).toEqual({ out: "", err: "a word on standard error", status: 0 });
      expect(f.shared.enrolledWith()).toEqual({ parent: pid, cwd: folder, sessionId: chat, scope: project, input: "socket", mode: "blocking" });
      expect(f.enrollments().map((call) => call.input)).toEqual([JSON.stringify(input)]);
      await until(() => bindingOf() !== null);
      expect(bindingOf()).toMatchObject({ name: `cc-${chat}`, scope: project });
    });

    test.each([
      ["a chat opened in a subfolder", "src", "src"],
      ["a chat opened in a task's worktree", ".tmb/worktrees/one", ".tmb/worktrees/one"],
      ["a session first opened in the project's own folder and resumed from a subfolder", "src", "."],
      ["a session first opened in the project's own folder and resumed from a worktree", ".tmb/worktrees/one", "."],
      ["a session a prompt recorded in a chat opened in a subfolder", "src", null],
    ])("%s never registers, also when its agent works in the project's own folder", (_name, place, launchFolder) => {
      open({ launchFolder });
      const f = fixture();
      const opened = path.join(project, place);
      mkdirSync(opened, { recursive: true });
      // Without the test flag tmb finds the project above the folder the chat was opened in, as an installed one does.
      const env = { CLAUDE_PROJECT_DIR: opened, TMB_TEST: "0" };
      for (const event of ["botob-enroll", "botob-enroll-prompt"]) for (const cwd of [opened, project]) expect(f.run({ event, cwd, input: { ...f.input, cwd }, env })).toMatchObject({ out: "", err: "", status: 0 });
      expect([f.shared.calls(), f.claude.lists()]).toEqual([[], 0]);
      expect(bindingOf()).toBeNull();
    });

    test("a session that a prompt from a subfolder recorded first registers, as its Claude Code was opened in the project's own folder", async () => {
      const f = fixture();
      const folder = path.join(project, "src");
      mkdirSync(folder);
      await claudePrompt(chat, { folder, env: f.env });
      expect(withRecordAt(project, (store) => store.sessionOf("claude-code", chat)!.launchFolder)).toBeNull();
      expect(f.run({ cwd: folder, input: { ...f.input, cwd: folder } })).toMatchObject({ out: "", err: "", status: 0 });
      await until(() => bindingOf() !== null);
      expect(bindingOf()).toMatchObject({ name: `cc-${chat}`, bindingRef: reference, scope: project });
    });

    test("each source of a session start registers the chat, and a new session id gets a name of its own beside the old one", async () => {
      const f = fixture();
      const next = { clear: "00000000-0000-4000-8000-000000000002", fork: "00000000-0000-4000-8000-000000000003" };
      const sources: [string, string][] = [["startup", chat], ["resume", chat], ["compact", chat], ["clear", next.clear], ["fork", next.fork]];
      for (const [index, [source, id]] of sources.entries()) {
        if (source === "resume" || source === "clear") withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
        open({ hostSessionId: id });
        const own = String(index).repeat(32);
        f.shared.answer("enroll", claudeEnrollmentAnswer(id, own));
        expect(f.run({ event: "botob-enroll", sessionId: id, input: { session_id: id, cwd: project, hook_event_name: "SessionStart", source } })).toMatchObject({ out: "", err: "", status: 0 });
        await until(() => bindingOf(id)?.bindingRef === own);
      }
      expect(f.enrollments().map(({ input }) => JSON.parse(input).source)).toEqual(sources.map(([source]) => source));
      expect([chat, next.clear, next.fork].map((id) => bindingOf(id)?.name)).toEqual([`cc-${chat}`, `cc-${next.clear}`, `cc-${next.fork}`]);
    });

    test("a name BoToB gives is the one shown, and when it moves to a newer chat the older one asks again at its next prompt", async () => {
      const other = "00000000-0000-4000-8000-000000000002";
      const name = `cc-${other}`;
      const f = fixture();
      const register = async (id: string) => {
        f.shared.answer("enroll", claudeEnrollmentAnswer(id, reference, name));
        expect(f.run({ sessionId: id, input: { ...f.input, session_id: id } })).toMatchObject({ out: "", err: "", status: 0 });
        await until(() => bindingOf(id) !== null && f.answers().length === 0);
      };
      for (const id of [chat, other]) open({ hostSessionId: id });

      await register(chat);
      expect(bindingOf()).toMatchObject({ hostSessionId: chat, name });
      expect(await tmb(["session", "list"], project)).toContain(`BoToB: ${name}, verified at `);
      await register(other);
      expect([bindingOf(), bindingOf(other)?.name]).toEqual([null, name]);
      await register(chat);
      expect([bindingOf()?.name, bindingOf(other)]).toEqual([name, null]);
      expect(f.enrollments()).toHaveLength(3);
    });

    test.each<[string, object]>([
      ["a name of a wrong form", { name: "desk a" }],
      ["another session", { session_id: "00000000-0000-4000-8000-000000000002" }],
    ])("an answer with %s is refused", async (_name, over) => {
      open();
      const f = fixture();
      f.shared.answer("enroll", { ...claudeEnrollmentAnswer(chat, reference), ...over });
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      await until(() => f.kept().reason === "refused" && f.answers().length === 0);
      expect(bindingOf()).toBeNull();
    });

    test("a program that cannot register Claude Code's chats for tmb is asked what it can do and never to enroll", () => {
      open();
      const f = fixture();
      f.shared.answer("capabilities", capabilitiesAnswer());
      for (const event of ["botob-enroll", "botob-enroll-prompt"]) expect(f.run({ event })).toMatchObject({ out: "", err: "", status: 0 });
      expect(f.shared.calls().map(({ args }) => args)).toEqual(["capabilities --json", "runtime --json", "capabilities --json", "runtime --json"]);
      expect(f.answers()).toEqual([]);
      const lists = f.claude.lists();
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      expect([f.shared.calls().length, f.claude.lists()]).toEqual([4, lists]);
    });

    test("a refusal leaves the chat its exit code and standard error alone, after the second one a prompt starts no process, and another btb or a resume tries at once", async () => {
      open();
      const f = fixture();
      const { refusals, kept } = f;
      f.shared.refuseEnroll("session_unverified", "not now");
      for (const count of [1, 2]) {
        expect(f.run()).toMatchObject({ out: "", err: "not now", status: 1 });
        await until(() => kept().reason === "session_unverified");
        expect(kept()).toMatchObject({ sessionId: chat, count });
        expect(JSON.stringify(kept())).not.toContain("not now");
      }
      expect(bindingOf()).toBeNull();

      const before = [f.shared.calls().length, f.claude.lists()];
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      expect([f.shared.calls().length, f.claude.lists()]).toEqual(before);

      f.shared.replace();
      expect(f.run()).toMatchObject({ err: "not now", status: 1 });
      expect(f.run()).toMatchObject({ err: "not now", status: 1 });
      expect(f.run()).toMatchObject({ err: "", status: 0 });
      expect(f.enrollments().map(({ args }) => args)).toEqual(Array(4).fill("enroll --json --binding-ref --no-migrate"));

      withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
      open();
      f.shared.allowEnroll();
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      await until(() => bindingOf() !== null);
      await until(() => readdirSync(refusals).length === 0);
      expect(f.enrollments()).toHaveLength(5);
    });

    describe("with a program that can end each enrollment with exit status 0", () => {
      const quiet = { out: "", err: "", status: 0 };
      const args = "enroll --json --binding-ref --exit-zero --no-migrate";
      const capable = () => {
        const f = fixture();
        f.shared.answer("capabilities", capabilitiesAnswer(BTB_CAPABILITIES_EXIT_ZERO));
        return f;
      };

      test("a chat registers", async () => {
        open();
        const f = capable();
        expect(f.run()).toMatchObject(quiet);
        await until(() => bindingOf() !== null);
        expect(bindingOf()).toMatchObject({ name: `cc-${chat}`, bindingRef: reference });
        expect(f.enrollments().map((call) => call.args)).toEqual([args]);
      });

      test("a refusal shows nothing, and its reason is kept and spaces out the next tries", async () => {
        open();
        const f = capable();
        f.shared.refuseEnroll("binding_conflict", "not now");
        for (const count of [1, 2]) {
          expect(f.run()).toMatchObject(quiet);
          await until(() => f.kept().reason === "binding_conflict");
          expect(f.kept()).toMatchObject({ sessionId: chat, count });
        }
        expect(f.run()).toMatchObject(quiet);
        expect(f.enrollments().map((call) => call.args)).toEqual([args, args]);
        expect(bindingOf()).toBeNull();
      });

      test("an empty answer counts as one that never came, though the exit status is 0", async () => {
        open();
        const f = capable();
        f.shared.refuse("enroll");
        expect(f.run()).toMatchObject(quiet);
        expect(f.enrollments().map((call) => call.args)).toEqual([args]);
        expect(f.kept()).toMatchObject({ count: 1, reason: "no_answer" });
        expect(bindingOf()).toBeNull();
      });
    });

    test("a fork still listed under its old id at its start runs no btb and counts no failure, and its first prompt registers it", async () => {
      const fork = "00000000-0000-4000-8000-000000000003";
      open();
      open({ hostSessionId: fork });
      const f = fixture();
      f.shared.answer("enroll", claudeEnrollmentAnswer(fork, reference));
      const started = f.run({ event: "botob-enroll", sessionId: fork, listedId: chat, input: { session_id: fork, cwd: project, hook_event_name: "SessionStart", source: "fork" } });
      expect(started).toMatchObject({ out: "", err: "", status: 0 });
      expect([f.shared.calls(), f.claude.lists()]).toEqual([[], 1]);
      expect(f.keptStart(fork)).toEqual({ sessionId: fork, started: expect.any(Number) });
      expect(readdirSync(f.refusals)).toHaveLength(1);
      expect(f.run({ sessionId: fork, input: { ...f.input, session_id: fork } })).toMatchObject({ out: "", err: "", status: 0 });
      await until(() => bindingOf(fork) !== null);
      expect([bindingOf(fork)?.name, bindingOf()]).toEqual([`cc-${fork}`, null]);
    });

    test.each<[string, (f: ReturnType<typeof fixture>) => Partial<ClaudeHook>, number]>([
      ["that the host does not list yet", () => ({ listedId: "00000000-0000-4000-8000-000000000003" }), 0],
      ["that BoToB refuses", (f) => (f.shared.refuseEnroll("session_unverified", "not now"), {}), 1],
    ])("a registered chat killed with no end and started again in a way %s registers at its first prompt, and then runs no btb", async (_name, over, tried) => {
      open();
      const f = fixture();
      const start = { event: "botob-enroll", input: { session_id: chat, cwd: project, hook_event_name: "SessionStart", source: "resume" } };
      f.run(start);
      await until(() => bindingOf() !== null && f.answers().length === 0);
      const before = bindingOf()!.verifiedAt;

      open();
      f.run({ ...start, ...over(f) });
      await until(() => f.answers().length === 0);
      expect([bindingOf()!.verifiedAt, f.enrollments().length]).toEqual([before, 1 + tried]);
      const startedAt = new Date(f.keptStart().started).toISOString();
      expect(before < startedAt).toBe(true);

      f.shared.allowEnroll();
      const renewed = "c".repeat(32);
      f.shared.answer("enroll", claudeEnrollmentAnswer(chat, renewed));
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      await until(() => bindingOf()!.bindingRef === renewed && f.answers().length === 0);
      expect(bindingOf()!.verifiedAt > startedAt).toBe(true);
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      expect(f.enrollments()).toHaveLength(2 + tried);
    });

    test.each<[string, (f: ReturnType<typeof fixture>) => Partial<ClaudeHook>]>([
      ["a headless run started in the chat", () => ({ options: ["-p"] })],
      ["a Claude Code started by another one", () => ({ nested: true })],
      ["a background session", () => ({ kind: "background" })],
      ["a headless run", () => ({ env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } })],
      ["a terminal's chat without a terminal", () => ({ env: { CLAUDE_CODE_ENTRYPOINT: "cli" } })],
      ["a role's start", () => ({ env: { TMB_START_ID: "start-1" } })],
      ["an unattended run", () => ({ env: { TMB_UNATTENDED: "1" } })],
      ["another host's session", () => ({ env: { CODEX_THREAD_ID: "other" } })],
    ])("%s never runs the program's enrollment", (_name, over) => {
      open();
      const f = fixture();
      expect(f.run(over(f))).toMatchObject({ out: "", err: "", status: 0 });
      expect(f.shared.calls()).toEqual([]);
      expect(f.answers()).toEqual([]);
    });

    test("a start with no row ends by itself, and a chat with no program says nothing", () => {
      const f = fixture();
      const waited = f.run({ event: "botob-enroll" });
      expect(waited).toMatchObject({ out: "", err: "", status: 0 });
      expect(waited.ms).toBeGreaterThan(1_500);
      open();
      unlinkSync(f.shared.program);
      expect(f.run()).toMatchObject({ out: "", err: "", status: 0 });
      expect(f.shared.calls()).toEqual([]);
    });
  });

  describe("before it hands over", () => {
    const adapter = adapterById("claude-code");

    function fixture({ cwd = project, env = {}, isUserChat = true, compiled = true, channel = "dev", platform = "darwin", event = "botob-enroll-prompt", id = chat, status = "ready", capabilities = BTB_CAPABILITIES_V2, slowMs = 0, starts = true, laterMs = 0, code }: {
      cwd?: string; env?: Env; isUserChat?: boolean; compiled?: boolean; channel?: string; platform?: string; event?: string; id?: string; status?: string; capabilities?: readonly string[]; slowMs?: number; starts?: boolean; laterMs?: number; code?: string;
    } = {}) {
      const home = path.join(scratch, "home");
      const stateDir = path.join(home, "state");
      const program = path.join(home, ".local", "bin", "btb");
      mkdirSync(path.dirname(program), { recursive: true, mode: 0o700 });
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      if (!existsSync(program)) writeFileSync(program, "", { mode: 0o700 });
      const clock = { ms: Date.now() + laterMs, slept: 0 };
      const asked = { chats: 0, programs: 0, completions: [] as object[] };
      const runtime = {
        env: { HOME: home, CLAUDE_CODE_SESSION_ID: id, CLAUDE_PROJECT_DIR: project, ...env }, compiled, installed: compiled ? "/bin/tmb-dev" : null,
        ports: { platform, ppid: 42 }, cwd: () => cwd, updaterOptions: () => ({ program: { channel }, stateDir }),
      } as unknown as Runtime;
      const host = { ...adapter, sessionIdVariable: adapter.sessionIdVariable, sessionProject: () => project, id: adapter.id,
        botobEnrollment: { ...adapter.botobEnrollment!, isUserChat: () => (asked.chats++, clock.ms += slowMs, isUserChat) } } as unknown as typeof adapter;
      const started = clock.ms;
      const prepare = (onSleep = () => {}) => prepareDirectBotobEnrollment(runtime, host, event, started, {
        inspect: () => (asked.programs++, { status, code, capabilities, executable: program } as unknown as BotobRuntime),
        complete: (_file, completion) => (asked.completions.push(completion), starts),
        now: () => clock.ms,
        sleep: async (ms) => { clock.ms += ms; clock.slept += ms; onSleep(); },
      });
      const results = path.join(stateDir, "botob-releases", "enrollment", "results");
      const refusals = path.join(stateDir, "botob-releases", "enrollment", "refusals");
      const keptFile = path.join(refusals, `${id}.claude-code.json`);
      const startFile = path.join(refusals, `${id}.claude-code.start.json`);
      const read = (file: string) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
      const kept = () => read(keptFile);
      const keptStart = () => read(startFile);
      return { startFile, keptStart, prepare, asked, clock, home, stateDir, program, files: () => (existsSync(results) ? readdirSync(results) : []), results, refusals, keptFile, kept };
    }

    test.each(["ready", "empty"])("hands over the shared program with its folders and one private answer file when the runtime is %s", async (status) => {
      open();
      const f = fixture({ status, env: { TMB_HANDED_OVER: "1", KEPT: "yes" } });
      const given = await f.prepare();
      expect(f.files()).toHaveLength(1);
      const [file] = f.files();
      expect(given).toMatchObject({
        file: "/bin/sh", args: ["/bin/sh", "-c", 'exec "$0" enroll --json --binding-ref --no-migrate > "$1"', f.program, path.join(f.results, file!)],
        env: { HOME: f.home, BTB_HOME: path.join(f.home, ".btb"), BTB_MAIN_SESSION_ID: chat, BTB_ENROLL_SCOPE: project, CLAUDE_CODE_SESSION_ID: chat, KEPT: "yes" },
      });
      expect(given!.env).not.toHaveProperty("TMB_HANDED_OVER");
      expect(lstatSync(path.join(f.results, file!)).mode & 0o777).toBe(0o600);
      expect(f.asked.completions).toMatchObject([{ projectDir: project, hostSessionId: chat, nonce: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
      given!.abandon();
      expect(f.files()).toEqual([]);
    });

    test.each<[string, Parameters<typeof fixture>[0], object?]>([
      ["a source run", { compiled: false }],
      ["another channel", { channel: "stable" }],
      ["another system", { platform: "linux" }],
      ["an unattended run", { env: { TMB_UNATTENDED: "1" } }],
      ["a role's start", { env: { TMB_START_ANYTHING: "" } }],
      ["a local model's session", { env: { TMB_LOCAL_SERVER: "http://127.0.0.1:1" } }],
      ["another host's session", { env: { CODEX_THREAD_ID: "other" } }],
      ["a program a Codex session runs", { env: { CODEX_CI: "1" } }],
      ["a session with no row", { id: "00000000-0000-4000-8000-000000000009" }],
      ["a session id that is none", { id: "../../x" }],
      ["a worker", {}, { role: "worker" }],
      ["a reviewer", {}, { role: "reviewer" }],
      ["a chat opened in a subfolder", {}, { launchFolder: "src" }],
      ["a chat whose Claude Code does not name the folder it was opened in", { env: { CLAUDE_PROJECT_DIR: undefined } }],
      ["a chat whose Claude Code names an empty folder", { env: { CLAUDE_PROJECT_DIR: "" } }],
      ["a chat whose Claude Code names a folder that is gone", { env: { CLAUDE_PROJECT_DIR: "/nonexistent/project" } }],
      ["a chat in a worktree of a task", {}, { startedInTask: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }],
    ])("%s is refused before anything is asked", async (_name, given, row = {}) => {
      open(row);
      const f = fixture(given);
      expect(await f.prepare()).toBeNull();
      expect(f.asked).toEqual({ chats: 0, programs: 0, completions: [] });
      expect(f.files()).toEqual([]);
    });

    test("so are an ended session, a child session and a host set up as the reviewer", async () => {
      const id = open();
      const refused = async (given = {}) => { const f = fixture(given); expect(await f.prepare()).toBeNull(); expect(f.asked.chats).toBe(0); };
      withRecordAt(project, (store) => store.openSession({ host: "claude-code", hostSessionId: "00000000-0000-4000-8000-000000000002", role: "planner", launchFolder: ".", parentId: id }));
      await refused({ id: "00000000-0000-4000-8000-000000000002" });
      withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
      await refused();
      open();
      expect(await fixture().prepare()).not.toBeNull();
      openRecord({ host_roles: { "claude-code": "reviewer", codex: "planner" } }, project).close();
      await refused();
    });

    test.each<[string, Parameters<typeof fixture>[0], (f: ReturnType<typeof fixture>) => void]>([
      ["a chat the host does not show as the user's", { isUserChat: false }, () => {}],
      ["a blocked program", { status: "blocked" }, () => {}],
      ["a program that cannot register Claude Code's chats", { capabilities: BTB_CAPABILITIES }, () => {}],
      ["a check that took the time there is", { slowMs: 2_000 }, () => {}],
      ["a program that is missing", {}, ({ program }) => rmSync(program)],
      ["a program others can write", {}, ({ program }) => chmodSync(program, 0o777)],
      ["another tmb that writes to BoToB", {}, ({ home }) => mkdirSync(path.join(home, ".btb.tmb-writer.lock"))],
      ["a completion that did not start", { starts: false }, () => {}],
    ])("%s leaves no file, and a later prompt tries again", async (_name, given, prepare) => {
      open();
      const f = fixture(given);
      prepare(f);
      expect(await f.prepare()).toBeNull();
      expect(f.files()).toEqual([]);
      rmSync(path.join(f.home, ".btb.tmb-writer.lock"), { recursive: true, force: true });
      rmSync(f.program, { force: true });
      expect(await fixture().prepare()).not.toBeNull();
    });

    describe("after tries that did not succeed", () => {
      const HOUR = 60 * 60_000;
      const nothing = { chats: 0, programs: 0, completions: [] };
      type Given = Parameters<typeof fixture>[0];
      const tries = async (times: number, given: Given = {}) => {
        for (let time = 0; time < times; time++) await fixture(given).prepare();
      };
      const isTried = async (given: Given = {}) => {
        const f = fixture(given);
        const isHandedOver = await f.prepare() !== null;
        if (!isHandedOver) expect(f.asked).toEqual(nothing);
        return isHandedOver;
      };

      test("whose answers never came, two in a row make a prompt wait, and then one is made an hour", async () => {
        open();
        expect([await isTried(), await isTried(), await isTried()]).toEqual([true, true, false]);
        expect(fixture().kept()).toEqual({ sessionId: chat, count: 2, at: expect.any(Number), reason: "no_answer", program: expect.any(String) });
        expect([await isTried({ laterMs: HOUR - 30_000 }), await isTried({ laterMs: HOUR }), await isTried({ laterMs: HOUR + 60_000 }), await isTried({ laterMs: 2 * HOUR + 1_000 })]).toEqual([false, true, false, true]);
      });

      test("an older store_missing refusal leaves the next prompt free to try at once", async () => {
        open();
        await tries(2);
        expect(await isTried()).toBe(false);
        const f = fixture({ status: "empty" });
        writeFileSync(f.keptFile, JSON.stringify({ ...f.kept(), reason: "store_missing" }));
        expect(new ChatRefusal(path.join(f.stateDir, "botob-releases"), "claude-code", chat).read()).toBeNull();
        expect(await f.prepare()).not.toBeNull();
        expect(f.kept()).toMatchObject({ count: 1, reason: "no_answer" });
      });

      test.each<[string, string, Given, object]>([
        ["a program without the capability", "capability_missing", { capabilities: BTB_CAPABILITIES }, { chats: 1, programs: 1 }],
        ["a program that is blocked", "store_unusable", { status: "blocked", code: "store_unusable" }, { chats: 1, programs: 1 }],
        ["checks that took too long", "out_of_time", { slowMs: 2_000 }, { chats: 1 }],
        ["a chat that is not proven", "chat_unproven", { isUserChat: false }, { chats: 1, programs: 0 }],
      ])("%s costs two prompts a try, later ones nothing, and the reason is kept", async (_name, reason, given, asked) => {
        open();
        for (const count of [1, 2]) {
          const f = fixture(given);
          expect(await f.prepare()).toBeNull();
          expect(f.asked).toMatchObject(asked);
          expect(f.kept()).toMatchObject({ count, reason });
        }
        expect(await isTried(given)).toBe(false);
      });

      test.each<[string, string, (program: string) => void]>([
        ["missing", "program_missing", (program) => rmSync(program)],
        ["unsafe", "program_unsafe", (program) => chmodSync(program, 0o777)],
      ])("a %s program starts no process, its reason is kept, and a usable one is tried at once", async (_name, reason, spoil) => {
        open();
        for (const count of [1, 2, 2]) {
          const f = fixture();
          spoil(f.program);
          expect(await f.prepare()).toBeNull();
          expect(f.asked).toEqual(nothing);
          expect(f.kept()).toMatchObject({ count, reason });
          rmSync(f.program, { force: true });
        }
        expect(await isTried()).toBe(true);
      });

      test("another program and a start of the chat each allow a try at once and begin the count again", async () => {
        open();
        await tries(2);
        writeFileSync(fixture().program, "another");
        expect([await isTried(), await isTried(), await isTried()]).toEqual([true, true, false]);
        expect(await isTried({ event: "botob-enroll" })).toBe(true);
        expect([await isTried(), await isTried()]).toEqual([true, false]);
        await Bun.sleep(2);
        withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
        open();
        expect([await isTried(), await isTried(), await isTried()]).toEqual([true, true, false]);
      });

      test("a start at which the host does not list the chat yet counts nothing, and lets the next prompts try", async () => {
        open();
        await tries(2);
        const start = fixture({ event: "botob-enroll", isUserChat: false });
        expect(await start.prepare()).toBeNull();
        expect([start.asked.programs, start.clock.slept, start.kept(), start.keptStart()]).toEqual([0, 0, null, { sessionId: chat, started: expect.any(Number) }]);
        expect([await isTried(), await isTried(), await isTried()]).toEqual([true, true, false]);
      });

      test.each<[string, (file: string) => void]>([
        ["is no JSON", (file) => writeFileSync(file, "{")],
        ["has no time", (file) => writeFileSync(file, readFileSync(file, "utf8").replace('"at"', '"then"'))],
        ["has a reason tmb does not know", (file) => writeFileSync(file, readFileSync(file, "utf8").replace("no_answer", "a sentence"))],
        ["is of another chat", (file) => writeFileSync(file, readFileSync(file, "utf8").replace(chat, "00000000-0000-4000-8000-000000000002"))],
        ["others can read", (file) => chmodSync(file, 0o644)],
        ["is a folder", (file) => { rmSync(file); mkdirSync(file); }],
        ["lies in a folder others can open", (file) => chmodSync(path.dirname(file), 0o755)],
      ])("a kept state that %s holds no try back", async (_name, damage) => {
        open();
        await tries(2);
        const { refusals, keptFile } = fixture();
        damage(keptFile);
        try {
          expect(await isTried()).toBe(true);
        } finally {
          chmodSync(refusals, 0o700);
        }
      });

      test("a clock that went back holds no try back, and entries of chats long ended are removed", async () => {
        open();
        await tries(2, { laterMs: HOUR });
        expect(await isTried()).toBe(true);
        const { refusals } = fixture();
        const entries = [[2, 8], [3, 6]].map(([chatNumber, days]) => {
          const file = path.join(refusals, `00000000-0000-4000-8000-00000000000${chatNumber}.claude-code.json`);
          writeFileSync(file, "{}", { mode: 0o600 });
          const at = new Date(Date.now() - days! * 24 * HOUR);
          utimesSync(file, at, at);
          return file;
        });
        await tries(1);
        expect(entries.map((file) => existsSync(file))).toEqual([false, true]);
      });
    });

    test("a start waits for the row at most 2 seconds, and a prompt does not wait", async () => {
      const late = fixture({ event: "botob-enroll" });
      expect(await late.prepare()).toBeNull();
      expect(late.clock.slept).toBe(2_000);
      const prompt = fixture();
      expect(await prompt.prepare()).toBeNull();
      expect(prompt.clock.slept).toBe(0);
      const soon = fixture({ event: "botob-enroll" });
      expect(await soon.prepare(() => { if (soon.clock.slept === 500) open(); })).not.toBeNull();
      expect(soon.clock.slept).toBe(500);
    });

    test("a prompt asks nothing while the binding is newer than the chat's last start, and a start or a resume registers again", async () => {
      const sessionId = open();
      const bind = () => withRecordAt(project, (store) => store.botobDelivery.saveBinding({ sessionId, hostSessionId: chat, name: `cc-${chat}`, bindingRef: reference, scope: project, verifiedAt: new Date().toISOString() }));
      expect(bind()).toBe(true);
      const held = fixture();
      expect(await held.prepare()).toBeNull();
      expect(held.asked).toEqual({ chats: 0, programs: 0, completions: [] });
      const started = fixture({ event: "botob-enroll" });
      expect(await started.prepare()).not.toBeNull();
      expect(started.keptStart()).toEqual({ sessionId: chat, started: expect.any(Number) });
      expect(started.kept()).toMatchObject({ count: 1, reason: "no_answer" });
      await Bun.sleep(2);
      expect(bind()).toBe(true);
      const since = fixture();
      expect(await since.prepare()).toBeNull();
      expect(since.asked.chats).toBe(0);
      await Bun.sleep(2);
      withRecordAt(project, (store) => store.sessions.endSession("claude-code", chat));
      await Bun.sleep(2);
      open();
      expect(await fixture().prepare()).not.toBeNull();
    });

    describe("a start that the record does not show, as after a crash", () => {
      const registered = async () => {
        const sessionId = open();
        withRecordAt(project, (store) => store.botobDelivery.saveBinding({ sessionId, hostSessionId: chat, name: `cc-${chat}`, bindingRef: reference, scope: project, verifiedAt: new Date().toISOString() }));
        expect(await fixture().prepare()).toBeNull();
        await Bun.sleep(2);
        open();
      };

      test.each<[string, Parameters<typeof fixture>[0], (f: ReturnType<typeof fixture>) => void]>([
        ["is not proven", { isUserChat: false }, () => {}],
        ["runs out of time", { slowMs: 2_000 }, () => {}],
        ["finds another tmb that writes", {}, ({ home }) => mkdirSync(path.join(home, ".btb.tmb-writer.lock"))],
        ["ends at its first check", { env: { CODEX_CI: "1" } }, () => {}],
      ])("and that %s leaves the registration to the first prompt", async (_name, given, prepare) => {
        await registered();
        const start = fixture({ event: "botob-enroll", ...given });
        prepare(start);
        expect(await start.prepare()).toBeNull();
        expect(lstatSync(start.startFile).mode & 0o777).toBe(0o600);
        rmSync(path.join(start.home, ".btb.tmb-writer.lock"), { recursive: true, force: true });
        expect(await fixture().prepare()).not.toBeNull();
      });

      test("counts a refusal that BoToB gives since as a failure, though an older registration is recorded", async () => {
        await registered();
        await fixture({ event: "botob-enroll", isUserChat: false }).prepare();
        const prompt = fixture();
        expect(await prompt.prepare()).not.toBeNull();
        const [file] = prompt.files();
        writeFileSync(path.join(prompt.results, file!), JSON.stringify({ version: 2, result: "error", error: "session_unverified" }));
        expect(await completeBotobEnrollment(prompt.asked.completions[0] as Parameters<typeof completeBotobEnrollment>[0])).toBe(false);
        expect(prompt.kept()).toMatchObject({ count: 1, reason: "session_unverified" });
      });

      test.each([["is kept", false], ["is forgotten, as the chat is registered,", true]])("keeps its moment when it falls together with a refusal of an older try that %s", async (_name, isRegistered) => {
        const sessionId = open();
        await fixture({ event: "botob-enroll", isUserChat: false }).prepare();
        await Bun.sleep(2);
        const older = fixture();
        expect(await older.prepare()).not.toBeNull();
        const bind = () => withRecordAt(project, (store) => store.botobDelivery.saveBinding({ sessionId, hostSessionId: chat, name: `cc-${chat}`, bindingRef: reference, scope: project, verifiedAt: new Date().toISOString() }));
        if (isRegistered) bind();
        await Bun.sleep(2);
        writeFileSync(path.join(older.results, older.files()[0]!), JSON.stringify({ version: 2, result: "error", error: "session_unverified" }));

        const state = new ChatRefusal(path.join(older.stateDir, "botob-releases"), "claude-code", chat);
        const parse = JSON.parse;
        let latest = Date.now();
        let isStarting = false;
        // A start hook that runs right after each time the completion read what is kept of the chat.
        const reading = spyOn(JSON, "parse").mockImplementation((text, reviver) => {
          const value = parse(text, reviver);
          if (!isStarting && value?.sessionId === chat) {
            isStarting = true;
            state.keepStart(++latest);
            isStarting = false;
          }
          return value;
        });
        const before = latest;
        try {
          expect(await completeBotobEnrollment(older.asked.completions[0] as Parameters<typeof completeBotobEnrollment>[0])).toBe(false);
        } finally {
          reading.mockRestore();
        }
        expect(latest).toBeGreaterThan(before);
        expect(state.latestStart()).toBe(new Date(latest).toISOString());
        expect(older.kept()?.reason).toBe(isRegistered ? undefined : "session_unverified");
        expect(await fixture({ laterMs: 1_000 }).prepare()).not.toBeNull();
      });

      test("keeps its moment as long as tries of the chat go on", async () => {
        await registered();
        const start = fixture({ event: "botob-enroll", isUserChat: false });
        await start.prepare();
        const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
        utimesSync(start.startFile, old, old);
        expect(await fixture().prepare()).not.toBeNull();
        expect(start.keptStart()).not.toBeNull();
      });

      test("and whose moment cannot be kept holds nothing back", async () => {
        await registered();
        const start = fixture({ event: "botob-enroll" });
        mkdirSync(start.startFile, { recursive: true, mode: 0o700 });
        for (const folder of [start.refusals, path.dirname(start.refusals), path.dirname(path.dirname(start.refusals))]) chmodSync(folder, 0o700);
        expect(await start.prepare()).not.toBeNull();
      });

      test("ends a row of failures and stays kept when they are forgotten", async () => {
        open();
        for (let time = 0; time < 2; time++) await fixture().prepare();
        expect(await fixture().prepare()).toBeNull();
        await Bun.sleep(2);
        const start = fixture({ event: "botob-enroll", env: { CODEX_CI: "1" } });
        expect(await start.prepare()).toBeNull();
        const moment = start.keptStart();
        expect(moment.started).toBeNumber();
        expect(start.kept()).toMatchObject({ count: 2 });
        expect(await fixture().prepare()).not.toBeNull();
        expect([start.keptStart(), start.kept()]).toMatchObject([moment, { count: 1 }]);
      });
    });
  });
});

describe("production BoToB dispatch", () => {
  let record: TestRecord;
  const bindingRef = "0".repeat(32);

  beforeEach(() => {
    project = path.join(scratch, "delivery-project");
    mkdirSync(project);
    record = openRecord({ host_roles: { codex: "planner" }, wake_from: ["octo"] }, project);
  });

  afterEach(() => record.close());

  const targets = [{ name: "first", bindingRef }];

  test.skipIf(process.platform !== "darwin")("production process uses the shared program for a wake, under the writer lock", () => {
    const f = sharedClientFixture();
    expect(f.resolve(project)).toBeUndefined();
    const shared = f.place();

    const { service, release } = f.resolve.reserveWriter!(project)!;
    expect(service.notify("event", targets)).toMatchObject([{ recipient: "first", status: "queued", delivery: "host_accepted" }]);
    release();

    expect(shared.sent()).toEqual([expect.objectContaining({ args: "service-notify --no-migrate", botobHome: f.botobHome, locked: true })]);
    const request = JSON.parse(shared.sent()[0]!.input);
    expect(request.recipients).toEqual([{ name: "first", expected_binding_ref: bindingRef }]);
    expect(Object.keys(request).sort()).toEqual(["credential", "event_key", "recipients", "service", "version"]);
    expect(existsSync(f.botobHome + ".tmb-writer.lock")).toBe(false);
  });

  test.skipIf(process.platform !== "darwin")("a program replaced before the send sends nothing in that pass, and the next pass sends with the new one", () => {
    const f = sharedClientFixture();
    const shared = f.place();
    const pass = () => {
      const { service, release } = f.resolve.reserveWriter!(project)!;
      return { send: () => { try { return service.notify("event", targets); } finally { release(); } } };
    };
    const first = pass();
    shared.replace();
    expect(first.send()).toEqual([{ recipient: "first", status: "not_sent" }]);
    expect(shared.sent()).toEqual([]);
    expect(pass().send()).toMatchObject([{ status: "queued" }]);
    expect(shared.sent()).toHaveLength(1);
  });

  test.skipIf(process.platform !== "darwin")("production receipt lookup sends no notification and takes no lock", () => {
    const f = sharedClientFixture();
    const shared = f.place();
    expect(f.resolve.receiptLookup!(project)?.receipt("event", ["first"])).toEqual([
      { recipient: "first", status: "recorded", delivery: "host_accepted" },
    ]);
    expect(shared.sent()).toEqual([expect.objectContaining({ args: "service-receipt", locked: false })]);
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
