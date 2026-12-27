// A stand-in engine for the front's tests that serves build argv[2]. It answers the opening
// exchange and every tool call with its version, but for these tools:
// - `stall` is never answered, as tmb's engine never answers a call the host cancelled;
// - `slow` is answered after `ms`;
// - `refuse` is refused after `ms` as one a newer record stopped, unless this build is `reads`;
//   with `mark: false` the refusal carries no rerun mark;
// - `input` is answered with a request for the host's input, until the call comes with a `requestState`;
// - `ask` asks the host for input under the id 1, and is answered with what the host said;
// - `meta` is answered with the call's `_meta` as it came, in JSON;
// - `issue_create` with a blank `title` is refused, as tmb's own is;
// - `big` is answered with its version and `size` more characters;
// - `die` ends the engine after `ms`, unanswered;
// - `gone` is answered with a JSON-RPC error, as a tool the build does not have.
// `slow`, `refuse` and `die` with a `gate` wait until that file exists instead of `ms`.
// It says which cancels it hears in a `notifications/message`, and appends its version to the file
// STALL_ENGINE_LOG names once its input closes. It answers `server/discover` only when argv[3]
// names the protocol version it offers, unless the request names a newer one, and refuses any other
// request as an unknown method. A tool call that names its protocol version is answered with the
// engine's name and version in the result's `_meta`, as tmb's engine answers one.
// As tmb's engine, it refuses `server/discover` and `subscriptions/listen` when their `_meta` lacks the
// protocol version, the client's info or its capabilities.
// Offering a protocol version, it also ends a `subscriptions/listen` right after acknowledging it,
// which shows the host under which id it was opened; with STALL_ENGINE_LISTENS=1, or `listens` as
// argv[4], it keeps it open until its input closes, as tmb's engine does. With STALL_ENGINE_LINGERS it ends that many
// milliseconds after its input closes, and the file STALL_ENGINE_CLOSING names gets its version at once.
// It answers `tools/list` with no tool, or with what the JSON file STALL_ENGINE_TOOLS names holds for the
// code-graph it names, else for its version: the pages of its list, one an answer, or "silent" to never answer. Opened with
// `server/discover`, it refuses a `tools/list` whose `_meta` lacks what the other requests need.
// With STALL_ENGINE_CODE_GRAPH it names, as tmb's engine does, the code-graph that file held as it started.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

// Written out, not imported: two builds share this name, so it may never change, and importing the
// engine's source would make every stand-in slow to start.
const RERUN_KEY = "trustmybot/rerun";
const codeGraph = process.env.STALL_ENGINE_CODE_GRAPH ? { "trustmybot/code-graph": readFileSync(process.env.STALL_ENGINE_CODE_GRAPH, "utf8") } : {};

const version = process.argv[2];
if (version === undefined) throw new Error("usage: stall-engine.ts <version> [protocol version [listens]]");

const protocol = process.argv[3];
const listed = (process.env.STALL_ENGINE_TOOLS ? JSON.parse(readFileSync(process.env.STALL_ENGINE_TOOLS, "utf8")) : {}) as Record<string, unknown[][] | "silent">;
const pages = listed[codeGraph["trustmybot/code-graph"] ?? version] ?? listed[version] ?? [[]];
/** Whether the host opened this engine as one of MCP 2026-07-28. */
let discovered = false;
const listens = process.argv[4] === "listens" || process.env.STALL_ENGINE_LISTENS === "1";

type Arguments = { title?: string; ms?: number; gate?: string; size?: number; reads?: string; mark?: boolean };
type Incoming = { id?: string | number; method?: string; result?: unknown; params?: { name?: string; cursor?: string; arguments?: Arguments; requestState?: string; protocolVersion?: string; requestId?: unknown; _meta?: Record<string, unknown> } };

