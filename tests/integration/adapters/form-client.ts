// An MCP client that shows forms, connected in this process to tmb's own tool server: one of the 2025
// protocol, by the MCP library, and one of 2026-07-28, which the library's client does not speak yet.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, type Transport as ServerTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { QuestionForm } from "../../../src/engine/index.ts";
import { type ToolSession, toolServer } from "../../../src/engine/tools/server.ts";

export const PROTOCOLS = ["2025", "2026-07-28"] as const;
export type Protocol = (typeof PROTOCOLS)[number];

/** What the user does with a form; one that throws stands for a client that cannot show it. */
export type Fill = (form: QuestionForm) => { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> };
export type FormAnswer = { isError: boolean; text: string };
export type TestClient = { call(tool: string, args?: Record<string, unknown>): Promise<FormAnswer>; forms: QuestionForm[]; close(): Promise<void> };

type Result = { resultType?: string; requestState?: string; inputRequests?: Record<string, { method: string; params: QuestionForm }>; content?: { text: string }[]; isError?: boolean; [field: string]: unknown };
type Reply = { id?: number; result?: Result; error?: { message: string } };

const FORMS = { elicitation: { form: {}, url: {} } };

function serve(session: ToolSession): Transport {
  const [client, server] = InMemoryTransport.createLinkedPair();
  serveStdio(() => toolServer(session, "1.0.0"), { transport: server as unknown as ServerTransport });
  return client;
}

const answerOf = ({ content, isError }: Result): FormAnswer => ({ isError: isError === true, text: content?.[0]?.text ?? "" });

async function client2025(session: ToolSession, fill: Fill, capabilities: Record<string, unknown>): Promise<TestClient> {
  const forms: QuestionForm[] = [];
  const client = new Client({ name: "form-client", version: "1" }, { capabilities });
  if (capabilities.elicitation !== undefined) {
    client.setRequestHandler(ElicitRequestSchema, ({ params }): ElicitResult => {
      forms.push(params as unknown as QuestionForm);
      return fill(params as unknown as QuestionForm) as ElicitResult;
    });
  }
  await client.connect(serve(session));
  return { forms, close: () => client.close(), call: async (name, args = {}) => answerOf((await client.callTool({ name, arguments: args })) as Result) };
}

type ServerRequest = { id: string | number; method: string; params: Record<string, unknown> };

/** Sends messages as they are written, of protocol 2026-07-28 unless `meta` is null, and returns each reply; `onRequest` answers the server's own requests. */
export async function modernClient(session: ToolSession, capabilities: Record<string, unknown> = FORMS, onRequest?: (request: ServerRequest) => Record<string, unknown>) {
  const transport = serve(session);
  const waiting = new Map<number, (reply: Reply) => void>();
  transport.onmessage = (message) => {
    if (!("method" in message)) waiting.get((message as Reply).id!)?.(message as Reply);
    else if ("id" in message && onRequest !== undefined) void transport.send({ jsonrpc: "2.0", id: message.id, result: onRequest(message as ServerRequest) });
  };
  await transport.start();
  let id = 0;
  const _meta = { [PROTOCOL_VERSION_META_KEY]: "2026-07-28", [CLIENT_INFO_META_KEY]: { name: "form-client", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: capabilities };
  const send = (method: string, params: Record<string, unknown> = {}, meta: Record<string, unknown> | null = _meta) =>
    new Promise<Reply>((resolve) => {
      waiting.set(++id, resolve);
      void transport.send({ jsonrpc: "2.0", id, method, params: { ...params, ...(meta === null ? {} : { _meta: meta }) } });
    });
  return { send, close: () => transport.close() };
}

async function client2026(session: ToolSession, fill: Fill, capabilities: Record<string, unknown>): Promise<TestClient> {
  const forms: QuestionForm[] = [];
  const { send, close } = await modernClient(session, capabilities);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<FormAnswer> => {
    let more: Record<string, unknown> = {};
    for (;;) {
      const { result, error } = await send("tools/call", { name, arguments: args, ...more });
      if (result === undefined) throw new Error(error?.message);
      if (result.resultType !== "input_required") return answerOf(result);
      const inputResponses: Record<string, unknown> = {};
      for (const [key, { params }] of Object.entries(result.inputRequests!)) {
        forms.push(params);
        try {
          inputResponses[key] = fill(params);
        } catch {
          // A client that cannot show a form calls again without its answer.
        }
      }
      more = { inputResponses, requestState: result.requestState };
    }
  };
  return { forms, call, close };
}

export function formClient(protocol: Protocol, session: ToolSession, fill: Fill, capabilities: Record<string, unknown> = FORMS): Promise<TestClient> {
  return protocol === "2025" ? client2025(session, fill, capabilities) : client2026(session, fill, capabilities);
}
