import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { usageOfTranscriptFile } from "../../../src/adapters/claude-code/usage.ts";
import { openProjectStore, projectDbPath, type Store } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const HOST = "claude-code";
const MESSAGE_TEXT = "the text of a message";
let dir: string;
let config: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-reconcile-claude-"));
  config = path.join(dir, "claude");
  mkdirSync(path.join(config, "projects", "project"), { recursive: true });
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const request = (id: string, sessionId: string, inputTokens: number) =>
  JSON.stringify({ type: "assistant", sessionId, timestamp: "2026-12-01T10:00:00Z", message: { id, model: "m", content: MESSAGE_TEXT, usage: { input_tokens: inputTokens, output_tokens: 1 } } });

/** A session recorded with every request of its transcript, copies included; returns the transcript's file. */
function recordedSession(hostSessionId: string, ...requests: string[]): string {
  const file = path.join(config, "projects", "project", `${hostSessionId}.jsonl`);
  writeFileSync(file, requests.join("\n"));
  store.openSession({ host: HOST, hostSessionId, role: "planner" });
  store.endSession(HOST, hostSessionId, usageOfTranscriptFile(file));
  return file;
}

function run(...options: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["bun", "scripts/reconcile-claude-usage.ts", "--project", dir, ...options], { env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  expect(stderr.toString()).toBe("");
  expect(exitCode).toBe(0);
  expect(stdout.toString()).not.toContain(MESSAGE_TEXT);
  return JSON.parse(stdout.toString());
}

const session = (hostSessionId: string) => store.sessionOf(HOST, hostSessionId)!;
const inputTokensOf = (hostSessionId: string) => session(hostSessionId).cost!.map(({ inputTokens }) => inputTokens);

function eventCount(): number {
  const db = new Database(projectDbPath(dir), { readonly: true });
  try {
    return (db.query("SELECT count(*) AS count FROM events").get() as { count: number }).count;
  } finally {
    db.close();
  }
}

test("a dry run names the correction and writes nothing", () => {
  recordedSession("first", request("a", "first", 100));
  recordedSession("edited", request("a", "first", 100), request("b", "edited", 7));
  const events = eventCount();
  const result = run();
  expect(result.mode).toBe("preview");
  expect(result.alreadyCorrect).toBe(1);
  expect(result.corrections).toEqual([{
    id: session("edited").id,
    hostSessionId: "edited",
    before: { inputTokens: 107, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    after: { inputTokens: 7, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }]);
  expect(result.leftSessions).toEqual([]);
  expect(inputTokensOf("edited")).toEqual([107]);
  expect(eventCount()).toBe(events);
});

test("--apply sets the totals, their parts and their amount, keeps the end, and a second run writes nothing", () => {
  recordedSession("first", request("a", "first", 100));
  recordedSession("edited", request("a", "first", 100), request("b", "edited", 7));
  recordedSession("copy", request("a", "first", 100));
  const { endedAt } = session("edited");
  expect(run("--apply").corrected).toBe(2);
  expect(inputTokensOf("first")).toEqual([100]);
  expect(inputTokensOf("edited")).toEqual([7]);
  expect(session("copy").cost).toEqual([]);
  expect(session("edited").cost![0]!.parts!.map(({ inputTokens }) => inputTokens)).toEqual([7]);
  expect(session("edited").endedAt).toBe(endedAt);
  expect(store.history(session("edited").id).at(-1)!.data.amount).toEqual(session("edited").amount);

  const events = eventCount();
  const again = run("--apply");
  expect([again.corrected, again.alreadyCorrect, again.left]).toEqual([0, 3, 0]);
  expect(eventCount()).toBe(events);
});

test("a session with no transcript, with totals that do not match it, or with no totals is left and named", () => {
  rmSync(recordedSession("gone", request("a", "first", 100), request("b", "gone", 7)));
  const grown = recordedSession("grown", request("a", "first", 100), request("b", "grown", 7));
  writeFileSync(grown, [request("a", "first", 100), request("b", "grown", 7), request("c", "grown", 5)].join("\n"));
  writeFileSync(path.join(config, "projects", "project", "unmeasured.jsonl"), request("d", "unmeasured", 3));
  store.openSession({ host: HOST, hostSessionId: "unmeasured", role: "planner" });
  store.openSession({ host: "codex", hostSessionId: "thread", role: "planner" });
  const events = eventCount();
  const result = run("--apply");
  expect(result.corrected).toBe(0);
  expect(result.leftSessions).toEqual([
    { id: session("gone").id, hostSessionId: "gone", reason: "no transcript" },
    { id: session("grown").id, hostSessionId: "grown", reason: "recorded totals do not match the transcript" },
    { id: session("unmeasured").id, hostSessionId: "unmeasured", reason: "no recorded totals" },
  ]);
  expect(inputTokensOf("gone")).toEqual([107]);
  expect(inputTokensOf("grown")).toEqual([107]);
  expect(eventCount()).toBe(events);
});

test("a dry run makes no record in a project without one", () => {
  const missing = path.join(dir, "missing");
  const { exitCode } = Bun.spawnSync(["bun", "scripts/reconcile-claude-usage.ts", "--project", missing]);
  expect(exitCode).not.toBe(0);
  expect(existsSync(missing)).toBe(false);
});