const send = (message: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const serverInfo = { "io.modelcontextprotocol/serverInfo": { name: "tmb", version } };
/** The calls that named their protocol version. */
const described = new Set<string | number>();
const say = (id: string | number, text: string, rest: { isError?: boolean; _meta?: Record<string, unknown> } = {}) =>
  send({ id, result: { content: [{ type: "text", text }], ...rest, ...(described.has(id) ? { _meta: { ...rest._meta, ...serverInfo } } : {}) } });
/** What an MCP 2026-07-28 request must say of itself in its `_meta`. */
const ENVELOPE = ["protocolVersion", "clientInfo", "clientCapabilities"].map((key) => `io.modelcontextprotocol/${key}`);
const endListen = (id: string | number) => send({ id, result: { resultType: "complete", _meta: { "stand-in": version } } });
const listening: (string | number)[] = [];
const lacksEnvelope = (message: Incoming) => ENVELOPE.some((key) => message.params?._meta?.[key] === undefined);

function listTools(id: string | number, message: Incoming): void {
  if (pages === "silent") return;
  if (discovered && lacksEnvelope(message)) {
    send({ id, error: { code: -32602, message: "Invalid _meta envelope" } });
    return;
  }
  const page = Number(message.params?.cursor ?? 0);
  send({ id, result: { tools: pages[page], ...(page + 1 < pages.length ? { nextCursor: String(page + 1) } : {}) } });
}

/** The call waiting for the host's answer to this engine's own request. */
let asking: string | number | null = null;

async function call(id: string | number, name: string | undefined, { title, ms = 0, gate, size = 0, reads, mark = true }: Arguments): Promise<void> {
  if (name === "stall") return;
  if (name === "gone") {
    send({ id, error: { code: -32602, message: "Unknown tool: gone" } });
    return;
  }
  if (name === "ask") {
    asking = id;
    send({ id: 1, method: "elicitation/create", params: { message: version } });
    return;
  }
  if (name === "slow" || name === "refuse" || name === "die") {
    if (gate === undefined) await Bun.sleep(ms);
    else while (!existsSync(gate)) await Bun.sleep(5);
  }
  if (name === "die") process.exit(3);
  if (name === "refuse" && version !== reads) say(id, `${version} refuses`, { isError: true, ...(mark ? { _meta: { [RERUN_KEY]: true } } : {}) });
  else if (name === "issue_create" && title === "") say(id, "title must not be blank", { isError: true });
  else say(id, name === "big" ? version + "x".repeat(size) : version!);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line) as Incoming;
  if (message.method === "notifications/cancelled") send({ method: "notifications/message", params: { data: `${version} heard the cancel of ${String(message.params?.requestId)}` } });
  if (message.id === undefined) return;
  if (message.method === undefined) {
    if (asking !== null && message.id === 1) say(asking, `${version} was told ${JSON.stringify(message.result)}`);
  } else if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tmb", version }, _meta: codeGraph } });
  } else if (protocol !== undefined && (message.method === "server/discover" || message.method === "subscriptions/listen") && lacksEnvelope(message)) {
    send({ id: message.id, error: { code: -32602, message: "Invalid _meta envelope" } });
  } else if (message.method === "server/discover" && protocol !== undefined && !(String(message.params?._meta?.["io.modelcontextprotocol/protocolVersion"]) > protocol)) {
    discovered = true;
    send({ id: message.id, result: { supportedVersions: [protocol], capabilities: { tools: {} }, _meta: { ...serverInfo, ...codeGraph } } });
  } else if (message.method === "subscriptions/listen" && protocol !== undefined) {
    send({ method: "notifications/subscriptions/acknowledged", params: { notifications: {}, _meta: { "io.modelcontextprotocol/subscriptionId": message.id } } });
    if (listens) listening.push(message.id);
    else endListen(message.id);
  } else if (message.method === "tools/list") {
    listTools(message.id, message);
  } else if (message.method !== "tools/call") {
    send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  } else if (message.params?.name === "meta") {
    say(message.id, JSON.stringify(message.params._meta));
  } else if (message.params?.name === "input" && message.params.requestState === undefined) {
    send({ id: message.id, result: { resultType: "input_required", requestState: version } });
  } else {
    if (message.params?._meta?.["io.modelcontextprotocol/protocolVersion"] !== undefined) described.add(message.id);
    void call(message.id, message.params?.name, message.params?.arguments ?? {});
  }
});
lines.once("close", async () => {
  if (process.env.STALL_ENGINE_CLOSING) appendFileSync(process.env.STALL_ENGINE_CLOSING, `${version}\n`);
  for (const id of listening) endListen(id);
  await Bun.sleep(Number(process.env.STALL_ENGINE_LINGERS ?? 0));
  try {
    if (process.env.STALL_ENGINE_LOG) appendFileSync(process.env.STALL_ENGINE_LOG, `${version}\n`);
  } catch {
    // The test ended first and removed its folder.
  }
  process.exit(0);
});
