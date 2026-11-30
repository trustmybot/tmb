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

/** Starts `tmb dashboard` from outside the repository, so the page's build settings must come from --config. */
function startDashboard(projectDir: string): Promise<string> {
  child = spawn(process.execPath, [`--config=${path.join(ROOT, "bunfig.toml")}`, CLI, "dashboard", "--port", "0", "--project", projectDir], {
    cwd: scratch,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tmb dashboard did not start: ${stderr}`)), 30_000);
    child.once("exit", (code) => reject(new Error(`tmb dashboard exited ${code}: ${stderr}`)));
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const match = /: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
  });
}

export async function startServer(): Promise<void> {
  realFetch = globalThis.fetch;
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-")));
  ids = seedRecord(scratch);
  // A git repository, so the code graph page has a base branch to read.
  mkdirSync(path.join(scratch, "src"), { recursive: true });
  writeFileSync(path.join(scratch, "src", "theme.ts"), GRAPH_SOURCE);
  for (const args of [["init", "-q", "-b", "main"], ["add", "src"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first"]]) {
    const result = spawnSync("git", args, { cwd: scratch, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
  base = await startDashboard(scratch);
}

export async function stopServer(): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  globalThis.fetch = realFetch;
  child?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
}

export const api = async (route: string) => {
  const res = await realFetch(new URL(`api/${route}`, base));
  expect(res.status).toBe(200);
  return (await res.json()) as any;
};

export async function token(): Promise<string> {
  return (await api("token")).token as string;
}

export function post(route: string, body: unknown, headers: Record<string, string> = {}) {
  return realFetch(new URL(`api/${route}`, base), {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
