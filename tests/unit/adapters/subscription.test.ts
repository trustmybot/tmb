import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readSubscriptionQuota, recordClaudeQuota } from "../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

let home: string;
let env: NodeJS.ProcessEnv;
const resets = Math.floor(Date.now() / 1000) + 600;
const auth = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "private@example.org", orgId: "private-org" };
const status = JSON.stringify({ token: "private-token", rate_limits: {
  five_hour: { used_percentage: 0, resets_at: resets },
  seven_day: { used_percentage: 42.5, resets_at: resets + 7200 },
} });
const account = { type: "chatgpt", email: auth.email, planType: "plus" };
const limits = {
  primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: resets },
  secondary: { usedPercent: 15, windowDurationMins: 300, resetsAt: resets },
};

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "quota-"));
  env = { PATH: home, HOME: home, AUTH: JSON.stringify(auth), ACCOUNT: JSON.stringify(account), LIMITS: JSON.stringify(limits) };
  for (const command of ["claude", "codex"]) {
    writeFileSync(path.join(home, command), `#!${process.execPath}
      import { createInterface } from "node:readline";
      if (process.env.HANG) await Bun.sleep(60000);
      const args = process.argv.slice(2).join(" ");
      if (args === "auth status --json") {
        console.log(process.env.AUTH);
        process.exit(0);
      }
      if (args !== "app-server") process.exit(2);
      const methods = ["initialize", "initialized", "account/read", "account/rateLimits/read"];
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (method !== methods.shift()) process.exit(3);
        if (method === "initialized") continue;
        if (method === "account/read" && JSON.stringify(params) !== '{"refreshToken":false}') process.exit(4);
        const result = method === "initialize" ? {userAgent:"fixture"} :
          method === "account/read" ? {account:JSON.parse(process.env.ACCOUNT)} :
          {rateLimits:JSON.parse(process.env.LIMITS)};
        console.log(JSON.stringify({id,result}));
      }
    `, { mode: 0o700 });
  }
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("app-server verifies subscription and maps windows by duration", async () => {
  const start = Date.now();
  const result = await readSubscriptionQuota("codex", env);
  expect(result).toEqual({ account: expect.stringMatching(/^[a-f0-9]{64}$/u), source: "codex app-server", observedAt: expect.any(Number),
    five_hour: { used: 15, resetAt: resets * 1000 }, weekly: { used: 100, resetAt: resets * 1000 } });
  if ("observedAt" in result) expect(result.observedAt).toBeGreaterThanOrEqual(start);
});

test("unknown accounts, invalid limits and unsupported hosts yield only safe reasons", async () => {
  for (const override of [
    ...[{ type: "apiKey" }, { planType: "unknown" }, { email: "" }].map((change) => ({ ACCOUNT: JSON.stringify({ ...account, ...change }) })),
    ...[{ usedPercent: -1 }, { usedPercent: 101 }, { usedPercent: "0" }, { resetsAt: 1 }, { resetsAt: resets * 1000 },
      { windowDurationMins: 60 }].map((change) => ({ LIMITS: JSON.stringify({ primary: { ...limits.primary, ...change } }) })),
    { LIMITS: "{}" }, { LIMITS: "private-invalid" },
  ]) {
    const result = await readSubscriptionQuota("codex", { ...env, ...override });
    expect(result).toEqual({ reason: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain("private");
  }
  expect(await readSubscriptionQuota("antigravity", env)).toHaveProperty("reason");
  expect(await readSubscriptionQuota("other", env)).toHaveProperty("reason");
});

test("Claude Team and Ultra logins can record and read usage", async () => {
  for (const subscriptionType of ["team", "ultra"]) {
    const login = { ...env, AUTH: JSON.stringify({ ...auth, subscriptionType }) };
    await recordClaudeQuota(status, login);
    expect(await readSubscriptionQuota("claude-code", login)).toHaveProperty("weekly.used", 42.5);
  }
});

test("statusLine stores only normalized private usage and matches the current login", async () => {
  await recordClaudeQuota(status, env);
  await recordClaudeQuota(status, env);
  const folder = path.join(home, ".tmb-quota");
  expect(readdirSync(folder)).toEqual(["claude-code.json"]);
  const file = path.join(folder, "claude-code.json");
  const text = readFileSync(file, "utf8");
  expect(text).not.toContain("private");
  expect(text).not.toContain("rate_limits");
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  const result = await readSubscriptionQuota("claude-code", env);
  expect(result).toEqual({ account: JSON.parse(text).account, source: "claude-code statusLine", observedAt: JSON.parse(text).observedAt,
    five_hour: { used: 0, resetAt: resets * 1000 }, weekly: { used: 42.5, resetAt: (resets + 7200) * 1000 } });
  for (const change of [{ orgId: "other" }, { email: "other" }, { subscriptionType: null }, { loggedIn: false },
    { authMethod: "api_key" }, { apiProvider: "bedrock" }, { apiKeySource: "ANTHROPIC_API_KEY" }, { email: "" }]) {
    expect(await readSubscriptionQuota("claude-code", { ...env, AUTH: JSON.stringify({ ...auth, ...change }) })).toHaveProperty("reason");
  }
  const saved = JSON.parse(text);
  saved.five_hour.resetAt = 1000;
  writeFileSync(file, JSON.stringify(saved));
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("reason");
});

test("malformed status and uncertain sign-in cannot write a snapshot or leak input", async () => {
  for (const input of ["private-invalid", "{}", status.replace("42.5", "101"), status.replace(String(resets), "1")]) {
    await expect(recordClaudeQuota(input, env)).rejects.toThrow(/^Cannot record subscription quota\.[^]*permissions\.$/);
  }
  await expect(recordClaudeQuota(status, { ...env, AUTH: "private-invalid" })).rejects.toThrow("Cannot record");
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("reason");
});

test("ambient keys and alternate providers invalidate even an existing snapshot", async () => {
  await recordClaudeQuota(status, env);
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_BASE_URL", "TMB_ANTHROPIC_API_KEY"]) {
    const overridden = { ...env, [name]: "private" };
    await expect(recordClaudeQuota(status, overridden)).rejects.toThrow("Cannot record");
    expect(await readSubscriptionQuota("claude-code", overridden)).toHaveProperty("reason");
  }
  for (const name of ["OPENAI_API_KEY", "TMB_OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_MODEL_PROVIDER"]) {
    expect(await readSubscriptionQuota("codex", { ...env, [name]: "private" })).toHaveProperty("reason");
  }
});

test("both host probes stop on timeout", async () => {
  const hung = { ...env, HANG: "1" };
  await Promise.all([
    expect(recordClaudeQuota(status, hung)).rejects.toThrow("Cannot record"),
    readSubscriptionQuota("codex", hung).then((result) => expect(result).toHaveProperty("reason")),
  ]);
});

test("a delayed identity check cannot roll back a newer capped snapshot", async () => {
  const { statusLineSource } = await import("../../../src/adapters/claude-code/subscription.ts");
  const source = statusLineSource("claude", []);
  const gate = Promise.withResolvers<typeof auth>();
  const earlier = source.recordSnapshot(status.replace("42.5", "89"), env, () => gate.promise);
  await Bun.sleep(5);
  await source.recordSnapshot(status.replace("42.5", "90"), env, async () => auth);
  gate.resolve(auth);
  await earlier;
  expect(await readSubscriptionQuota("claude-code", env)).toHaveProperty("weekly.used", 90);
});
