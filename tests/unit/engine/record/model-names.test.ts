// A model's vendor and family, read from how its name begins.
import { expect, setDefaultTimeout, test } from "bun:test";
import { isClearlyAnotherModel, makerOf, vendorAndFamilyOf } from "../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

test.each([
  ["claude-opus-5-5", "Anthropic", "Claude Opus"],
  ["sonnet", "Anthropic", "Claude Sonnet"],
  ["claude-next-1", "Anthropic", "unknown"],
  ["gpt-6.2-sol", "OpenAI", "GPT"],
  ["gemini-3-pro", "Google", "Gemini"],
  ["flash", "Google", "Gemini"],
  ["o3", "OpenAI", "OpenAI o-series"],
  ["prototype-1", "unknown", "unknown"],
  ["mystery-1", "unknown", "unknown"],
  [null, "unknown", "unknown"],
])("%s is of vendor %s and family %s", (model, vendor, family) => {
  expect(vendorAndFamilyOf(model)).toEqual({ vendor, family });
});

test.each([
  ["anthropic/claude-opus-5-6", "Anthropic"],
  ["us.anthropic.claude-sonnet-5", "Anthropic"],
  ["gpt-oss:20b", "OpenAI"],
  ["openai/gpt-oss-120b", "OpenAI"],
  ["google/gemini-3-pro", "Google"],
  ["opus", "Anthropic"],
  ["opus[1m]", "Anthropic"],
  ["claude-opus-5-6[1m]", "Anthropic"],
  ["deepseek/deepseek-v4", "unknown"],
  [null, "unknown"],
])("%s is made by %s, whoever serves it", (model, maker) => {
  expect(makerOf(model)).toBe(maker);
});

test.each([
  ["anthropic/claude-opus-5.6", "claude-opus-5-6", false],
  ["claude-opus-5-6", "claude-opus-5.6[1m]", false],
  ["us.anthropic.claude-opus-5-6-20261101-v1:0", "claude-opus-5.6", false],
  ["gpt-6.2-sol", "gpt-6-2", false],
  ["Claude-Opus-5-6", "opus", false],
  ["claude-opus-5-6", "best", false],
  ["mystery", "opus", false],
  ["claude-opus-5.5", "claude-opus-5-6", true],
  ["claude-sonnet-5-6", "opus", true],
  ["openai/gpt-oss-120b", "sonnet", true],
  ["mystery.2", "mystery.1", true],
])("%s for the requested %s is another model: %s", (ran, requested, isAnother) => {
  expect(isClearlyAnotherModel(ran, requested)).toBe(isAnother);
});
