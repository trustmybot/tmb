import { expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isGateway } from "../../../src/adapters/claude-code/host.ts";
import { statusLineSource } from "../../../src/adapters/claude-code/subscription.ts";
import { subscriptionRoute } from "../../../src/engine/index.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

test.skipIf(process.platform === "win32")("quota records only normalized status line data and rejects provider overrides", () => {
  const home = mkdtempSync(path.join(tmpdir(), "tmb-quota-"));
  try {
    const auth = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "test@example.invalid", orgId: "sample" };
    writeFileSync(path.join(home, "claude"), `#!/bin/sh\necho '${JSON.stringify(auth)}'\n`, { mode: 0o755 });
    const resets_at = Math.floor(Date.now() / 1000) + 1000;
    const input = JSON.stringify({ private: "not-for-storage", rate_limits: { seven_day: { used_percentage: 12, resets_at } } });
    const run = (extra = {}) => spawnSync(process.execPath, [CLI_ENTRY, "role", "quota", "claude-code"], {
      cwd: home, encoding: "utf8", env: { HOME: home, PATH: home, ...extra }, input,
    });
    const result = run({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    const saved = readFileSync(path.join(home, ".tmb-quota", "claude-code.json"), "utf8");
    expect(JSON.parse(saved).weekly).toEqual({ used: 12, resetAt: resets_at * 1000 });
    expect(saved).not.toContain(auth.email);
    expect(saved).not.toContain("not-for-storage");
    const refused = run({ ANTHROPIC_API_KEY: "fake-override" });
    expect(refused.status).toBe(1);
    expect(refused.stderr).not.toContain("fake-override");
    expect(refused.stderr).toContain("Cannot record subscription quota");
    const gateway = "https://gateway.example.invalid";
    const refusedGateway = run({ ANTHROPIC_BASE_URL: gateway });
    expect(refusedGateway.status).toBe(1);
    expect(refusedGateway.stderr).not.toContain(gateway);
    expect(refusedGateway.stderr).toContain("Cannot record subscription quota");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

for (const delayed of [false, true]) {
  test(`dispatch rejects a 99% weekly peak at a 95% cap (delayed=${delayed})`, async () => {
    const home = mkdtempSync(path.join(tmpdir(), "tmb-quota-"));
    try {
      const env = { HOME: home, PATH: home };
      const source = statusLineSource(process.execPath, [], isGateway);
      const auth = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "test@example.invalid", orgId: "sample" };
      const now = Date.now();
      setSystemTime(new Date(now));
      const resets_at = Math.floor(now / 1000) + 1000;
      const report = (used_percentage: number) => JSON.stringify({ rate_limits: { seven_day: { used_percentage, resets_at } } });
      const gate = Promise.withResolvers<typeof auth>();
      const peak = source.recordSnapshot(report(99), env, () => gate.promise);
      if (!delayed) {
        gate.resolve(auth);
        await peak;
      }
      setSystemTime(new Date(now + 10));
      await source.recordSnapshot(report(90), env, async () => auth);
      gate.resolve(auth);
      await peak;
      const quota = await source.readSnapshot(env, async () => auth);
      expect(() => subscriptionRoute([{ host: "claude-code", lastStart: "", quota }],
        { "claude-code": { weekly: 95 } }, Date.now())).toThrow("weekly 99% used of 95%");
    } finally {
      setSystemTime();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
