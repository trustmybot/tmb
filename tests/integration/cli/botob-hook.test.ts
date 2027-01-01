import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { Runtime, consumeBotobEnrollmentResult, managedBotobProvider, prepareBotobEnrollment } from "../../../src/cli/program/index.ts";
import { botobEnrollmentHandoff } from "../../../src/cli/program/botob-enrollment-helper.ts";
import { botobServiceIdentity, type BotobRuntime } from "../../../src/cli/program/botob-runtime.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord, type TestRecord, withRecordAt } from "../../lib/record.ts";
import { BTB_BUILD, BTB_VERSION, builtEnrollmentHelper, enrollmentAnswer, placeSharedBtb, startCodex } from "../../lib/shared-btb.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";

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
      status: "ready", executable, identity: "fixture", version: BTB_VERSION, buildId: BTB_BUILD, resumeDelivery: false,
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
    const off = fixture({ event: "SessionStart", dir: newProject("off-with-program", false) });
    const env = { HOME: off.home, CODEX_HOME: off.codexHome, BTB_HOME: botobHome, CODEX_THREAD_ID: sessionId };
    await withHelper(readFileSync(builtEnrollmentHelper()), async () => {
      expect(off.prepare()).toBeNull();
      expect(btb.calls()).toEqual([]);
      const memory = path.join(off.managedDir, "botob-home.json");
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
        return f.usable;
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

describe("production BoToB dispatch", () => {
  let record: TestRecord;
  const bindingRef = "0".repeat(32);

  beforeEach(() => {
    project = path.join(scratch, "delivery-project");
    mkdirSync(project);
    record = openRecord({ host_roles: { codex: "planner" }, botob: { enabled: true, deliver_requests: true } }, project);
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
