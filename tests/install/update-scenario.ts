// One install updating itself, the way a user's does: an older tmb is installed, a host
// session starts its tool server, and the newer build on its channel is installed at once.
// The running session's project stays on the old build while a task is open, then the
// session moves to the new build at its next tool call (trustmybot/tmb#159). Shared by the
// Install test against the real release repo and the integration test against a local one.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withoutCompileLeftovers } from "../../scripts/compile-leftovers.ts";
import { openProjectStore } from "../../src/engine/workspace/project.ts";
import type { Actor } from "../../src/engine/record/index.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const HUMAN: Actor = { kind: "human" };
const IS_WINDOWS = process.platform === "win32";

/** Compiles tmb from this checkout into `outfile`, stamped with `version`. */
export function buildTmb(version: string, outfile: string): void {
  mkdirSync(path.dirname(outfile), { recursive: true });
  const result = withoutCompileLeftovers(ROOT, () =>
    spawnSync(
      process.execPath,
      ["build", "--compile", "--define", `TMB_VERSION=${JSON.stringify(version)}`, "--define", `TMB_GIT_SHA="test"`, "src/cli/index.ts", "--outfile", outfile],
      { cwd: ROOT, encoding: "utf8", timeout: 300_000 },
    ),
  );
  if (result.status !== 0) throw new Error(`build of ${version} failed: ${result.stderr}`);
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
  /** Calls a tool that only reads, and returns the text of its answer. */
  call: () => Promise<string>;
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
    call: async () => {
      const result = (await client.callTool({ name: "issue_list", arguments: {} })) as { content?: { type: string; text?: string }[] };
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
export async function waitForStaged(scenario: Scenario, session: Session, timeoutMs = 300_000): Promise<void> {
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

/** Opens a task in the project's record, as a started task would be; returns a function that closes it. */
export function openTask(scenario: Scenario): () => void {
  const opened = openProjectStore(scenario.project, { create: false });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const issueId = store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
  store.close();
  return () => {
    const again = openProjectStore(scenario.project, { create: false });
    if (!again.ok) throw again.error;
    again.store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "folded", causeRef: null } });
    again.store.close();
  };
}

/**
 * The whole story for one channel, from an older install to `expected`: the update installs at
 * once while a session runs; the session's project stays on the old build while a task is open,
 * and the session moves to the new build at its first tool call after the task closes. Logs the
 * steps it saw, in order, and throws at the first one that is wrong. With `moves` false, a move
 * to `expected` may fail (a release older than the move), and the session must say so.
 */
export async function updatesItself(scenario: Scenario, expected: string, log: (line: string) => void = () => {}, options: { moves?: boolean } = {}): Promise<void> {
  const moves = options.moves ?? true;
  const before = installedVersion(scenario);
  if (before === expected) throw new Error(`the installed tmb is already ${expected}; the scenario needs an older one`);
  log(`installed ${before}`);

  const closeTask = openTask(scenario);
  const session = await startSession(scenario);
  await waitForStaged(scenario, session);
  log("a session start kept the newer build");

  const updated = await runUpdate(scenario);
  if (updated.status !== 0) throw new Error(`tmb update failed: ${updated.output}`);
  if (installedVersion(scenario) !== expected) throw new Error(`tmb update did not install ${expected} at once: ${updated.output}`);
  if (!updated.output.includes(`stays on ${before}`) || !updated.output.includes("a task is open")) throw new Error(`tmb update did not name the session that stays on ${before}: ${updated.output}`);
  log(`while a session runs, tmb update installs at once and names the session: ${updated.output}`);

  const pinned = installedVersion(scenario, scenario.project);
  if (pinned !== before) throw new Error(`in the running session's project, tmb runs ${pinned}, expected ${before}`);
  log(`in the session's project, tmb still runs ${before}`);

  const held = await session.call();
  if (held.includes("moved this session")) throw new Error(`the session moved while a task was open: ${held}`);
  log("with a task open, the session's tool call is answered by the old build");

  closeTask();
  const next = await session.call();
  if (moves) {
    if (!next.includes(`moved this session from ${before} to ${expected}`)) throw new Error(`the session did not move to ${expected} once the task closed: ${next}; it printed: ${session.stderr().trim()}`);
    const after = installedVersion(scenario, scenario.project);
    if (after !== expected) throw new Error(`after the move, tmb in the project runs ${after}, expected ${expected}`);
    log(`once the task closed, the next tool call moved the session to ${expected}`);
  } else if (next.includes("moved this session")) {
    log(`once the task closed, the next tool call moved the session to ${expected}`);
  } else if (next.includes(`stays on ${before}`)) {
    log(`the session could not move to ${expected}, and said so`);
  } else {
    throw new Error(`once the task closed, the session neither moved nor said why: ${next}`);
  }

  await session.end();
  const kept = path.join(scenario.stateDir, "builds", before);
  if (!existsSync(kept)) throw new Error(`the build ${before} the session ran was not kept`);
  log(`after the session ended, ${before} is still kept until the Human removes it`);

  const again = await runUpdate(scenario);
  if (again.status !== 0 || !again.output.includes("newest")) throw new Error(`tmb update after the swap: ${again.output}`);
  log(`tmb update: ${again.output}`);
}
