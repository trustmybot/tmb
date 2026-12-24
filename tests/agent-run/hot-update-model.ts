// The scripted model of the hot-update run: a local server that answers Claude Code's requests as
// the Messages API does, so the run needs no login and spends no tokens. A user's text line
// `@@ [[{name, input}], ...]` holds the steps to take, each a list of tool calls made at once; once
// they are made, or with no such line, the model answers DONE.

export type ToolCall = { name: string; input: Record<string, unknown> };

/** The user's text that has the model take `steps`, one after the other. */
export function script(steps: ToolCall[][]): string {
  return `@@ ${JSON.stringify(steps)}`;
}

type Block = { type: string; text?: string };
type Message = { role: string; content: string | Block[] };
/** A tool as a request offers it to the model. */
export type SentTool = { name: string; input_schema?: { properties?: Record<string, unknown> } };
type Request = { model: string; stream?: boolean; messages: Message[]; tools?: SentTool[] };

export type ScriptedModel = {
  url: string;
  /**
   * Whether the session's last request that carried tools offers the tool: in full, or by its name in
   * the messages, where a host that defers tools lists it.
   */
  offers(tool: string): boolean;
  /** The `tools` of every request that carried some, oldest first. */
  readonly toolsSent: readonly SentTool[][];
  stop(): void;
};

/** The steps of the last script in the conversation, and how many of them were taken since. */
function progress(messages: Message[]): { steps: ToolCall[][]; taken: number } {
  let steps: ToolCall[][] = [];
  let at = messages.length;
  messages.forEach((message, index) => {
    if (message.role !== "user") return;
    const texts = typeof message.content === "string" ? [message.content] : message.content.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []));
    for (const line of texts.join("\n").split("\n")) {
      const start = line.indexOf("@@ [");
      if (start < 0) continue;
      try {
        steps = JSON.parse(line.slice(start + 3)) as ToolCall[][];
        at = index;
      } catch {
        // Text that only looks like a script is no script.
      }
    }
  });
  const taken = messages.slice(at + 1).filter((message) => message.role === "assistant" && Array.isArray(message.content) && message.content.some((block) => block.type === "tool_use")).length;
  return { steps, taken };
}

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;

function answer(request: Request): Response {
  const { steps, taken } = progress(request.messages);
  const calls = steps[taken] ?? [];
  const content = calls.length > 0 ? calls.map((call) => ({ type: "tool_use" as const, id: newId("toolu"), ...call })) : [{ type: "text" as const, text: "DONE" }];
  const stop = { stop_reason: calls.length > 0 ? "tool_use" : "end_turn", stop_sequence: null };
  const message = { id: newId("msg"), type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
  if (!request.stream) return Response.json({ ...message, content, ...stop });

  const events: Record<string, unknown>[] = [{ type: "message_start", message }];
  content.forEach((block, index) => {
    const [empty, delta] =
      block.type === "text"
        ? [{ ...block, text: "" }, { type: "text_delta", text: block.text }]
        : [{ ...block, input: {} }, { type: "input_json_delta", partial_json: JSON.stringify(block.input) }];
    events.push({ type: "content_block_start", index, content_block: empty }, { type: "content_block_delta", index, delta }, { type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: stop, usage: { output_tokens: 5 } }, { type: "message_stop" });
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

/** Starts the model on a free local port. */
export function scriptedModel(): ScriptedModel {
  let last: Request | null = null;
  const toolsSent: SentTool[][] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 120,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 10 });
      if (!pathname.endsWith("/v1/messages")) return Response.json({}, { status: 404 });
      const request = (await req.json()) as Request;
      if (request.tools?.length) {
        last = request;
        toolsSent.push(request.tools);
      }
      return answer(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    offers: (tool) => last !== null && (last.tools!.some(({ name }) => name === tool) || new RegExp(`${tool}(?!\\w)`).test(JSON.stringify(last.messages))),
    toolsSent,
    stop: () => void server.stop(true),
  };
}
