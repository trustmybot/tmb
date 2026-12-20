// A tool call's `_meta` reaches the engine through the front unchanged, so an engine whose host
// names its session there records the call under it (ADAPTERS.md "The tool server learns its
// session the host's way"). The engine is tmb's own tool server, with a fake reader.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { openProjectStore, projectDbPath, SCHEMA_VERSION } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENGINE = path.join(import.meta.dir, "meta-engine.ts");

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-meta-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

type Answer = { id?: unknown; result?: { isError?: boolean; content?: { text: string }[] }; error?: unknown };

describe("the front forwards a tool call's _meta", () => {
  test("a call's _meta reaches the engine, which records the call under the session it names", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const answers = new Map<unknown, (answer: Answer) => void>();
    createInterface({ input: output }).on("line", (line) => {
      const answer = JSON.parse(line) as Answer;
      answers.get(answer.id)?.(answer);
    });
    const ask = (id: number, method: string, params: Record<string, unknown>) =>
      new Promise<Answer>((resolve) => {
        answers.set(id, resolve);
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    const front = runFront({
      ownEngine: [process.execPath, ENGINE, project],
      installedEngine: null,
      installedVersion: () => null,
      moveWait: () => null,
      ownSchema: SCHEMA_VERSION,
      installedSchema: () => null,
      onWait: () => {},
      env: { ...process.env },
      onVersion: () => {},
      onMoveFailed: () => {},
      reconnect: "restart it",
      program: "tmb",
      input,
      output,
    });
    const opening = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(opening.error).toBeUndefined();
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const call = await ask(2, "tools/call", { name: "issue_create", arguments: { title: "Through the front" }, _meta: { sessionId: "host-front" } });
    expect(call.result?.isError).toBeFalsy();
    const issueId = (JSON.parse(call.result!.content![0]!.text) as { id: string }).id;
    input.end();
    expect(await front).toBe(0);

    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      expect(db.query("SELECT host, host_session_id FROM sessions").all()).toEqual([{ host: "test-host", host_session_id: "host-front" }]);
      const recorded = db.query("SELECT s.host_session_id FROM events e JOIN sessions s ON s.id = e.actor_session WHERE e.record_id = ?").all(issueId);
      expect(recorded.length).toBeGreaterThan(0);
      for (const row of recorded) expect(row).toEqual({ host_session_id: "host-front" });
    } finally {
      db.close();
    }
  });
});
