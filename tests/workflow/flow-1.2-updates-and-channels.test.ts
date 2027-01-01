// Flow 1.2, Updates and channels (docs/flows/FLOWS.md): this file is its scenario test.
// Each channel's install updates itself from a release repo laid out like trustmybot/tmb-releases,
// served locally; a running session moves to it at its next tool call, whatever tasks are open.
// This file is long because it is one scenario run end to end; ci.yml's update-scenario job runs
// it by this path, so it stays one file.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { programOf } from "../../src/engine/platform/program.ts";
import { assetName, channelOf, compareVersions, isCompiledEntry } from "../../src/cli/updates/release-channel.ts";
import { Updater } from "../../src/cli/updates/updater.ts";
import { updaterOptions } from "../../src/cli/updates/updater-options.ts";
import { initLog } from "../lib/init-log.ts";
import { BUILD_GRAPHS } from "../lib/first-graph.ts";
import { signedOutGh } from "../lib/fake-gh.ts";
import { fakeClaudeFolder, privateTmbEntry } from "../lib/fake-host.ts";
import { CodeGraphReleases, installedCodeGraph, installedCodeGraphVersion } from "../lib/code-graph-release.ts";
import { writeSettings } from "../lib/config.ts";
import { installPinnedTools } from "../lib/pinned-tools.ts";
import { git } from "../lib/git.ts";
import { recordTexts } from "../lib/record-texts.ts";
import { commitFiles, gitRepo } from "../lib/project.ts";
import { buildTmb, cleanup, installedVersion, lastLookWas, movesOnceCodeGraphIsThere, openSessionInstalls, openTask, prepareInstall, runUpdate, type Scenario, setMode, startSession, updatesItself } from "../install/update-scenario.ts";
import { projectDbPath } from "../../src/engine/workspace/project.ts";
import { SCHEMA_VERSION } from "../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const CHANNELS = {
  dev: { old: "0.1.0-dev.1", next: "0.1.0-dev.2" },
  rc: { old: "0.1.0-rc.1", next: "0.1.0-rc.2" },
  stable: { old: "0.1.0", next: "0.1.1" },
} as const;

/** Keeps BoToB, whose releases tmb reads with gh, out of every program here: tests/unit/cli/updates covers its updates. */
const NO_BOTOB = { TMB_NO_BOTOB_INSTALL: "1" };

let scratch: string;
const scenarios: Scenario[] = [];

/** An install for one test, removed after all of them. */
function install(version: string, env: Record<string, string>): Scenario {
  const scenario = prepareInstall(builds.get(version)!, { ...NO_BOTOB, ...env });
  scenarios.push(scenario);
  return scenario;
}
let server: ReturnType<typeof Bun.serve>;
/** code-graph's releases, which every compiled tmb here downloads its code-graph from. */
let codeGraph: CodeGraphReleases;
const builds = new Map<string, string>();

/** A release as the release repo serves it: the platform file, its checksums and the version. */
function releaseFile(version: string, name: string): Response {
  const binary = builds.get(version)!;
  if (name === "VERSION") return new Response(`${version}\n`);
  if (name === "SHA256SUMS") {
    const sum = createHash("sha256").update(readFileSync(binary)).digest("hex");
    return new Response(`${sum}  ${assetName()}\n`);
  }
  if (name === assetName()) return new Response(Bun.file(binary));
  return new Response("not found", { status: 404 });
}

