// The Codex command of a role the user's own OpenAI key pays for: everything goes as a `-c` override, and the key in none.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const ROLE = { name: "reviewer", model: "gpt-6-luna", effort: "low", billing: "api", maxUsd: 2 } as const;
const PROVIDER = /^tmb_openai_[0-9a-f]{16}$/u;
const folder = () => realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-paid-")));

test("names a provider of its own for each start, which the session must then name", () => {
  const dir = folder();
  const { argv, stdin, paidProvider } = adapter.roleCommand(ROLE, "feature=feat/goal", dir, dir);
  expect(paidProvider).toMatch(PROVIDER);
  expect(stdin).toBe("feature=feat/goal");
  expect(argv).toEqual([
    "codex", "exec", "--no-subagents", "--json", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=low",
    "-c", `model_provider="${paidProvider}"`,
    "-c", `model_providers.${paidProvider}={name="tmb openai",base_url="https://api.openai.com/v1",wire_api="responses",env_key="TMB_OPENAI_API_KEY"}`,
    "-c", 'shell_environment_policy.exclude=["TMB_OPENAI_API_KEY"]',
    "-c", 'service_tier="default"',
    "-c", 'web_search="disabled"',
    "-c", "features.multi_agent_v2=false",
    "-c", 'approval_policy="never"', "-s", "read-only", "-",
  ]);
  expect(adapter.roleCommand(ROLE, "feature=feat/goal", dir, dir).paidProvider).not.toBe(paidProvider);
  expect(adapter.roleCommand({ name: "reviewer", model: "gpt-6-luna" }, "feature=feat/goal", dir, dir)).not.toHaveProperty("paidProvider");
});

test("keeps from commands what the user's and the project's config keep from them", () => {
  const dir = folder();
  mkdirSync(path.join(dir, ".codex"));
  writeFileSync(path.join(dir, ".codex", "config.toml"), '[shell_environment_policy]\nexclude = ["THEIRS_*", "MINE"]\n');
  writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), '[shell_environment_policy]\nexclude = ["MINE"]\n');
  expect(adapter.roleCommand(ROLE, "feature=feat/goal", dir, dir).argv).toContain('shell_environment_policy.exclude=["MINE","THEIRS_*","TMB_OPENAI_API_KEY"]');
});

test("goes on under the provider the thread names", () => {
  const dir = folder();
  const thread = "0198c0de-0000-7000-8000-000000000003";
  const day = path.join(process.env.CODEX_HOME!, "sessions", "2026", "12", "26");
  mkdirSync(day, { recursive: true });
  const held = "tmb_openai_0123456789abcdef";
  writeFileSync(path.join(day, `rollout-2026-12-26T10-00-00-${thread}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: thread, model_provider: held } })}\n`);
  const next = adapter.resume.command(ROLE, thread, "The answer", dir, dir);
  expect(next.paidProvider).toBe(held);
  expect(next.argv.slice(-3)).toEqual(["resume", thread, "-"]);
  expect(next.argv).toContain("features.multi_agent_v2=false");
  expect(next.argv).not.toContain("--no-subagents");
  expect(next.argv).not.toContain("agents.enabled=false");
  expect(adapter.readSession(thread).provider).toBe("openai");
});

test("on OpenRouter names an inline provider for it, whose key no command sees, and goes on under it", () => {
  const dir = folder();
  const role = { ...ROLE, model: "z-ai/glm-5", resolvedModel: true, provider: "openrouter" } as const;
  const { argv, paidProvider } = adapter.roleCommand(role, "feature=feat/goal", dir, dir);
  expect(paidProvider).toMatch(/^tmb_openrouter_[0-9a-f]{16}$/u);
  expect(argv).toEqual([
    "codex", "exec", "--no-subagents", "--json", "-m", "z-ai/glm-5", "-c", "model_reasoning_effort=low",
    "-c", `model_provider="${paidProvider}"`,
    "-c", `model_providers.${paidProvider}={name="tmb openrouter",base_url="https://openrouter.ai/api/v1",wire_api="responses",env_key="TMB_OPENROUTER_API_KEY"}`,
    "-c", 'shell_environment_policy.exclude=["TMB_OPENROUTER_API_KEY"]',
    "-c", 'service_tier="default"',
    "-c", 'web_search="disabled"',
    "-c", "features.multi_agent_v2=false",
    "-c", 'approval_policy="never"', "-s", "read-only", "-",
  ]);
  const thread = "0198c0de-0000-7000-8000-000000000004";
  const day = path.join(process.env.CODEX_HOME!, "sessions", "2027", "01", "01");
  mkdirSync(day, { recursive: true });
  writeFileSync(path.join(day, `rollout-2027-01-01T10-00-00-${thread}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { id: thread, model_provider: paidProvider } })}\n`);
  expect(adapter.resume.command(role, thread, "The answer", dir, dir).paidProvider).toBe(paidProvider);
  expect(adapter.readSession(thread).provider).toBe("openrouter");
});
