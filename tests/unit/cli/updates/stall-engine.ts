// A stand-in engine for tool-front-cancel.test.ts that serves build argv[2]. It answers the
// opening exchange and every tool call with its version, except a call to the tool `stall`, which
// it never answers, as tmb's engine never answers a call the host cancelled.
import { createInterface } from "node:readline";

const version = process.argv[2];
if (version === undefined) throw new Error("usage: stall-engine.ts <version>");

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line) as { id?: string | number; method?: string; params?: { name?: string; protocolVersion?: string } };
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tmb", version } } });
  } else if (message.method === "tools/call" && message.params?.name !== "stall") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: version }] } });
  }
});
