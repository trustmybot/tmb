// A stand-in engine for tool-front-cancel.test.ts that serves build argv[2]. It answers the
// opening exchange and every tool call with its version, except a call to the tool `stall`, which
// it never answers, as tmb's engine never answers a call the host cancelled. It answers
// `server/discover` only when argv[3] names the protocol version it offers, and refuses any other
// request as an unknown method. Offering a protocol version, it also ends a `subscriptions/listen`
// right after acknowledging it, which shows the host under which id it was opened.
import { createInterface } from "node:readline";

const version = process.argv[2];
if (version === undefined) throw new Error("usage: stall-engine.ts <version>");

const protocol = process.argv[3];

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line) as { id?: string | number; method?: string; params?: { name?: string; protocolVersion?: string } };
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tmb", version } } });
  } else if (message.method === "server/discover" && protocol !== undefined) {
    send({ jsonrpc: "2.0", id: message.id, result: { supportedVersions: [protocol], capabilities: { tools: {} } } });
  } else if (message.method === "subscriptions/listen" && protocol !== undefined) {
    send({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: { notifications: {}, _meta: { "io.modelcontextprotocol/subscriptionId": message.id } } });
    send({ jsonrpc: "2.0", id: message.id, result: { resultType: "complete", _meta: { "stand-in": version } } });
  } else if (message.method !== "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  } else if (message.params?.name !== "stall") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: version }] } });
  }
});
