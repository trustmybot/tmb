// The engine names the code-graph it loaded in its answer to the host's opening, in both protocols, which
// a session's front reads to move the session to a newer one (src/cli/updates/tool-front.ts).
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY } from "@modelcontextprotocol/server";
import path from "node:path";
import { SERVER_ICONS } from "../../../../src/engine/tools/server-icons.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
beforeEach(() => {
  record = openRecord();
});
afterEach(() => record.close());

const SERVER = path.resolve(import.meta.dir, "../../../../src/engine/tools/index.ts");
const MODERN = { [PROTOCOL_VERSION_META_KEY]: "2026-07-28", [CLIENT_INFO_META_KEY]: { name: "t", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} };

/** The `_meta` of the answer to `method` of an engine that loaded `codeGraph`. */
async function metaOf(method: string, params: object, codeGraph: string | null): Promise<Record<string, unknown> | undefined> {
  const source = `import { serveTools } from ${JSON.stringify(SERVER)}; await serveTools(${JSON.stringify({ projectDir: record.dir, host: "test", version: "1.0.0", codeGraph })});`;
  const child = Bun.spawn([process.execPath, "-e", source], { stdin: new Blob([`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`]), stdout: "pipe", stderr: "inherit" });
  const answer = JSON.parse((await new Response(child.stdout).text()).split("\n")[0]!) as { result: { _meta?: Record<string, unknown> } };
  return answer.result._meta;
}

const INITIALIZE = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };

test("in the answer to initialize", async () => {
  expect(await metaOf("initialize", INITIALIZE, "0.1.2")).toEqual({ "trustmybot/code-graph": "0.1.2" });
  expect(await metaOf("initialize", INITIALIZE, null)).toBeUndefined();
});

test("in the answer to server/discover, beside the server's name", async () => {
  expect(await metaOf("server/discover", { _meta: MODERN }, "0.1.2")).toEqual({
    "trustmybot/code-graph": "0.1.2",
    [SERVER_INFO_META_KEY]: { name: "tmb", version: "1.0.0", icons: SERVER_ICONS },
  });
});
