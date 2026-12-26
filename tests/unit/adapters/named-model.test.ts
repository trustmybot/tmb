// Whether the model a host reports is another than the one a start named, by what each host's adapter says of its names.
import "../../../src/adapters/index.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { isAnotherModel } from "../../lib/record.ts";

setDefaultTimeout(30_000);

test.each([
  ["claude-code", "claude-opus-5-5", "claude-opus-4-6", true],
  ["claude-code", "claude-opus-5", "claude-opus-5-5", true],
  ["claude-code", "claude-opus-5-5", "claude-opus-5-5", false],
  ["claude-code", "claude-haiku-4-5", "claude-haiku-4-5-20251001", false],
  ["claude-code", "claude-haiku-4-5", "claude-haiku-4-5@20251001", false],
  ["claude-code", "claude-haiku-4-5-20251001", "claude-haiku-4-5-20260101", true],
  ["claude-code", "claude-opus-5-5[1m]", "claude-opus-5-5", false],
  ["claude-code", "opus", "claude-opus-4-6", false],
  ["claude-code", "opus[1m]", "claude-opus-4-6", false],
  ["codex", "gpt-6.2-sol", "gpt-6-luna", true],
  ["codex", "gpt-6.2-sol", "gpt-6.2-sol-2026-11-02", false],
  ["antigravity", "gemini-pro-orchestrator", "gemini-4-neon-low", true],
  ["antigravity", "pro", "gemini-4-neon-low", false],
])("on %s, %s answered by %s is another model: %p", (host, named, reported, another) => {
  expect(isAnotherModel(host, named, reported)).toBe(another);
});
