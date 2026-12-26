// The user's API keys leave tmb's environment as it starts, so nothing tmb starts inherits one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { HOST_ADAPTERS, takeApiKeys } from "../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

const MADE_UP = "made-up-value-for-this-test-only";

test("a key is taken out of the environment under its host's id, and the user's own variable of the host stays", () => {
  const env = { TMB_ANTHROPIC_API_KEY: ` ${MADE_UP}\n`, ANTHROPIC_API_KEY: "the-users-other-value", PATH: "/bin" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([["claude-code", MADE_UP]]);
  expect(env as Record<string, string>).toEqual({ ANTHROPIC_API_KEY: "the-users-other-value", PATH: "/bin" });
});

test("a blank key is none, and inside a start a key pays for, the host's variable holds that key and goes too", () => {
  const env = { TMB_ANTHROPIC_API_KEY: " ", ANTHROPIC_API_KEY: MADE_UP, TMB_START_LINE: "agent=designer", TMB_START_ID: "one", TMB_START_BILLING: "api" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([]);
  expect(JSON.stringify(env)).not.toContain(MADE_UP);
});
