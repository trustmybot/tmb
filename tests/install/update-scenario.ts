// One install updating itself, the way a user's does: an older tmb is installed, a host
// session starts its tool server, and the newer build on its channel is installed at once, by
// `tmb update` or by the open session itself.
// Whatever tasks and runs are open, a command typed in the project runs the new build at once and
// the session moves to it at its next tool call (trustmybot/tmb#159, #827). Shared by the
// Install test against the real release repo and the integration test against a local one.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore } from "../../src/engine/workspace/project.ts";
import type { Actor } from "../../src/engine/record/index.ts";
import type { CodeGraphReleases } from "../lib/code-graph-release.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const HUMAN: Actor = { kind: "human" };
const IS_WINDOWS = process.platform === "win32";

/** Compiles tmb from this checkout into `outfile`, stamped with `version`, as scripts/build.ts does. */
export async function buildTmb(version: string, outfile: string): Promise<void> {
  mkdirSync(path.dirname(outfile), { recursive: true });
  const { compileTmb } = await import("../../scripts/build.ts");
  await compileTmb({ outfile, version, gitSha: "test" });
}

export type Scenario = {
  /** The scenario's own scratch folder, holding everything below; `cleanup` removes it. */
  scratch: string;
  /** The installed file, older than the channel's newest build. */
  installed: string;
  /** Env for every tmb run: a scratch HOME and state folder, and any release-repo override. */
  env: Record<string, string>;
  /** Sessions started and not yet ended, ended by `cleanup` so no tmb process holds the folder. */
  sessions: Set<Session>;
  project: string;
  stateDir: string;
};

/**
 * Installs `oldBinary` into a scratch HOME the way the installer lays it out, under the program
 * name `name` (tmb unless given), with a project that has a record.
 */
export function prepareInstall(oldBinary: string, extraEnv: Record<string, string> = {}, name = "tmb"): Scenario {
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-update-")));
  const home = path.join(scratch, "home");
  const installed = path.join(home, ".local", "bin", IS_WINDOWS ? `${name}.exe` : name);
  mkdirSync(path.dirname(installed), { recursive: true });
  copyFileSync(oldBinary, installed);
  const stateDir = path.join(scratch, "state");
  const project = path.join(scratch, "project");
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  const inherited: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete inherited.TMB_NO_UPDATE;
  delete inherited.TMB_UPDATE_FILE;
  // A handed-over tmb (one running the checks at a task's close) would make the build under test update the installed one.
  delete inherited.TMB_HANDED_OVER;
  delete inherited.TMB_INSTALLED_FILE;
  const env: Record<string, string> = { ...inherited, HOME: home, USERPROFILE: home, TMB_STATE_DIR: stateDir, ...extraEnv };
  return { scratch, installed, env, project, stateDir, sessions: new Set() };
}

/**
 * Ends any session still running, then removes the scenario's scratch folder and nothing
 * else. Windows refuses to remove a file a process still has open, so a process that is
 * just exiting gets a few tries.
 */
