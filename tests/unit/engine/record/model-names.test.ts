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
  ["qwen3-coder:30b", "Alibaba", "Qwen"],
  ["Qwen/Qwen3-Coder-30B", "Alibaba", "Qwen"],
  ["qwq:32b", "Alibaba", "Qwen"],
  ["deepseek-r1:8b", "DeepSeek", "DeepSeek"],
  ["deepseek-r1-distill-qwen-7b", "DeepSeek", "DeepSeek"],
  ["llama3.2:3b", "Meta", "Llama"],
  ["hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M", "Meta", "Llama"],
  ["meta-llama-3.1-8b", "Meta", "Llama"],
  ["codellama:7b", "Meta", "Llama"],
  ["z-ai/glm-5.2", "Z.ai", "GLM"],
  ["chatglm3", "Z.ai", "GLM"],
  ["kimi-k2", "Moonshot AI", "Kimi"],
  ["moonshot-v1-8k", "Moonshot AI", "Kimi"],
  ["mistral", "Mistral AI", "Mistral"],
  ["mixtral:8x7b", "Mistral AI", "Mistral"],
  ["ministral-3", "Mistral AI", "Mistral"],
  ["magistral:24b", "Mistral AI", "Mistral"],
  ["codestral:22b", "Mistral AI", "Mistral"],
  ["devstral-small", "Mistral AI", "Mistral"],
  ["pixtral-12b", "Mistral AI", "Mistral"],
  ["gemma3", "Google", "Gemma"],
  ["minimax-m2", "MiniMax", "MiniMax"],
  ["nemotron-3-nano", "NVIDIA", "Nemotron"],
  ["mimo-v2", "Xiaomi", "MiMo"],
  ["phi4:14b", "Microsoft", "Phi"],
  ["granite4:3b", "IBM", "Granite"],
  ["grok-4", "xAI", "Grok"],
  ["command-r:35b", "Cohere", "Command"],
  ["c4ai-command-r-v01", "Cohere", "Command"],
  ["aya:8b", "Cohere", "Command"],
  ["olmo2:13b", "Ai2", "OLMo"],
  ["hunyuan-a13b", "Tencent", "Hunyuan"],
  ["step-3", "StepFun", "Step"],
  ["bytedance/seed-oss-36b", "ByteDance", "Seed"],
  ["doubao-seed-1.6", "ByteDance", "Seed"],
  ["gpt-oss:20b", "OpenAI", "GPT"],
  ["anthropic/claude-opus-5-6[1m]", "Anthropic", "Claude Opus"],
  ["philosopher", "unknown", "unknown"],
  ["stepwise-1", "unknown", "unknown"],
  ["gpt5", "unknown", "unknown"],
  ["flash:1", "unknown", "unknown"],
  ["my-qwen3", "unknown", "unknown"],
  ["", "unknown", "unknown"],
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
  ["deepseek/deepseek-v4", "DeepSeek"],
  ["acme/mystery-1", "unknown"],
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