beforeAll(async () => {
  // .native expands Windows 8.3 short names (RUNNER~1), so expected paths match the long form tmb prints.
  scratch = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tmb-update-builds-")));
  for (const { old, next } of Object.values(CHANNELS)) {
    for (const version of [old, next]) {
      const file = path.join(scratch, version, process.platform === "win32" ? "tmb.exe" : "tmb");
      await buildTmb(version, file);
      builds.set(version, file);
    }
  }
  codeGraph = CodeGraphReleases.installed();
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      // The public API lists every release; rc reads its newest rc tag from it.
      if (url.pathname === "/api/releases") {
        return Response.json([
          { tag_name: "dev", prerelease: true, draft: false },
          { tag_name: `v${CHANNELS.stable.next}`, prerelease: false, draft: false },
          { tag_name: "v0.1.0-rc.3", prerelease: true, draft: true },
          { tag_name: `v${CHANNELS.rc.next}`, prerelease: true, draft: false },
          { tag_name: `v${CHANNELS.rc.old}`, prerelease: true, draft: false },
        ]);
      }
      // A dev release whose count restarted: older by semantic order than the dev build installed.
      let match = /^\/restarted\/releases\/download\/dev\/([^/]+)$/.exec(url.pathname);
      if (match) return releaseFile(CHANNELS.dev.old, match[1]!);
      match = /^\/releases\/download\/dev\/([^/]+)$/.exec(url.pathname);
      if (match) return releaseFile(CHANNELS.dev.next, match[1]!);
      match = /^\/releases\/latest\/download\/([^/]+)$/.exec(url.pathname);
      if (match) return releaseFile(CHANNELS.stable.next, match[1]!);
      match = /^\/releases\/download\/v([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (match && builds.has(match[1]!)) return releaseFile(match[1]!, match[2]!);
      return new Response("not found", { status: 404 });
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  codeGraph?.stop();
  for (const scenario of scenarios) await cleanup(scenario);
  rmSync(scratch, { recursive: true, force: true });
});

function releaseEnv(): Record<string, string> {
  return { TMB_RELEASES_URL: `http://127.0.0.1:${server.port}`, TMB_RELEASES_API: `http://127.0.0.1:${server.port}/api`, ...codeGraph.env() };
}

describe("an install updates itself", () => {
  for (const [channel, { old, next }] of Object.entries(CHANNELS)) {
    test(`on the ${channel} channel, at once, and a running session with a task in progress and a live run moves at its next tool call (trustmybot/tmb#159, #827)`, async () => {
      const scenario = install(old, releaseEnv());
      {
        const steps: string[] = [];
        await updatesItself(scenario, next, (line) => steps.push(line));
        expect(steps).toHaveLength(7);
        expect(installedVersion(scenario)).toBe(next);
      }
    }, 120_000);
  }

  test("an open session installs a build published since its start, with no command, and its next tool call runs on it", async () => {
    const steps: string[] = [];
    await openSessionInstalls(install(CHANNELS.dev.old, releaseEnv()), CHANNELS.dev.next, (line) => steps.push(line));
    expect(steps).toHaveLength(3);
  }, 240_000);
});

/** Runs the installed tmb in the scenario's project; asynchronous, since it downloads from this process. */
async function runInstalled(scenario: Scenario, args: string[], options: { env?: Record<string, string>; stdin?: string } = {}) {
  const child = Bun.spawn([scenario.installed, ...args], { cwd: scenario.project, env: { ...scenario.env, ...options.env }, stdin: new Blob([options.stdin ?? ""]), stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, stdout, stderr };
}

describe("an install with no code-graph (trustmybot/tmb#959)", () => {
  const VERSION = installedCodeGraphVersion();
  /** Nothing listens there. */
  const UNREACHABLE = { TMB_CODE_GRAPH_RELEASES_URL: "http://127.0.0.1:9" };
  const failures = (scenario: Scenario) => JSON.parse(readFileSync(path.join(scenario.stateDir, "code-graph", "failed.json"), "utf8")) as { at: string };

  test("a session on an older build moves once the newer one's code-graph is there, and until then the older one answers", async () => {
    const steps: string[] = [];
    await movesOnceCodeGraphIsThere(install(CHANNELS.dev.old, releaseEnv()), builds.get(CHANNELS.dev.next)!, CHANNELS.dev.next, codeGraph, (line) => steps.push(line));
    expect(steps).toHaveLength(4);
  }, 180_000);

  test("the first command that needs one brings it and then succeeds; the tools and the code-graph command run that one", async () => {
    await installPinnedTools();
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), TMB_NO_UPDATE: "1" });
    cpSync(path.join(process.env.TMB_STATE_DIR!, "tools"), path.join(scenario.stateDir, "tools"), { recursive: true, verbatimSymlinks: true });
    // Only its type says which class `c` is of.
    gitRepo(scenario.project, {
      ".gitignore": ".tmb/\n",
      "src/cart.ts": "export class Cart {\n  total(): number {\n    return 1;\n  }\n}\nexport class Order {\n  total(): number {\n    return 2;\n  }\n}\nexport function makeCart(): Cart {\n  return new Cart();\n}\n",
      "src/use.ts": 'import { makeCart } from "./cart";\nexport function checkout(): number {\n  const c = makeCart();\n  return c.total();\n}\n',
    });
    writeSettings(scenario.project, { base_branch: "main" });
    const before = codeGraph.downloaded.length;

    const listed = await runInstalled(scenario, ["issue", "list"]);
    expect(listed.stderr).toContain("bringing code-graph, which it needs, first");
    expect(listed).toMatchObject({ status: 0, stdout: expect.stringContaining("o issues") });
    expect(codeGraph.downloaded.slice(before)).toEqual([VERSION]);

    expect((await runInstalled(scenario, [...BUILD_GRAPHS])).status).toBe(0);
    const session = await startSession(scenario);
    const card = await session.call("code_graph_symbol", { name: "Cart.total" });
    expect(card).toContain("checkout");
    expect(card).toContain("type-based");
    await session.end();

    const dir = path.join(scenario.stateDir, "code-graph", VERSION);
    expect(readdirSync(path.join(scenario.stateDir, "code-graph")).sort()).toEqual([VERSION, "in-use.json"]);
    if (process.platform !== "win32") expect(realpathSync(path.join(path.dirname(scenario.installed), "code-graph"))).toBe(realpathSync(path.join(dir, "code-graph")));
    // The tools load that folder, and nothing else: without it, the next command brings it again.
    rmSync(dir, { recursive: true });
    expect((await runInstalled(scenario, ["issue", "list"])).status).toBe(0);
    expect(codeGraph.downloaded.slice(before)).toEqual([VERSION, VERSION]);
  }, 180_000);

  test("a command that runs again gets its stdin, and exits as that run does", async () => {
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), TMB_NO_UPDATE: "1" });
    const initialize = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    const engine = await runInstalled(scenario, ["mcp", "--host", "test", "--engine"], { stdin: `${initialize}\n` });
    expect(JSON.parse(engine.stdout.split("\n")[0]!)).toMatchObject({ id: 1, result: { serverInfo: {} } });
    expect(engine.status).toBe(0);
    rmSync(path.join(scenario.stateDir, "code-graph"), { recursive: true });
    const refused = await runInstalled(scenario, ["issue", "show", "no-such-issue"]);
    expect(refused).toMatchObject({ status: 1, stderr: expect.stringContaining("no-such-issue") });
  }, 120_000);

  test("when none can be brought, says why and what to run; within a minute it does not try again, and a hook never blocks", async () => {
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), ...UNREACHABLE });
    const first = await runInstalled(scenario, ["issue", "list"]);
    expect(first).toMatchObject({ status: 1, stdout: "" });
    expect(first.stderr).toContain("could not read the versions at http://127.0.0.1:9");
    expect(first.stderr).toContain("Run `tmb update` to try again.");
    const { at } = failures(scenario);

    // The releases can be reached now, and are not asked.
    const asked = codeGraph.requests.length;
    const second = await runInstalled(scenario, ["issue", "list"], { env: codeGraph.env() });
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("could not read the versions at http://127.0.0.1:9");
    expect(second.stderr).not.toContain("bringing code-graph");
    const hook = await runInstalled(scenario, ["hook", "session-start"], { env: codeGraph.env(), stdin: "{}" });
    expect(hook).toMatchObject({ status: 0, stdout: "" });
    expect(hook.stderr).toContain("Run `tmb update`");
    expect(hook.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(codeGraph.requests.length).toBe(asked);
    expect(failures(scenario).at).toBe(at);

    // What the message names does try, and puts it right; so does a fix asked for on purpose.
    const gh = signedOutGh(mkdtempSync(path.join(scratch, "gh-")));
    for (const command of [["update"], ["doctor", "--fix"]]) {
      const dir = path.join(scenario.stateDir, "code-graph");
      rmSync(dir, { recursive: true });
      expect((await runInstalled(scenario, ["issue", "list"])).status).toBe(1);
      expect(existsSync(path.join(dir, "failed.json"))).toBe(true);
      const tried = await runInstalled(scenario, command, { env: { ...codeGraph.env(), TMB_NO_UPDATE: "1", PATH: `${gh.bin}${path.delimiter}${scenario.env.PATH}` } });
      expect(tried.stderr).not.toContain("could not be installed");
      expect(existsSync(path.join(dir, "in-use.json"))).toBe(true);
      expect((await runInstalled(scenario, ["issue", "list"])).status).toBe(0);
    }
  }, 120_000);

  test("says its version, but not to a session's front that would move to it", async () => {
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), ...UNREACHABLE });
    expect(await runInstalled(scenario, ["--version"])).toMatchObject({ status: 0, stdout: expect.stringContaining(CHANNELS.dev.old), stderr: "" });
    expect(existsSync(path.join(scenario.stateDir, "code-graph"))).toBe(false);
    const asked = await runInstalled(scenario, ["--version"], { env: { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: scenario.installed } });
    expect(asked).toMatchObject({ status: 1, stdout: "" });
    expect(asked.stderr.trimEnd().split("\n")).toHaveLength(1);
    // It started bringing one in the background.
    const failed = path.join(scenario.stateDir, "code-graph", "failed.json");
    for (let tries = 0; !existsSync(failed) && tries < 300; tries++) await Bun.sleep(100);
    expect(existsSync(failed)).toBe(true);
  }, 120_000);

  test("a code-graph in use that is broken is checked and replaced", async () => {
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), TMB_NO_UPDATE: "1" });
    expect((await runInstalled(scenario, ["issue", "list"])).status).toBe(0);
    // Broken, though of the same size: only loading it tells.
    const file = path.join(scenario.stateDir, "code-graph", VERSION, "dist", "index.js");
    const whole = readFileSync(file);
    writeFileSync(file, "(".repeat(whole.length));
    expect((await runInstalled(scenario, ["issue", "list"])).status).toBe(0);
    expect(readFileSync(file).equals(whole)).toBe(true);
  }, 120_000);
});

