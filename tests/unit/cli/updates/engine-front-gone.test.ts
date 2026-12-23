// An engine whose front dies while the engine starts ends by itself: real processes, tmb's own
// `mcp --engine` and a stand-in front. An engine that a real front starts is in front-replacement.test.ts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";
import { endLeftovers, eventuallyEnded } from "./process-end.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let scratch: string;
let record: TestRecord;
let engines: number[];

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-gone-")));
  record = openRecord();
  engines = [];
});

afterEach(() => {
  endLeftovers(engines);
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** Starts an engine whose front sends `lines` and is killed at once; returns the engine's process id. */
function orphan(lines: Record<string, unknown>[]): number {
  const state = path.join(scratch, "state");
  mkdirSync(state);
  // No language tool is downloaded for the code graph.
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  const engine = [process.execPath, path.join(REPO_ROOT, "src", "cli", "index.ts"), "mcp", "--engine", "--host", "test", "--project", record.dir];
  const front = spawnSync(process.execPath, [path.join(import.meta.dir, "dying-front.ts"), ...engine], {
    env: { ...process.env, HOME: scratch, TMB_STATE_DIR: state, TMB_HANDED_OVER: "1", DYING_FRONT_SENDS: lines.map((line) => `${JSON.stringify({ jsonrpc: "2.0", ...line })}\n`).join("") },
    // The engine inherits stderr: a pipe there would have this call wait for the engine's end.
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
  });
  const pid = Number(front.stdout.trim());
  expect(front.signal).toBe("SIGKILL");
  expect(pid).toBeGreaterThan(1);
  engines.push(pid);
  return pid;
}

describe.skipIf(process.platform === "win32")("an engine whose front is killed as the engine starts", () => {
  test("ends when a request waits that it can no longer answer", async () => {
    const engine = orphan([{ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }, { method: "notifications/initialized" }]);
    expect(await eventuallyEnded([engine])).toEqual([]);
  });

  test("ends when it was sent nothing", async () => {
    expect(await eventuallyEnded([orphan([])])).toEqual([]);
  });
});
