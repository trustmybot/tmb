// The reader of an agy transcript: the tokens per model of its model responses, from invented lines with the
// shape of real agy 1.6.1 transcripts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { effortOfUsage, readTranscriptUsage, usageOfTranscript } from "../../../../src/adapters/antigravity/transcript.ts";

setDefaultTimeout(30_000);

const response = (step: number | undefined, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ step_index: step, model: "m", input_tokens: 10, cache_read_tokens: 4, output_tokens: 2, ...fields });
const usage = (model: string, inputTokens: number, cacheReadTokens: number, outputTokens: number) => ({ model, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 });

describe("effortOfUsage", () => {
  test("is the level that ends the name of the model with the most output tokens", () => {
    expect(effortOfUsage([usage("gemini-4-neon-high", 900, 0, 1), usage("gemini-4-neon-low", 1, 0, 2)])).toBe("low");
  });

  test("is each level agy lists, xhigh apart from high", () => {
    for (const level of ["low", "medium", "high", "xhigh"]) expect(effortOfUsage([usage(`gemini-4-neon-${level}`, 1, 0, 1)])).toBe(level);
  });

  test("is none when that name ends in no known level", () => {
    for (const model of ["gemini-4-neon", "gemini-4-high-neon", "gemini-4-neon-turbo", "gemini-4-neon-minimal", "gemini-pro-orchestrator", "low"]) expect(effortOfUsage([usage(model, 1, 0, 9), usage("x-high", 1, 0, 1)])).toBeNull();
    expect(effortOfUsage([])).toBeNull();
  });
});

describe("usageOfTranscript", () => {
  test("sums each model's responses with nothing taken off the input, sorted by name, with first and last times", () => {
    const text = [
      response(1, { model: "z", created_at: "2026-12-01T00:00:09Z" }),
      response(2, { model: "a", input_tokens: 3, cache_read_tokens: 900, created_at: "2026-12-01T00:00:05Z" }),
      response(3, { model: "z", created_at: "2026-12-01T00:00:02Z" }),
    ].join("\n");
    expect(usageOfTranscript(text)).toEqual([
      { ...usage("a", 3, 900, 2), firstUsedAt: "2026-12-01T00:00:05.000Z", lastUsedAt: "2026-12-01T00:00:05.000Z" },
      { ...usage("z", 20, 8, 4), firstUsedAt: "2026-12-01T00:00:02.000Z", lastUsedAt: "2026-12-01T00:00:09.000Z" },
    ]);
  });

  test("a step written again replaces the earlier line, and lines with no step each count", () => {
    expect(usageOfTranscript([response(1), response(1, { output_tokens: 7 })].join("\n"))).toEqual([usage("m", 10, 4, 7)]);
    expect(usageOfTranscript([response(undefined), response(undefined)].join("\n"))).toEqual([usage("m", 20, 8, 4)]);
  });

  test("a repeated step that is no model response does not remove the counted one", () => {
    expect(usageOfTranscript([response(1), JSON.stringify({ step_index: 1, content: "x" })].join("\n"))).toEqual([usage("m", 10, 4, 2)]);
  });

  test("a line counts on one good number, and a bad one beside it counts as 0", () => {
    expect(usageOfTranscript(response(1, { input_tokens: -1, cache_read_tokens: "4", output_tokens: 0 }))).toEqual([usage("m", 0, 0, 0)]);
  });

  test("an invalid created_at gives no times", () => {
    expect(usageOfTranscript(response(1, { created_at: "soon" }))).toEqual([usage("m", 10, 4, 2)]);
  });

  test("lines that are no JSON object, name no model or hold no valid count are skipped, and none counted gives null", () => {
    const skipped = ["", "not json", "[1]", "null", '{"partial"', response(1, { model: " " }), response(2, { model: 5 }), JSON.stringify({ step_index: 3, model: "m" }), response(4, { input_tokens: -1, cache_read_tokens: null, output_tokens: "2" })];
    expect(usageOfTranscript(skipped.join("\n"))).toBeNull();
    expect(usageOfTranscript([...skipped, response(5)].join("\r\n"))).toEqual([usage("m", 10, 4, 2)]);
  });
});

describe("readTranscriptUsage", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "tmb-agy-transcript-"));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  test("reads the file at the path", () => {
    const file = path.join(folder, "transcript.jsonl");
    writeFileSync(file, `${response(1)}\n`);
    expect(readTranscriptUsage(file)).toEqual([usage("m", 10, 4, 2)]);
  });

  test("a missing path, a missing or empty file and a folder give null", () => {
    const empty = path.join(folder, "empty.jsonl");
    writeFileSync(empty, "");
    for (const file of [undefined, path.join(folder, "absent.jsonl"), empty, folder]) expect(readTranscriptUsage(file)).toBeNull();
  });
});
