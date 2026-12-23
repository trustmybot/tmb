// A model's vendor and family, read from how its name begins.
import { expect, setDefaultTimeout, test } from "bun:test";
import { vendorAndFamilyOf } from "../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
