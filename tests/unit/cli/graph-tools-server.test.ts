// The tool server installs the code graph's missing tools in the background: it answers while that work runs.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { openView } from "../../../src/engine/workspace/fresh.ts";
import { restoreEnv, setEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { machineWithoutTools } from "../../lib/no-tools.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let state: string;
let client: Client | undefined;

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-tools-server-")));
  state = machineWithoutTools(scratch).state;
  project = path.join(scratch, "project");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, "main.ts": "export function hello() {}\n" });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, { kind: "human" }, "base_branch", "main");
  (await openView(project, opened.store)).db.close();
  opened.store.close();
  // Installs on, as on a user's machine; the engine's build is a stand-in, so nothing is downloaded.
  writeFileSync(path.join(state, "tools.json"), "{}");
  setEnv("TMB_NO_UPDATE", "0");
});

afterEach(async () => {
  await client?.close();
  client = undefined;
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

test("the server answers its first call while the tools are still being installed", async () => {
  const marker = path.join(scratch, "build");
  client = new Client({ name: "tmb-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(import.meta.dir, "graph-tools-engine.ts"), project, marker], env: process.env as Record<string, string>, stderr: "pipe" }),
  );
  while (!existsSync(`${marker}.started`)) await Bun.sleep(20);
  const answer = (await client.callTool({ name: "code_graph_map", arguments: { role: "planner" } })) as { isError?: boolean };
  expect(answer.isError).not.toBe(true);
  expect(existsSync(`${marker}.done`)).toBe(false);
  writeFileSync(`${marker}.release`, "");
  while (!existsSync(`${marker}.done`)) await Bun.sleep(20);
});

test("the server ends within a few seconds of its stdin closing, whatever the install does", async () => {
  const marker = path.join(scratch, "build");
  // The stand-in's build is never released, as a download that never answers.
  const server = Bun.spawn([process.execPath, path.join(import.meta.dir, "graph-tools-engine.ts"), project, marker], { stdin: "pipe", stdout: "ignore", stderr: "ignore", env: process.env as Record<string, string> });
  try {
    while (!existsSync(`${marker}.started`)) await Bun.sleep(20);
    const closed = Date.now();
    void server.stdin.end();
    expect(await server.exited).toBe(0);
    expect(Date.now() - closed).toBeLessThan(5000);
  } finally {
    server.kill();
  }
});
