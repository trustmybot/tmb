// What `codex exec --json` reports of its run (developers.openai.com/codex/noninteractive, read from 0.179.0's own
// output): one JSON event per line. It names no model and no cost. A call a script makes inside Codex's `exec` tool is
// an item that starts while the `exec` item is open; the rollout counts only the `exec` call. A call of one of
// Codex's own tools there, such as the command the script runs, is that `exec` call seen again, and is not counted.
// The usage of `turn.completed` is the whole conversation's, so a resumed one's earlier use is taken off it by the rollout.
import type { HostRunReading } from "../../engine/index.ts";
import { isObject, type JsonObject, type KnownFields, StreamCalls, streamCount, StreamEvents, streamEventOf, streamText, toolCountsOf, usageOfTotals } from "../common/index.ts";
import { rolloutOf } from "./activity.ts";
import { totalBefore } from "./rollout.ts";

/** The tool whose script may call others. */
const SCRIPT_TOOL = "exec";
/** The items that are a call of one of Codex's own tools, which name none. */
const CALL_ITEMS: readonly string[] = ["command_execution", "file_change", "web_search"];

const CALL: KnownFields = { id: true, type: true, status: true };
/** The fields of each item this reader knows that the report leaves out; any other item is kept as read. */
const KNOWN_ITEMS: Readonly<Record<string, KnownFields>> = {
  tool_call: { ...CALL, tool: true },
  command_execution: { ...CALL, command: true, aggregated_output: true, exit_code: true },
  mcp_tool_call: { ...CALL, server: true, tool: true, arguments: true, result: true },
  file_change: { ...CALL, changes: true },
  web_search: { ...CALL, query: true, action: true },
  agent_message: { ...CALL, text: true, phase: true },
  reasoning: { ...CALL, text: true },
  todo_list: { ...CALL, items: true },
};

/** The name a call counts under; null for an item that is no call. */
function callName(item: JsonObject, type: string): string | null {
  const tool = streamText(item.tool);
  if (tool === null) return CALL_ITEMS.includes(type) ? type : null;
  const server = streamText(item.server);
  return server === null ? tool : `mcp__${server}__${tool}`;
}

const messageOf = (value: unknown): string | null => (isObject(value) ? streamText(value.message) : streamText(value));

export class CodexRunReader {
  private readonly events = new StreamEvents();
  private readonly calls = new StreamCalls();
  private readonly nested = new Set<unknown>();
  private readonly openScripts = new Set<unknown>();
  /** The items that are a script's `exec` call seen again. */
  private readonly seenAgain = new Set<unknown>();
  private threadId: string | null = null;
  private turns = 0;
  private usage: JsonObject | null = null;
  private status: string | null = null;
  private error: string | null = null;
  private answer: string | null = null;
  private first: string | null = null;
  private last: string | null = null;
  private readonly startedAt: string;

  /** `continues` says that the run goes on with an earlier run's conversation; the reader is then made before the run starts. */
  constructor(private readonly continues = false, private readonly now: () => Date = () => new Date()) {
    this.startedAt = now().toISOString();
  }

  read(line: string): boolean {
    const event = streamEventOf(line);
    if (event === null) return false;
    this.last = this.now().toISOString();
    this.first ??= this.last;
    const type = streamText(event.type) ?? "unnamed";
    if (isObject(event.item)) {
      const item = streamText(event.item.type) ?? "unnamed";
      const known = KNOWN_ITEMS[item];
      this.events.add(`${type}/${item}`, event, known === undefined ? {} : { type: true, item: known });
      this.item(type, item, event.item);
      return true;
    }
    this.events.add(type, event);
    if (type === "thread.started") this.threadId = streamText(event.thread_id);
    if (type === "turn.started") this.turns += 1;
    if (type === "turn.completed") this.ended("completed", event);
    if (type === "turn.failed") this.ended("failed", event);
    // Codex also reports a retry as an error, so only a turn that failed, or never ended, makes one the run's.
    if (type === "error" || type === "turn.failed") this.error = messageOf(event.error) ?? messageOf(event.message) ?? this.error;
    return true;
  }

  hostSessionId(): string | null {
    return this.threadId;
  }

  private ended(status: string, event: JsonObject): void {
    this.status = status;
    if (isObject(event.usage)) this.usage = event.usage;
  }

  private item(event: string, type: string, item: JsonObject): void {
    if (type === "agent_message") this.answer = streamText(item.text) ?? this.answer;
    const name = callName(item, type);
    if (name === null) return;
    const inScript = !this.calls.has(item.id) && this.openScripts.size > 0;
    if (inScript && CALL_ITEMS.includes(type)) this.seenAgain.add(item.id);
    if (this.seenAgain.has(item.id)) return;
    if (inScript) this.nested.add(item.id);
    this.calls.begin(item.id, name);
    if (event === "item.completed") {
      this.openScripts.delete(item.id);
      this.calls.answer(item.id, isObject(item.result) ? item.result.content : item.aggregated_output);
    } else if (type === "tool_call" && name === SCRIPT_TOOL) {
      this.openScripts.add(item.id);
    }
  }

  end(): HostRunReading {
    const usage = this.ownUsage();
    const completed = this.status === "completed";
    const nested = this.calls.within(this.nested);
    return {
      report: {
        hostSessionId: this.threadId,
        models: [],
        tokens: usage === null ? [] : [{ ...usage, model: null }],
        vendorReportedCost: null,
        turns: this.first === null ? null : this.turns,
        durationMs: null,
        timeToFirstTokenMs: null,
        stopReason: null,
        status: this.status,
        isError: this.status === null && this.error === null ? null : !completed,
        error: completed ? null : this.error,
        serviceTier: null,
        events: this.events.report(),
      },
      answer: this.answer,
      model: null,
      provider: null,
      usage: usage === null ? null : [this.totals(usage)],
      tools: this.first === null ? null : toolCountsOf(this.calls.all()),
      nestedTools: nested.length === 0 ? null : toolCountsOf(nested),
    };
  }

  /** What this run used of the conversation's totals; null when they are not known, or what the earlier runs used is not. */
  private ownUsage(): JsonObject | null {
    if (!this.continues || this.usage === null) return this.usage;
    const before = this.threadId === null ? null : totalBefore(rolloutOf(this.threadId), this.startedAt);
    if (before === null) return null;
    return Object.fromEntries(Object.entries(this.usage).map(([field, value]) => [field, typeof value === "number" ? Math.max(0, value - streamCount(before[field])) : value]));
  }

  /** Codex counts both the cached and the written tokens inside its input, and the reasoning inside its output. */
  private totals(usage: JsonObject) {
    const input = streamCount(usage.input_tokens);
    const cacheReadTokens = Math.min(streamCount(usage.cached_input_tokens), input);
    const cacheWriteTokens = streamCount(usage.cache_write_input_tokens);
    const tokens = { inputTokens: Math.max(0, input - cacheReadTokens - cacheWriteTokens), outputTokens: streamCount(usage.output_tokens), cacheReadTokens, cacheWriteTokens };
    return usageOfTotals({ model: null, ...tokens }, this.first!, this.last!);
  }
}
