// A run's tool calls as every adapter's transcript reader gives them, whatever its host's transcript looks like.
import type { ToolUse } from "../../engine/index.ts";
import { isObject } from "./json-file.ts";

/** A run's tool calls in all, and per tool name its calls and the characters its results held. */
export type ToolCounts = { toolCalls: number; tools: Record<string, ToolUse> };

/** One tool call: its tool's name, and its result's content; undefined while the transcript holds none. */
export type ToolCall = { readonly name: string; readonly result?: unknown };

/** The characters of a tool result's text: its content as text, or the text blocks it holds; an image counts none. */
function resultChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum: number, block: unknown) => sum + (isObject(block) && typeof block.text === "string" ? block.text.length : 0), 0);
}

export function toolCountsOf(calls: readonly ToolCall[]): ToolCounts {
  const tools: Record<string, ToolUse> = {};
  for (const { name, result } of calls) {
    const tool = (tools[name] ??= { calls: 0, resultChars: 0 });
    tool.calls += 1;
    tool.resultChars += resultChars(result);
  }
  return { toolCalls: calls.length, tools };
}
