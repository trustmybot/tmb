// A built tmb's tool server as a host's agent reaches it: `tmb mcp`, spoken to over stdio in JSON-RPC, one
// message per line. Uses only bun, so it runs where no package is installed: the chain's container, and
// the smoke test of a published install.
export type ToolAnswer = { ok: boolean; text: string; json: unknown };

/** Starts the tool server of the tmb `program` in `project` with the environment `env`, calls each tool in turn and stops it; `as` is the host that asks and the `_meta` it sends with each call. */
export async function askToolServer(program: string, project: string, env: Record<string, string | undefined>, calls: { name: string; args: Record<string, unknown> }[], as: { host: string; meta?: Record<string, unknown> } = { host: "claude-code" }): Promise<ToolAnswer[]> {
  const child = Bun.spawn([program, "mcp", "--host", as.host], {
    cwd: project,
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const messages: unknown[] = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tmb-test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...calls.map((call, index) => ({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name: call.name, arguments: call.args, ...(as.meta === undefined ? {} : { _meta: as.meta }) } })),
  ];
  for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  await child.stdin.flush();

  const answers = new Map<number, ToolAnswer>();
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Bun.sleep(120_000).then(() => "timeout" as const);
  try {
    while (answers.size < calls.length) {
      const read = await Promise.race([reader.read(), deadline]);
      if (read === "timeout" || read.done) break;
      buffer += decoder.decode(read.value, { stream: true });
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line === "") continue;
        const message = JSON.parse(line) as { id?: number; result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message: string } };
        if (typeof message.id !== "number" || message.id === 0) continue;
        const text = message.error?.message ?? message.result?.content?.map((part) => part.text ?? "").join("") ?? "";
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          // A refusal or a plain answer is text.
        }
        answers.set(message.id, { ok: message.error === undefined && message.result?.isError !== true, text, json });
      }
    }
  } finally {
    child.kill();
    await child.exited;
  }
  return calls.map((call, index) => answers.get(index + 1) ?? { ok: false, text: `the tool server gave no answer to ${call.name}`, json: null });
}
