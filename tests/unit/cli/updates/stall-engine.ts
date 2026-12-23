// A stand-in engine for the front's tests that serves build argv[2]. It answers the opening
// exchange and every tool call with its version, but for these tools:
// - `stall` is never answered, as tmb's engine never answers a call the host cancelled;
// - `slow` is answered after `ms`;
// - `refuse` is refused after `ms` as one a newer record stopped, unless this build is `reads`;
//   with `mark: false` the refusal carries no rerun mark;
// - `ask` asks the host for input under the id 1, and is answered with what the host said;
// - `die` ends the engine after `ms`, unanswered.
// It says which cancels it hears in a `notifications/message`, and appends its version to the file
// STALL_ENGINE_LOG names once its input closes. It answers `server/discover` only when argv[3]
// names the protocol version it offers, and refuses any other request as an unknown method.
// Offering a protocol version, it also ends a `subscriptions/listen` right after acknowledging it,
// which shows the host under which id it was opened.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { RERUN_KEY } from "../../../../src/engine/index.ts";

const version = process.argv[2];
if (version === undefined) throw new Error("usage: stall-engine.ts <version> [protocol version]");

const protocol = process.argv[3];

type Arguments = { ms?: number; reads?: string; mark?: boolean };
type Incoming = { id?: string | number; method?: string; result?: unknown; params?: { name?: string; arguments?: Arguments; protocolVersion?: string; requestId?: unknown } };

const send = (message: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const say = (id: string | number, text: string, rest: Record<string, unknown> = {}) => send({ id, result: { content: [{ type: "text", text }], ...rest } });
/** The call waiting for the host's answer to this engine's own request. */
let asking: string | number | null = null;

async function call(id: string | number, name: string | undefined, { ms = 0, reads, mark = true }: Arguments): Promise<void> {
  if (name === "stall") return;
  if (name === "ask") {
    asking = id;
    send({ id: 1, method: "elicitation/create", params: { message: version } });
    return;
  }
  if (name === "slow" || name === "refuse" || name === "die") await Bun.sleep(ms);
  if (name === "die") process.exit(3);
  if (name === "refuse" && version !== reads) say(id, `${version} refuses`, { isError: true, ...(mark ? { _meta: { [RERUN_KEY]: true } } : {}) });
  else say(id, version!);
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line) as Incoming;
  if (message.method === "notifications/cancelled") send({ method: "notifications/message", params: { data: `${version} heard the cancel of ${String(message.params?.requestId)}` } });
  if (message.id === undefined) return;
  if (message.method === undefined) {
    if (asking !== null && message.id === 1) say(asking, `${version} was told ${JSON.stringify(message.result)}`);
  } else if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tmb", version } } });
  } else if (message.method === "server/discover" && protocol !== undefined) {
    send({ id: message.id, result: { supportedVersions: [protocol], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "tmb", version } } } });
  } else if (message.method === "subscriptions/listen" && protocol !== undefined) {
    send({ method: "notifications/subscriptions/acknowledged", params: { notifications: {}, _meta: { "io.modelcontextprotocol/subscriptionId": message.id } } });
    send({ id: message.id, result: { resultType: "complete", _meta: { "stand-in": version } } });
  } else if (message.method !== "tools/call") {
    send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  } else {
    void call(message.id, message.params?.name, message.params?.arguments ?? {});
  }
});
lines.once("close", () => {
  try {
    if (process.env.STALL_ENGINE_LOG) appendFileSync(process.env.STALL_ENGINE_LOG, `${version}\n`);
  } catch {
    // The test ended first and removed its folder.
  }
  process.exit(0);
});