export async function cleanup(scenario: Scenario): Promise<void> {
  if (!path.basename(scenario.scratch).startsWith("tmb-update-")) throw new Error(`refusing to remove ${scenario.scratch}`);
  for (const session of [...scenario.sessions]) await session.end().catch(() => {});
  rmSync(scenario.scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

export function installedVersion(scenario: Scenario, cwd: string = scenario.scratch): string {
  const result = spawnSync(scenario.installed, ["--version"], { cwd, env: scenario.env, encoding: "utf8", timeout: 30_000 });
  if (result.status !== 0) throw new Error(`tmb --version exited ${result.status}: ${result.stderr}`);
  return result.stdout.trim().split(/\s+/)[1] ?? "";
}

/**
 * Runs `tmb update` with the installed file and returns what it printed. Asynchronous, so a
 * release repo served by the calling process keeps answering while it runs.
 */
export async function runUpdate(scenario: Scenario, ...args: string[]): Promise<{ status: number | null; output: string }> {
  const child = Bun.spawn([scenario.installed, "update", ...args], { env: scenario.env, stdout: "pipe", stderr: "pipe", timeout: 600_000 });
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, output: `${stdout}${stderr}`.trim() };
}

/** Sets what the install does by itself about a newer build, as `tmb update mode` does. */
export function setMode(scenario: Scenario, mode: "auto" | "notify" | "off"): void {
  mkdirSync(scenario.stateDir, { recursive: true });
  writeFileSync(path.join(scenario.stateDir, "update-mode.json"), JSON.stringify({ mode }));
}

/** Makes the last look for an update have started `minutes` ago. */
export function lastLookWas(scenario: Scenario, minutes: number): void {
  mkdirSync(scenario.stateDir, { recursive: true });
  writeFileSync(path.join(scenario.stateDir, "check.json"), JSON.stringify({ at: new Date(Date.now() - minutes * 60_000).toISOString() }));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(what: string, done: () => boolean, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(100);
  }
}

export type Session = {
  end: () => Promise<void>;
  pid: number;
  stderr: () => string;
  /** Calls a tool, one that only reads unless named, and returns the text of its answer. */
  call: (name?: string, args?: Record<string, unknown>) => Promise<string>;
};

/** A host session: the installed tmb's tool server, started and answering, until `end` stops it as the host does. */
export async function startSession(scenario: Scenario): Promise<Session> {
  const transport = new StdioClientTransport({
    command: scenario.installed,
    args: ["mcp", "--host", "test", "--project", scenario.project],
    env: scenario.env,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const client = new Client({ name: "tmb-update-test", version: "0.0.0" });
  await client.connect(transport);
  await client.listTools();
  const pid = transport.pid!;
  const session: Session = {
    pid,
    stderr: () => stderr,
    call: async (name = "issue_list", args = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as { content?: { type: string; text?: string }[] };
      return (result.content ?? []).map((part) => part.text ?? "").join("\n");
    },
    end: async () => {
      scenario.sessions.delete(session);
      // Closing stdin is the end of the session; the server then swaps a kept build in before it
      // exits. client.close() alone kills a server still busy after 2 s, and on Windows a kill is
      // immediate, so a slow swap (copying and checking the .exe) would be cut off: wait for it here.
      (transport as unknown as { _process?: { stdin?: { end(): void } } })._process?.stdin?.end();
      await waitFor("the tool server to exit", () => !isRunning(pid), 30_000);
      await client.close();
    },
  };
  scenario.sessions.add(session);
  return session;
}

/**
 * Waits until a session's background look has kept a newer build for the next swap. On a
 * timeout, says what the look recorded and what the session printed.
 */
async function waitForStaged(scenario: Scenario, session: Session, timeoutMs = 300_000): Promise<void> {
  const lastCheck = path.join(scenario.stateDir, "last-check.json");
  const staged = path.join(scenario.stateDir, "staged.json");
  try {
    await waitFor("a verified build to be kept", () => {
      if (existsSync(staged)) return true;
      // A look that finished without keeping anything will not keep one later in this session.
      if (existsSync(lastCheck) && !/"outcome":\s*"staged"/.test(readFileSync(lastCheck, "utf8"))) {
        throw new Error("the session's look kept no build");
      }
      return false;
    }, timeoutMs);
  } catch (error) {
    const recorded = existsSync(lastCheck) ? readFileSync(lastCheck, "utf8").trim() : "nothing: the tool server never looked (not a compiled build, or updates off?)";
    throw new Error(`${error instanceof Error ? error.message : String(error)}; the last look recorded ${recorded}; the session printed: ${session.stderr().trim() || "nothing"}`);
  }
}

/** Opens a task in progress in the project's record with a live run on it (a worker run with no end), as a worker mid-task leaves it. */
export function openTask(scenario: Scenario): void {
  const opened = openProjectStore(scenario.project, { create: false });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const issueId = store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
  const session = store.openSession({ host: "test", hostSessionId: "busy", role: "worker" });
  store.appendRun({ kind: "agent", role: "worker", host: "test", session }, { role: "worker", taskId });
  store.close();
}

/**
 * The whole story for one channel, from an older install to `expected`, in mode `notify`: a session's
 * look keeps the build and installs nothing, and `tmb update` installs it at
 * once while the session runs with a task in progress and a live run open; a command typed in the
 * project runs the new build at once, and the session moves to it at its next tool call. Logs the
 * steps it saw, in order, and throws at the first one that is wrong. With `moves` false, a move
 * to `expected` may fail (a release older than the move), and the session must say so.
 */
export async function updatesItself(scenario: Scenario, expected: string, log: (line: string) => void = () => {}, options: { moves?: boolean } = {}): Promise<void> {
  const moves = options.moves ?? true;
  const before = installedVersion(scenario);
  if (before === expected) throw new Error(`the installed tmb is already ${expected}; the scenario needs an older one`);
  log(`installed ${before}`);

  setMode(scenario, "notify");
  openTask(scenario);
  const session = await startSession(scenario);
  await waitForStaged(scenario, session);
  await (await startSession(scenario)).end();
  if (installedVersion(scenario) !== before) throw new Error(`in mode notify, a session installed ${installedVersion(scenario)}`);
  log("in mode notify, a session start kept the newer build, and a session's end did not install it");

  const updated = await runUpdate(scenario);
  if (updated.status !== 0) throw new Error(`tmb update failed: ${updated.output}`);
  if (installedVersion(scenario) !== expected) throw new Error(`tmb update did not install ${expected} at once: ${updated.output}`);
  if (!updated.output.includes(`stays on ${before}`) || !updated.output.includes("it moves at its next tool call") || /\btasks?\b/.test(updated.output.replace(/Updated .*/, ""))) {
    throw new Error(`tmb update did not say the session moves at its next tool call, or named a task: ${updated.output}`);
  }
  log(`while a session runs, tmb update installs at once and names the session: ${updated.output}`);

  const typed = installedVersion(scenario, scenario.project);
  if (typed !== expected) throw new Error(`in the running session's project, a typed tmb runs ${typed}, expected ${expected}`);
  log(`with a task in progress and a live run, a command typed in the session's project runs ${expected}`);

  const next = await session.call();
  if (moves) {
    if (!next.includes(`moved this session from ${before} to ${expected}`)) throw new Error(`the session did not move to ${expected} at its next tool call: ${next}; it printed: ${session.stderr().trim()}`);
    log(`with a task in progress and a live run, the next tool call moved the session to ${expected}`);
  } else if (next.includes("moved this session")) {
    log(`the next tool call moved the session to ${expected}`);
  } else if (next.includes(`stays on ${before}`)) {
    log(`the session could not move to ${expected}, and said so`);
  } else {
    throw new Error(`at its next tool call, the session neither moved nor said why: ${next}`);
  }

  await session.end();
  const kept = path.join(scenario.stateDir, "builds", before);
  if (!existsSync(kept)) throw new Error(`the build ${before} the session ran was not kept`);
  log(`after the session ended, ${before} is still kept until the next install`);

  const again = await runUpdate(scenario);
  if (again.status !== 0 || !again.output.includes("newest")) throw new Error(`tmb update after the swap: ${again.output}`);
  log(`tmb update: ${again.output}`);
}

/**
 * The open session's own update, in mode `auto`: a session that is open while `expected` is published installs
 * it once a look is due, with no command and no session starting or ending, and its next tool call runs on it.
 * Logs the steps it saw, in order, and throws at the first one that is wrong.
 */
export async function openSessionInstalls(scenario: Scenario, expected: string, log: (line: string) => void = () => {}): Promise<void> {
  const before = installedVersion(scenario);
  lastLookWas(scenario, 0);
  const session = await startSession(scenario);
  const first = await session.call();
  if (first.includes("moved this session") || installedVersion(scenario) !== before) throw new Error(`within the interval, the session looked for an update: ${first}`);
  log(`within the interval, the session runs on ${before}`);

  // The interval passes: the time of the last look is moved back rather than waited for.
  lastLookWas(scenario, 24 * 60);
  const lastCheck = path.join(scenario.stateDir, "last-check.json");
  await waitFor("the open session to install the newer build", () => existsSync(lastCheck) && installedVersion(scenario) === expected, 90_000);
  await waitFor("the look to end", () => /"outcome":\s*"installed"/.test(readFileSync(lastCheck, "utf8")), 60_000);
  log(`with no command, the open session installed ${expected}`);

  const next = await session.call();
  if (!next.includes(`moved this session from ${before} to ${expected}`)) throw new Error(`the session's next tool call did not run on ${expected}: ${next}; it printed: ${session.stderr().trim()}`);
  log(`its next tool call runs on ${expected}`);
  await session.end();
}

/**
 * A session's move to a build that has no code-graph yet: the build `next`, whose version is `expected`,
 * takes the installed one's place while `releases` holds the downloads back. Until its code-graph is there
 * the session's calls are answered by the build it started on, and the move is not given up; the session's own
 * calls start the download, and once it is there the next call moves. Throws at the first step that is wrong.
 */
export async function movesOnceCodeGraphIsThere(scenario: Scenario, next: string, expected: string, releases: CodeGraphReleases, log: (line: string) => void = () => {}): Promise<void> {
  // The build is put there by hand below, not by the session's own look.
  setMode(scenario, "off");
  const session = await startSession(scenario);
  const answered = async (when: string): Promise<string> => {
    const text = await session.call();
    if (!text.includes("issues")) throw new Error(`${when}, the call was not answered: ${text}; the session printed: ${session.stderr().trim()}`);
    return text;
  };
  await answered("before the update");
  log("before the update, a call is answered");

  const asked = releases.downloaded.length;
  // An old build of this checkout brought one itself; a build that packs its own never did.
  rmSync(path.join(scenario.stateDir, "code-graph", "in-use.json"), { force: true });
  const release = releases.hold();
  const placed = `${scenario.installed}.next`;
  copyFileSync(next, placed);
  renameSync(placed, scenario.installed);
  try {
    for (const when of ["right after the swap", "while code-graph is still coming"]) {
      const text = await answered(when);
      if (text.includes("moved this session") || text.includes("stays on")) throw new Error(`${when}, the session moved or gave the move up: ${text}`);
      log(`${when}, a call is answered by the build the session started on`);
      await waitFor("the session's call to start the download", () => releases.requests.at(-1)?.endsWith("/SHA256SUMS") === true, 60_000);
    }
  } finally {
    release();
  }
  await waitFor("the new build's code-graph", () => {
    const inUse = path.join(scenario.stateDir, "code-graph", "in-use.json");
    return existsSync(inUse) && (JSON.parse(readFileSync(inUse, "utf8")) as { checkedBy: string }).checkedBy === expected;
  }, 120_000);
  const moved = await answered("once code-graph is there");
  if (!moved.includes("moved this session") || !moved.includes(`to ${expected}`)) throw new Error(`once code-graph was there, the session did not move to ${expected}: ${moved}; it printed: ${session.stderr().trim()}`);
  if (releases.downloaded.length !== asked + 1) throw new Error(`code-graph was downloaded ${releases.downloaded.length - asked} times, not once`);
  log(`once code-graph is there, the next call moved the session to ${expected}`);
  await answered("after the move");
  await session.end();
}
