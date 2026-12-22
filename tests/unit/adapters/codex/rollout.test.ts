// The reader of a Codex rollout: model, effort and token total, from fixture files in a temp folder.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readRollout } from "../../../../src/adapters/codex/rollout.ts";

setDefaultTimeout(30_000);

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-codex-rollout-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const turn = (payload: Record<string, unknown>) => JSON.stringify({ timestamp: "2026-12-01T00:00:00Z", type: "turn_context", payload: { turn_id: "t", cwd: "/p", ...payload } });
const tokens = (info: unknown) => JSON.stringify({ timestamp: "2026-12-01T00:00:01Z", type: "event_msg", payload: { type: "token_count", info, rate_limits: {} } });
const total = { input_tokens: 1200, cached_input_tokens: 800, output_tokens: 90, reasoning_output_tokens: 40, total_tokens: 1290 };

function rollout(...lines: string[]): string {
  const file = path.join(folder, "rollout.jsonl");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

describe("readRollout", () => {
  test("a full rollout gives the last turn's model and effort and the last total, cached input as cache read", () => {
    const file = rollout(
      turn({ model: "gpt-5-codex", effort: "low" }),
      tokens({ total_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 }, last_token_usage: {}, model_context_window: 272000 }),
      turn({ model: "gpt-5-codex", effort: "high" }),
      tokens({ total_token_usage: total, last_token_usage: {}, model_context_window: 272000 }),
    );
    expect(readRollout(file)).toEqual({ model: "gpt-5-codex", effort: "high", usage: [{ model: "gpt-5-codex", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z" }] });
  });

  test("a token_count with a null info is skipped, and the earlier total stays", () => {
    const file = rollout(turn({ model: "m", effort: "medium" }), tokens({ total_token_usage: total }), tokens(null));
    expect(readRollout(file).usage).toEqual([{ model: "m", inputTokens: 400, outputTokens: 90, cacheReadTokens: 800, cacheWriteTokens: 0, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z" }]);
  });

  test("cache_write_input_tokens is read when present", () => {
    const file = rollout(turn({ model: "m" }), tokens({ total_token_usage: { ...total, cache_write_input_tokens: 7 } }));
    expect(readRollout(file).usage?.[0]?.cacheWriteTokens).toBe(7);
  });

  test("a turn_context with no effort gives a null effort", () => {
    expect(readRollout(rollout(turn({ model: "m" }), tokens({ total_token_usage: total })))).toMatchObject({ model: "m", effort: null });
  });

  test("a rollout with no turn_context gives no usage, as there is no model to put it under", () => {
    expect(readRollout(rollout(tokens({ total_token_usage: total })))).toEqual({ model: null, effort: null, usage: null });
  });

  test("a rollout with a model and no token_count gives the model with no usage", () => {
    expect(readRollout(rollout(turn({ model: "m", effort: "low" })))).toEqual({ model: "m", effort: "low", usage: null });
  });

  test("a bad line and unknown fields are skipped without an error", () => {
    const file = rollout("not json", "[1]", JSON.stringify({ type: "turn_context" }), turn({ model: "m", extra: { a: 1 } }), tokens({ total_token_usage: { input_tokens: "x" } }));
    expect(readRollout(file)).toEqual({ model: "m", effort: null, usage: null });
  });

  test("a missing file, a null path and an undefined path give nothing", () => {
    const nothing = { model: null, effort: null, usage: null };
    expect(readRollout(path.join(folder, "absent.jsonl"))).toEqual(nothing);
    expect(readRollout(null)).toEqual(nothing);
    expect(readRollout(undefined)).toEqual(nothing);
  });
});

test("cumulative advances belong to the active model across switches and repeats", () => {
  const file = rollout(
    turn({ model: "A" }),
    tokens({ total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, cache_write_input_tokens: 2 } }),
    turn({ model: "B" }),
    tokens({ total_token_usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 15, cache_write_input_tokens: 3 } }),
    turn({ model: "A" }),
    tokens({ total_token_usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 15, cache_write_input_tokens: 3 } }),
    "broken",
    tokens({ total_token_usage: { input_tokens: 180, cached_input_tokens: 70, output_tokens: 20, cache_write_input_tokens: 4 } }),
    '{"partial"',
  );
  const usage = readRollout(file).usage;
  expect(usage).toEqual([
    { model: "A", inputTokens: 80, outputTokens: 15, cacheReadTokens: 50, cacheWriteTokens: 3, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z" },
    { model: "B", inputTokens: 30, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 1, firstUsedAt: "2026-12-01T00:00:01.000Z", lastUsedAt: "2026-12-01T00:00:01.000Z" },
  ]);
});
