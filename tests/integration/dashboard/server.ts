// What the dashboard tests share: `tmb dashboard` run over a prepared record in a git repository,
// and the API reads and changes made against it. Each test file calls startServer before its
// tests and stopServer after them.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { type SeededIds, seedRecord } from "./record.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");
export const WEB = path.join(ROOT, "src", "dashboard", "web");

let scratch: string;
/** The project folder the dashboard serves, for a test that adds to its record. */
export const projectDir = (): string => scratch;
export let ids: SeededIds;
let child: ChildProcess;
export let base: string;
export let realFetch: typeof fetch;

const GRAPH_SOURCE = `export function toggleTheme(dark: boolean): string {
  return pick(dark);
}

function pick(dark: boolean): string {
  return [dark].map((d) => (d ? "dark" : "light"))[0]!;
}
`;

/** A running `tmb dashboard`: the address it serves, and its process to stop. */
export type RunningDashboard = { url: string; process: ChildProcess };

/**
 * Starts `tmb dashboard` over `projectDir` from outside the repository, so the page's build settings
 * must come from --config; `env` adds to this process's environment, and `port` 0 takes a free one.
 */
export function spawnDashboard(projectDir: string, env: Record<string, string> = {}, port = 0): Promise<RunningDashboard> {
  const server = spawn(process.execPath, [`--config=${path.join(ROOT, "bunfig.toml")}`, CLI, "dashboard", "--port", String(port), "--project", projectDir], {
    cwd: projectDir,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  server.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tmb dashboard did not start: ${stderr}`)), 30_000);
    server.once("exit", (code) => reject(new Error(`tmb dashboard exited ${code}: ${stderr}`)));
    createInterface({ input: server.stdout! }).on("line", (line) => {
      const match = /: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve({ url: match[1]!, process: server });
      }
    });
  });
}

async function startDashboard(projectDir: string): Promise<string> {
  const running = await spawnDashboard(projectDir);
  child = running.process;
  return running.url;
}

export async function startServer(): Promise<void> {
  realFetch = globalThis.fetch;
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-")));
  ids = seedRecord(scratch);
  // A git repository, so the code graph page has a base branch to read.
  mkdirSync(path.join(scratch, "src"), { recursive: true });
  writeFileSync(path.join(scratch, "src", "theme.ts"), GRAPH_SOURCE);
  // A file in no language Linguist knows, so the page's files per language has a "no language" row.
  writeFileSync(path.join(scratch, "notes.zzqx"), "data\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "src", "notes.zzqx"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first"]]) {
    const result = spawnSync("git", args, { cwd: scratch, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
  base = await startDashboard(scratch);
}

/**
 * Removes happy-dom from the globals once the page's own work has stopped. Happy-dom's pending
 * timers and requests are aborted first: unregister takes `window` away before it closes the
 * window, so a task left pending would otherwise run without it. Callers unmount React and clear
 * their queries before this, so nothing schedules new work after it.
 */
export async function stopDom(): Promise<void> {
  if (!GlobalRegistrator.isRegistered) return;
  const happyDOM = (globalThis as unknown as { happyDOM?: { abort(): Promise<void> } }).happyDOM;
  await happyDOM?.abort();
  await GlobalRegistrator.unregister();
}

export async function stopServer(): Promise<void> {
  await stopDom();
  globalThis.fetch = realFetch;
  child?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
}

/** How often a test asks again whether a graph is built. */
const GRAPH_POLL_MS = 100;

/** Reads a graph route, `get`, until it answers other than that the repo's graph is being built, as the page does when the build ends. */
export async function onceBuilt(get: () => Promise<Response>): Promise<Response> {
  for (;;) {
    const res = await get();
    if (res.status !== 409 || ((await res.clone().json()) as ApiFailure).error !== "building") return res;
    await Bun.sleep(GRAPH_POLL_MS);
  }
}

/** A read of the code graph as its route answers it: the read, with the commit and base branch it was read at. */
export type GraphRead<T> = T & { commit: string | null; baseBranch: string };

/** An API answer that is not 200: what failed, and the message the page shows. */
export type ApiFailure = { error: string; message: string };

/** Reads an API route that must answer 200; `T` is the shape the route answers. */
export const api = async <T>(route: string): Promise<T> => {
  const res = await realFetch(new URL(`api/${route}`, base));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

export async function token(): Promise<string> {
  return (await api<{ token: string }>("token")).token;
}

export function post(route: string, body: unknown, headers: Record<string, string> = {}) {
  return realFetch(new URL(`api/${route}`, base), {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
