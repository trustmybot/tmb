import type { ToolCall } from "./cases.ts";

type StreamBlock = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
};

type StreamEvent = {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  message?: { content?: unknown };
};

function skillName(call: ToolCall): string | undefined {
  if (call.name === "Skill" && typeof call.input.skill === "string") return call.input.skill.replace(/^.*:/, "");
  if (call.name === "Read" && typeof call.input.file_path === "string") {
    return /\.claude[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/.exec(call.input.file_path)?.[1];
  }
}

export function scoreSession(stream: string) {
  const calls: ToolCall[] = [];
  const identifiedCalls = new Map<string, ToolCall>();
  const successfulIds = new Set<string>();
  let result: StreamEvent | undefined;
  for (const line of stream.split("\n")) {
    let event: StreamEvent | null;
    try {
      event = JSON.parse(line) as StreamEvent | null;
    } catch {
      continue;
    }
    if (!event || typeof event !== "object") continue;
    if (event.type === "result") result = event;
    if (!Array.isArray(event.message?.content)) continue;
    for (const block of event.message.content as StreamBlock[]) {
      if (!block || typeof block !== "object") continue;
      if (event.type === "assistant" && block.type === "tool_use" && block.name) {
        const call = { name: block.name, input: block.input ?? {} };
        calls.push(call);
        if (block.id) identifiedCalls.set(block.id, call);
      }
      if (event.type === "user" && block.type === "tool_result" && block.tool_use_id && block.is_error !== true) {
        successfulIds.add(block.tool_use_id);
      }
    }
  }
  const successful = [...identifiedCalls].filter(([id]) => successfulIds.has(id)).map(([, call]) => call);
  const loaded = [...new Set(successful.map(skillName).filter((name): name is string => name !== undefined))];
  const preloadedRoles = [...new Set(successful.flatMap((call) =>
    (call.name === "Agent" || call.name === "Task") && typeof call.input.subagent_type === "string" ? [call.input.subagent_type] : [],
  ))];
  return {
    calls,
    loaded,
    preloadedRoles,
    completed(status: number, triggering: boolean): boolean {
      if (triggering && (status === 0 || status === 1) && result?.subtype === "error_max_turns") return true;
      return status === 0 && result?.subtype === "success" && result.is_error !== true;
    },
  };
}
