// What each host's session is told loads a tool's new definition after its tool server moved to another
// build (docs/flows/1_INSTALL.md, "Hot update"): each adapter's words, and tmb's own `mcp` command,
// with stand-in engines, saying those of the host it runs for.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WORDS: Record<string, string> = {
  "claude-code": "`/compact`, or a subagent started now,",
  codex: "A new Codex session",
  antigravity: "A new agy session",
};

test("each host names what reloads the tool definitions, and none another host's command", () => {
  expect(Object.fromEntries(HOST_ADAPTERS.map(({ id, reloadTools }) => [id, reloadTools]))).toEqual(WORDS);
});

const PROGRAM = path.join(import.meta.dir, "../cli/updates/session-program.ts");
const OWN = "1.0.0";
const INSTALLED = "2.0.0";
type Answer = { id?: unknown; result?: { content?: { text: string }[] } };

// The installed build is a shell script here.
describe.skipIf(process.platform === "win32")("the line that tells of a move", () => {
  let scratch: string;
  let record: TestRecord;
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-reload-tools-")));
    record = openRecord();
  });
  afterEach(() => {
    record.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  for (const [host, words] of [...Object.entries(WORDS), ["a-host-with-no-adapter", "A new session"]] as const) {
    test(`uses the words of ${host}`, async () => {
      const installed = path.join(scratch, "tmb");
      // It takes no front over, so the session's front stays the process started here.
      const install = (version: string) => {
        writeFileSync(`${installed}.next`, `#!/bin/sh\ncase "$*" in *--takes-over*) exit 2;; esac\nexec '${process.execPath}' '${PROGRAM}' ${version} "$@"\n`);
        chmodSync(`${installed}.next`, 0o755);
        renameSync(`${installed}.next`, installed);
      };
      const tools = path.join(scratch, "tools.json");
      writeFileSync(tools, JSON.stringify({ [OWN]: [[]], [INSTALLED]: [[{ name: "added", inputSchema: { type: "object" } }]] }));
      install(OWN);
      const env: Record<string, string | undefined> = { ...process.env, HOME: scratch, TMB_STATE_DIR: path.join(scratch, "state"), TMB_UPDATE_FILE: installed, TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9", STALL_ENGINE_TOOLS: tools };
      for (const name of ["TMB_NO_UPDATE", "TMB_HANDED_OVER", "TMB_INSTALLED_FILE"]) delete env[name];
      const front = Bun.spawn([installed, "mcp", "--host", host, "--project", record.dir], { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      try {
        const answers = createInterface({ input: Readable.fromWeb(front.stdout as never) })[Symbol.asyncIterator]();
        const ask = async (id: number, method: string, params: Record<string, unknown>) => {
          front.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
          for (;;) {
            const { value, done } = await answers.next();
            if (done) throw new Error(`the front ended before it answered ${method}`);
            const answer = JSON.parse(value) as Answer;
            if (answer.id === id) return (answer.result?.content ?? []).map((part) => part.text);
          }
        };
        await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        install(INSTALLED);
        const [answer, note] = await ask(2, "tools/call", { name: "echo", arguments: {} });
        expect(answer).toBe(INSTALLED);
        expect(note).toContain("- New tools: added");
        expect(note).toEndWith(`. ${words} loads the full new definitions.`);
      } finally {
        front.stdin.end();
        await front.exited;
      }
    });
  }
});