describe("a new code-graph with no new tmb build (trustmybot/tmb#959)", () => {
  const FIRST = installedCodeGraphVersion();
  const SECOND = "0.1.9001-dev.1.gh1";
  const THIRD = "0.1.9001-dev.2.gh1";
  let releases: CodeGraphReleases;
  beforeEach(() => {
    releases = CodeGraphReleases.installed();
  });
  afterEach(() => releases.stop());

  /** Releases `version`, which is the real code-graph; with `breaksEngines`, one that passes the check and does not load in a session's engine. */
  function publish(version: string, breaksEngines = false): void {
    const files = installedCodeGraph();
    if (breaksEngines) files.main["dist/index.js"] = `if (process.argv.includes("--engine")) throw new Error("it broke in the engine");\n${new TextDecoder().decode(files.main["dist/index.js"] as Uint8Array)}`;
    releases.files.set(version, files);
    releases.versions.push(version);
  }
  /** An install that is the newest on the dev channel, whose sessions look for nothing by themselves. */
  function newestInstall(env: Record<string, string> = {}): Scenario {
    const scenario = install(CHANNELS.dev.next, { ...releaseEnv(), ...releases.env(), ...env });
    setMode(scenario, "off");
    return scenario;
  }
  const inUseFile = (scenario: Scenario) => path.join(scenario.stateDir, "code-graph", "in-use.json");
  const readInUse = (scenario: Scenario) => JSON.parse(readFileSync(inUseFile(scenario), "utf8")) as { version: string; left: Record<string, string> };
  const copies = (scenario: Scenario) => readdirSync(path.dirname(inUseFile(scenario))).filter((name) => name.startsWith("0.")).sort();
  const lease = (scenario: Scenario, pid: number) => JSON.parse(readFileSync(path.join(scenario.stateDir, "sessions", `${pid}.json`), "utf8")) as { build?: string; codeGraph: string | null; codeGraphs: string[]; moveError: string | null };
  async function until(what: string, holds: () => boolean): Promise<void> {
    for (const stop = Date.now() + 60_000; !holds(); await Bun.sleep(50)) if (Date.now() > stop) throw new Error(`waited a minute until ${what}`);
  }
  /** Makes every switch away from a copy two hours old, then has `tmb update` look once more. */
  async function anHourLater(scenario: Scenario): Promise<void> {
    const inUse = readInUse(scenario);
    for (const version of Object.keys(inUse.left)) inUse.left[version] = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    writeFileSync(inUseFile(scenario), JSON.stringify(inUse));
    expect((await runUpdate(scenario)).status).toBe(0);
  }

  test("tmb update puts it in use, an open session's next call runs on it and says so, and the copy no session uses goes", async () => {
    const scenario = newestInstall();
    const moving = await startSession(scenario);
    const idle = await startSession(scenario);
    expect(await moving.call()).not.toContain("moved this session");
    await idle.call();
    expect(lease(scenario, moving.pid)).toMatchObject({ codeGraph: FIRST, codeGraphs: [FIRST] });

    publish(SECOND);
    const checked = await runUpdate(scenario, "--check");
    expect(checked.output).toContain(`tmb uses code-graph ${FIRST}.\ncode-graph ${SECOND} is there; \`tmb update\` installs it.`);
    expect(copies(scenario)).toEqual([FIRST]);
    const updated = await runUpdate(scenario);
    expect(updated.output).toContain(`tmb ${CHANNELS.dev.next} is the newest on the dev channel.`);
    expect(updated.output).toContain(`installed code-graph ${SECOND}`);

    expect(await moving.call()).toContain(`tmb moved this session from code-graph ${FIRST} to ${SECOND}.`);
    expect(await moving.call()).not.toContain("moved this session");
    // The front held the old copy too, until it replaced itself.
    if (process.platform !== "win32") await until("the session holds only the new copy", () => lease(scenario, moving.pid).codeGraphs.join() === SECOND);
    expect(lease(scenario, moving.pid)).toMatchObject({ build: CHANNELS.dev.next, codeGraph: SECOND });
    const db = new Database(projectDbPath(scenario.project), { readonly: true });
    expect(recordTexts(db)).not.toContain(`"from":"${CHANNELS.dev.next}"`);
    db.close();

    // The other session made no call, so its engine still runs the first one.
    await anHourLater(scenario);
    expect(copies(scenario)).toEqual([FIRST, SECOND]);
    expect(await idle.call()).toContain(`from code-graph ${FIRST} to ${SECOND}`);
    await idle.end();
    if (process.platform === "win32") await moving.end();
    await anHourLater(scenario);
    expect(copies(scenario)).toEqual([SECOND]);
    if (process.platform !== "win32") expect(await moving.call()).toContain("issues");
  }, 240_000);

  test("a session that could not move keeps working on the old one, and moves to the next one", async () => {
    const scenario = newestInstall();
    const session = await startSession(scenario);
    await session.call();
    publish(SECOND, true);
    expect((await runUpdate(scenario)).output).toContain(`installed code-graph ${SECOND}`);
    const failed = await session.call();
    expect(failed).toContain("issues");
    expect(failed).toContain(`code-graph ${SECOND} is in use, but this session stays on ${FIRST}: its tool server could not move`);
    const again = await session.call();
    expect(again).toContain("issues");
    expect(again).not.toContain("stays on");
    expect(lease(scenario, session.pid)).toMatchObject({ codeGraph: FIRST, moveError: expect.any(String) });

    publish(THIRD);
    expect((await runUpdate(scenario)).output).toContain(`installed code-graph ${THIRD}`);
    expect(await session.call()).toContain(`tmb moved this session from code-graph ${FIRST} to ${THIRD}.`);
    expect(lease(scenario, session.pid)).toMatchObject({ codeGraph: THIRD, moveError: null });
  }, 240_000);

  test("a session start looks for one once a look is due, and the session moves to it; to an older one chosen by name too, which only a later release replaces", async () => {
    const scenario = newestInstall();
    const lastCheck = path.join(scenario.stateDir, "last-check.json");
    const lookIsDue = () => {
      rmSync(lastCheck, { force: true });
      lastLookWas(scenario, 24 * 60);
    };
    await (await startSession(scenario)).end();
    await until("the first code-graph is there", () => existsSync(inUseFile(scenario)));
    publish(SECOND);
    setMode(scenario, "auto");
    lookIsDue();
    const session = await startSession(scenario);
    await until("the new one is in use", () => readInUse(scenario).version === SECOND);
    expect(await session.call()).toContain(`to ${SECOND}.`);

    const chosen = await runInstalled(scenario, ["code-graph", "install", `v${FIRST}`]);
    expect(chosen).toMatchObject({ status: 0, stderr: "" });
    expect(chosen.stdout).toContain(`code-graph ${FIRST} was chosen by name, so the newer ${SECOND} is passed over`);
    expect(await session.call()).toContain(`tmb moved this session from code-graph ${SECOND} to ${FIRST}.`);
    expect(lease(scenario, session.pid)).toMatchObject({ codeGraph: FIRST, moveError: null });
    expect((await runUpdate(scenario)).output).toContain(`code-graph ${FIRST} was chosen by name`);
    lookIsDue();
    const other = await startSession(scenario);
    await until("the session start has looked", () => existsSync(lastCheck));
    expect(readInUse(scenario).version).toBe(FIRST);
    await other.end();

    gitRepo(scenario.project, { ".gitignore": ".tmb/\n", "a.md": "# A\n" });
    writeSettings(scenario.project, { base_branch: "main" });
    expect(await runInstalled(scenario, ["dashboard", "--build-graph"])).toMatchObject({ status: 0 });
    const graph = path.join(scenario.project, ".code-graph", "graph.db");
    const inGraph = <T>(use: (db: Database) => T): T => {
      const db = new Database(graph);
      try {
        return use(db);
      } finally {
        db.close();
      }
    };
    const schema = (version?: number): number =>
      inGraph((db) => {
        if (version !== undefined) db.run(`PRAGMA user_version = ${version}`);
        return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      });
    const own = schema();
    // A layer that a newer reader wrote at the same schema: once an older one was chosen by name, the next lookup rebuilds it.
    const baseLayer = () => inGraph((db) => db.query("SELECT extractor, commit_sha FROM layers WHERE layer = 'base'").get() as { extractor: number; commit_sha: string });
    const { extractor } = baseLayer();
    inGraph((db) => db.run("UPDATE layers SET extractor = extractor + 1"));
    commitFiles(scenario.project, { "added.py": "def added():\n    return 1\n" });
    expect(await session.call("code_graph_symbol", { name: "added" })).toContain("added.py");
    expect(baseLayer()).toEqual({ extractor, commit_sha: git(scenario.project, "rev-parse", "HEAD").trim() });

    // A graph file that a newer code-graph upgraded: the refusal names the version this program loaded.
    schema(999);
    const refused = await runInstalled(scenario, ["dashboard", "--build-graph"]);
    expect(refused.stderr).toContain(`(schema 999) was written by a code-graph newer than ${FIRST}, which was chosen by name and cannot read it. To fix it, use a later one: \`tmb code-graph install\` returns to the newest, or name a release after ${FIRST}: \`tmb code-graph install <version>\``);
    expect(schema()).toBe(999);
    schema(own);

    publish(THIRD);
    lookIsDue();
    await (await startSession(scenario)).end();
    await until("the later release is in use", () => readInUse(scenario).version === THIRD);
    expect(await session.call()).toContain(`tmb moved this session from code-graph ${FIRST} to ${THIRD}.`);
  }, 240_000);

  test("with updates off a session looks for none, and the copy it loaded is not deleted by another tmb's update", async () => {
    const scenario = newestInstall({ TMB_NO_UPDATE: "1" });
    const session = await startSession(scenario);
    publish(SECOND);
    expect((await runUpdate(scenario)).output).not.toContain("installed code-graph");
    expect(releases.downloaded).toEqual([FIRST]);
    const updating = { ...scenario, env: { ...scenario.env, TMB_NO_UPDATE: "" } };
    expect((await runUpdate(updating)).output).toContain(`installed code-graph ${SECOND}`);
    await anHourLater(updating);
    expect(copies(scenario)).toEqual([FIRST, SECOND]);
    expect(lease(scenario, session.pid).build).toBeUndefined();
    expect(await session.call()).not.toContain("moved this session");
    await session.end();
    await anHourLater(updating);
    expect(copies(scenario)).toEqual([SECOND]);
  }, 180_000);

  test("an engine that an older build's front moved to names its code-graph in the session's entry, which that front does not", async () => {
    const scenario = newestInstall();
    expect((await runInstalled(scenario, ["place-code-graph"])).status).toBe(0);
    // The front is this process.
    const entry = { pid: process.pid, project: scenario.project, startedAt: new Date().toISOString(), build: CHANNELS.dev.old, front: CHANNELS.dev.old };
    mkdirSync(path.join(scenario.stateDir, "sessions"));
    writeFileSync(path.join(scenario.stateDir, "sessions", `${process.pid}.json`), JSON.stringify(entry));
    const engine = await runInstalled(scenario, ["mcp", "--host", "test", "--engine"], { env: { TMB_MOVED_FROM: CHANNELS.dev.old, TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: scenario.installed } });
    expect(engine.status).toBe(0);
    expect(lease(scenario, process.pid)).toEqual({ ...entry, codeGraphs: [FIRST] } as unknown as ReturnType<typeof lease>);
  }, 60_000);

  // A host may end the whole process group it started, not only the server.
  test.skipIf(process.platform === "win32").each<[string, Record<string, string>]>([
    ["a session's front", {}],
    ["a server without a front", { TMB_NO_UPDATE: "1" }],
  ])("a host that gives up on %s during the first download does not cut it short, and the next start finds the copy", async (_, env) => {
    const scenario = newestInstall(env);
    const release = releases.hold();
    try {
      const server = spawn(scenario.installed, ["mcp", "--host", "test", "--project", scenario.project], { env: scenario.env, stdio: ["pipe", "ignore", "ignore"], detached: true });
      const ended = new Promise((resolve) => server.once("exit", resolve));
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })}\n`);
      await until("the download starts", () => releases.requests.some((name) => name.endsWith("/SHA256SUMS")));
      process.kill(-server.pid!, "SIGKILL");
      await ended;
    } finally {
      release();
    }
    await until("the download ended", () => existsSync(inUseFile(scenario)));
    const session = await startSession(scenario);
    expect(await session.call()).toContain("issues");
    expect(releases.downloaded).toEqual([FIRST]);
  }, 180_000);
});

describe("versions and channels", () => {
  test("a version's stamp names its channel", () => {
    expect(["0.1.0-dev.3.gh12", "0.1.0-rc.2", "0.1.0"].map(channelOf)).toEqual(["dev", "rc", "stable"]);
  });

  test("versions order as semantic versions, a release after its prereleases", () => {
    const sorted = ["0.1.1", "0.1.0-rc.10", "0.1.0", "0.1.0-rc.2", "0.1.0-dev.4", "0.0.9"].sort(compareVersions);
    expect(sorted).toEqual(["0.0.9", "0.1.0-dev.4", "0.1.0-rc.2", "0.1.0-rc.10", "0.1.0", "0.1.1"]);
  });

  test("a compiled build knows it is compiled on every OS (trustmybot/tmb#57)", () => {
    // Bun.main as a compiled build reports it on macOS/Linux and on Windows, where it uses forward slashes.
    for (const main of ["/$bunfs/root/tmb", "B:/~BUN/root/tmb.exe", "B:\\~BUN\\root\\tmb.exe"]) expect(isCompiledEntry(main)).toBe(true);
    for (const main of ["/repo/src/cli.ts", "C:\\repo\\src\\cli.ts", "D:/a/tmb/src/cli.ts"]) expect(isCompiledEntry(main)).toBe(false);
  });
});

describe("tmb update", () => {
  test("on dev, takes the rolling build even when its count restarted after a stable tag", async () => {
    // The installed build has a higher count than the dev release; the dev release is still the one to follow.
    const newer = install(CHANNELS.dev.next, { ...releaseEnv(), TMB_RELEASES_URL: `http://127.0.0.1:${server.port}/restarted` });
    const updated = await runUpdate(newer);
    expect(updated.output).toContain(`Updated tmb from ${CHANNELS.dev.next} to ${CHANNELS.dev.old}`);
    expect(installedVersion(newer)).toBe(CHANNELS.dev.old);
  }, 60_000);

  test("with --check reports the newer build and leaves the install alone", async () => {
    const scenario = install(CHANNELS.dev.old, releaseEnv());
    const checked = await runUpdate(scenario, "--check");
    expect(checked.status).toBe(0);
    expect(checked.output).toContain(CHANNELS.dev.next);
    expect(installedVersion(scenario)).toBe(CHANNELS.dev.old);
  }, 60_000);

  test("a build kept before a reinstall of another version is never swapped in", async () => {
    const scenario = install(CHANNELS.dev.old, releaseEnv());
    expect((await runUpdate(scenario, "--check")).status).toBe(0);
    const updaterFor = (version: string) =>
      new Updater({ version, target: scenario.installed, stateDir: scenario.stateDir, releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
    expect(updaterFor(CHANNELS.dev.old).staged()?.version).toBe(CHANNELS.dev.next);
    // The Human reinstalled and now runs a later dev build: the build kept by the old one would take it back.
    const reinstalled = updaterFor("0.1.0-dev.3");
    expect(reinstalled.staged()).toBeNull();
    expect(reinstalled.apply()).toEqual({ outcome: "none" });
  }, 60_000);

  test("with no task open and no session running, applies at once", async () => {
    const scenario = install(CHANNELS.stable.old, releaseEnv());
    const updated = await runUpdate(scenario);
    expect(updated).toMatchObject({ status: 0 });
    expect(updated.output).toContain(`Updated tmb from ${CHANNELS.stable.old} to ${CHANNELS.stable.next}`);
    // The program just installed says it.
    expect(updated.output).toContain(`tmb uses code-graph ${installedCodeGraphVersion()}.`);
    expect(installedVersion(scenario)).toBe(CHANNELS.stable.next);
  }, 60_000);

  test("a record a newer tmb reshaped never holds the update back (trustmybot/tmb#173)", async () => {
    const scenario = install(CHANNELS.dev.old, releaseEnv());
    // A session served the project, then a newer tmb reshaped its record and left a task open there.
    const updater = new Updater({ ...updaterOptions(CHANNELS.dev.old, false, scenario.env), target: scenario.installed });
    updater.startSession(scenario.project, 1_000_000_000);
    openTask(scenario);
    const db = new Database(projectDbPath(scenario.project));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const updated = await runUpdate(scenario);
    expect(updated).toMatchObject({ status: 0 });
    expect(updated.output).toContain(`Updated tmb from ${CHANNELS.dev.old} to ${CHANNELS.dev.next}`);
    expect(installedVersion(scenario)).toBe(CHANNELS.dev.next);
  }, 60_000);

  test("with tmb's channel unreachable, still brings code-graph, and exits 1 for the channel", async () => {
    const scenario = install(CHANNELS.dev.old, { ...codeGraph.env(), TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9" });
    const updated = await runUpdate(scenario);
    expect(updated.status).toBe(1);
    expect(updated.output).toContain("could not reach the dev channel");
    expect(updated.output).toContain(`tmb uses code-graph ${installedCodeGraphVersion()}.`);
  }, 60_000);

  test("with no network, keeps the version it has", async () => {
    const scenario = install(CHANNELS.dev.old, { TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9" });
    const updated = await runUpdate(scenario);
    expect(updated.status).toBe(1);
    expect(updated.output).toContain("could not reach the dev channel");
    expect(installedVersion(scenario)).toBe(CHANNELS.dev.old);
  }, 60_000);

  test("refuses a download whose checksum does not match", async () => {
    const bad = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const name = new URL(request.url).pathname.split("/").pop();
        if (name === "VERSION") return new Response(`${CHANNELS.dev.next}\n`);
        if (name === "SHA256SUMS") return new Response(`${"0".repeat(64)}  ${assetName()}\n`);
        return new Response("not tmb");
      },
    });
    try {
      const scenario = install(CHANNELS.dev.old, { TMB_RELEASES_URL: `http://127.0.0.1:${bad.port}` });
      const updated = await runUpdate(scenario);
      expect(updated.status).toBe(1);
      expect(updated.output).toContain("checksum mismatch");
      expect(installedVersion(scenario)).toBe(CHANNELS.dev.old);
    } finally {
      bad.stop(true);
    }
  }, 60_000);

  test("with TMB_NO_UPDATE=1 does nothing", async () => {
    const scenario = install(CHANNELS.dev.old, { ...releaseEnv(), TMB_NO_UPDATE: "1" });
    const updated = await runUpdate(scenario);
    expect(updated.output).toContain("Updates are turned off");
    expect(installedVersion(scenario)).toBe(CHANNELS.dev.old);
  }, 60_000);
});

const EXE = process.platform === "win32" ? ".exe" : "";

/** Several tmb programs installed side by side in one throwaway home, each from a build. */
function sideBySide(programs: Record<string, string>, extraEnv: Record<string, string> = {}) {
  const root = realpathSync.native(mkdtempSync(path.join(scratch, "side-by-side-")));
  const bin = path.join(root, "home", ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const files: Record<string, string> = {};
  for (const [name, version] of Object.entries(programs)) {
    files[name] = path.join(bin, `${name}${EXE}`);
    copyFileSync(builds.get(version)!, files[name]);
  }
  const stateRoot = path.join(root, "state");
  const env: Record<string, string> = { ...(process.env as Record<string, string>), HOME: path.join(root, "home"), USERPROFILE: path.join(root, "home"), XDG_STATE_HOME: stateRoot, LOCALAPPDATA: stateRoot, ...NO_BOTOB, ...extraEnv };
  // A handed-over tmb (one running the checks at a task's close) would make each build answer as the installed one.
  for (const name of ["TMB_NO_UPDATE", "TMB_UPDATE_FILE", "TMB_STATE_DIR", "TMB_HANDED_OVER", "TMB_INSTALLED_FILE"]) delete env[name];
  const run = async (name: string, ...args: string[]) => {
    const child = Bun.spawn([files[name]!, ...args], { env, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { status, output: `${stdout}${stderr}`.trim() };
  };
  const version = async (name: string) => (await run(name, "--version")).output.split(/\s+/)[1];
  const bytes = (name: string) => createHash("sha256").update(readFileSync(files[name]!)).digest("hex");
  return { root, bin, files, env, stateRoot, run, version, bytes };
}

describe("programs side by side (trustmybot/tmb#89)", () => {
  test("a program's name says what it follows; plain tmb follows its version's channel", () => {
    expect(programOf(`/b/tmb${EXE}`, "1.0.0")).toEqual({ name: "tmb", channel: "stable" });
    expect(programOf(`/b/tmb-rc${EXE}`, "1.0.0-rc.2")).toEqual({ name: "tmb-rc", channel: "rc" });
    expect(programOf(`/b/tmb-dev${EXE}`, "1.0.0-dev.7")).toEqual({ name: "tmb-dev", channel: "dev" });
    expect(programOf("/b/tmb-1.0.0", "1.0.0")).toEqual({ name: "tmb-1.0.0", channel: null });
    expect(programOf("/b/tmb-1.0.0-rc.2.exe", "1.0.0-rc.2")).toEqual({ name: "tmb-1.0.0-rc.2", channel: null });
    // A dev build installed as tmb before the names were split keeps following dev.
    expect(programOf("/b/tmb", "1.0.0-dev.7")).toEqual({ name: "tmb", channel: "dev" });
    // A build installed under another channel's name follows that name.
    expect(programOf("/b/tmb-rc", "1.0.0-dev.7").channel).toBe("rc");
    expect(programOf(null, "1.0.0-dev.7")).toEqual({ name: "tmb", channel: "dev" });
  });

  test("each program keeps its machine-wide state in a folder of its own name", () => {
    const env = { HOME: "/h", XDG_STATE_HOME: "/s", LOCALAPPDATA: "/s", TMB_UPDATE_FILE: `/b/tmb-dev${EXE}` };
    expect(updaterOptions("1.0.0-dev.1", true, env).stateDir).toBe(path.join("/s", "tmb-dev"));
    expect(updaterOptions("1.0.0", true, { ...env, TMB_UPDATE_FILE: `/b/tmb${EXE}` }).stateDir).toBe(path.join("/s", "tmb"));
    const pinned = new Updater(updaterOptions("1.0.0", true, { ...env, TMB_UPDATE_FILE: "/b/tmb-1.0.0" }));
    expect(pinned.pinned).toBe(true);
    expect(pinned.active).toBe(false);
  });

  test("tmb, tmb-rc, tmb-dev and a pinned tmb each report their own channel and update only themselves", async () => {
    const side = sideBySide({ tmb: CHANNELS.stable.old, "tmb-rc": CHANNELS.rc.old, "tmb-dev": CHANNELS.dev.old, "tmb-0.1.0": CHANNELS.stable.old }, releaseEnv());
    expect((await side.run("tmb", "--version")).output).toContain("on the stable channel");
    expect((await side.run("tmb-rc", "--version")).output).toContain("on the rc channel");
    expect((await side.run("tmb-dev", "--version")).output).toContain("on the dev channel");
    expect((await side.run("tmb-0.1.0", "--version")).output).toContain("pinned");

    const before = Object.fromEntries(Object.keys(side.files).map((name) => [name, side.bytes(name)]));
    const dev = await side.run("tmb-dev", "update");
    expect(dev.output).toContain(`Updated tmb-dev from ${CHANNELS.dev.old} to ${CHANNELS.dev.next}`);
    expect(await side.version("tmb-dev")).toBe(CHANNELS.dev.next);
    for (const name of ["tmb", "tmb-rc", "tmb-0.1.0"]) expect(side.bytes(name)).toBe(before[name]!);
    expect(readdirSync(side.stateRoot)).toEqual(["tmb-dev"]);

    expect((await side.run("tmb-rc", "update")).output).toContain(`Updated tmb-rc from ${CHANNELS.rc.old} to ${CHANNELS.rc.next}`);
    expect((await side.run("tmb", "update")).output).toContain(`Updated tmb from ${CHANNELS.stable.old} to ${CHANNELS.stable.next}`);
    expect([await side.version("tmb"), await side.version("tmb-rc"), await side.version("tmb-dev")]).toEqual([CHANNELS.stable.next, CHANNELS.rc.next, CHANNELS.dev.next]);
    expect(readdirSync(side.stateRoot).sort()).toEqual(["tmb", "tmb-dev", "tmb-rc"]);

    const pinned = await side.run("tmb-0.1.0", "update");
    expect(pinned.output).toContain("tmb-0.1.0 is pinned to 0.1.0 and never updates itself");
    expect(side.bytes("tmb-0.1.0")).toBe(before["tmb-0.1.0"]!);
  }, 240_000);

  test("a project initialised by one program is called through that name, and moves only by another's init", async () => {
    const side = sideBySide({ tmb: CHANNELS.stable.old, "tmb-dev": CHANNELS.dev.old }, { TMB_NO_UPDATE: "1", ...codeGraph.env() });
    // init needs an installed host, and a clean machine has none: the fake claude stands in.
    const fakeHost = fakeClaudeFolder(side.root);
    side.env.CLAUDE_CONFIG_DIR = path.join(side.root, "claude-config");
    // Windows names the variable Path, and a plain copy of process.env keeps that case: read it through process.env and drop the copy.
    for (const key of Object.keys(side.env)) if (key.toUpperCase() === "PATH") delete side.env[key];
    side.env.PATH = `${fakeHost}${path.delimiter}${process.env.PATH ?? ""}`;
    const project = path.join(side.root, "project");
    mkdirSync(project, { recursive: true });
    expect(spawnSync("git", ["init", "-q"], { cwd: project }).status).toBe(0);
    // Not spawnSync: the program downloads its code-graph from this very process.
    const init = async (name: string) => {
      const child = Bun.spawn([side.files[name]!, "init", "--host", "claude-code"], { cwd: project, env: side.env, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
      const [stdout, , status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { status, stdout };
    };

    const first = await init("tmb-dev");
    expect(first.status).toBe(0);
    expect(initLog(project)).toContain(`This project runs tmb-dev: its hooks and tool server call ${side.files["tmb-dev"]}`);
    expect(privateTmbEntry(project, side.env.CLAUDE_CONFIG_DIR)?.command).toBe(side.files["tmb-dev"]);
    expect(existsSync(path.join(project, ".mcp.json"))).toBe(false);
    expect(readFileSync(path.join(project, ".claude", "settings.local.json"), "utf8")).toContain(JSON.stringify(side.files["tmb-dev"]).slice(1, -1));
    expect(readFileSync(path.join(project, ".git", "hooks", "pre-push"), "utf8")).toContain(`tmb-dev${EXE}`);

    // Running the same program's init again neither moves nor re-records the tie.
    await init("tmb-dev");
    expect(initLog(project)).not.toContain("This project runs");

    const moved = await init("tmb");
    expect(moved.status).toBe(0);
    expect(initLog(project)).toContain(`Moved this project from tmb-dev ${CHANNELS.dev.old} to tmb ${CHANNELS.stable.old}.`);
    expect(privateTmbEntry(project, side.env.CLAUDE_CONFIG_DIR)?.command).toBe(side.files.tmb);
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
  }, 240_000);
});
