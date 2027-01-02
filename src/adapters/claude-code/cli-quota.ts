import { randomUUID } from "node:crypto";
import { isObject, parseUtcReset } from "../common/index.ts";
import { type QuotaProbe, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";

const accountMismatch = {};
const cliWindows = [
  { field: "five_hour", key: "five_hour", minutes: 300 },
  { field: "seven_day", key: "weekly", minutes: 10080 },
] as const;

export async function readCliQuota(
  identity: { program: string; account: string; email: string; plan: string },
  env: NodeJS.ProcessEnv,
  probe: QuotaProbe,
): Promise<SubscriptionQuota | undefined> {
  const result = await probe(identity.program, [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence",
  ], env, (send) => {
    const initialize = randomUUID();
    let expected = initialize;
    send({ type: "control_request", request_id: expected, request: { subtype: "initialize" } });
    return (message) => {
      if (!isObject(message) || message.type === "control_request") throw new Error("Unexpected Claude message");
      if (message.type !== "control_response") return;
      const reply = message.response;
      if (!isObject(reply) || reply.request_id !== expected || reply.subtype !== "success" || !isObject(reply.response)) {
        throw new Error("Invalid Claude response");
      }
      const answer = reply.response;
      if (expected === initialize) {
        const account = answer.account;
        if (!isObject(account)) throw new Error("Missing Claude account");
        if (account.tokenSource != null || account.apiKeySource != null ||
            (typeof account.email === "string" && account.email !== identity.email) ||
            (typeof account.apiProvider === "string" && account.apiProvider !== "firstParty")) return accountMismatch;
        if (account.email !== identity.email || account.apiProvider !== "firstParty") throw new Error("Invalid Claude account");
        expected = randomUUID();
        send({ type: "control_request", request_id: expected, request: { subtype: "get_usage", skip_behaviors: true } });
        return;
      }

      const observedAt = Date.now();
      const { subscription_type, rate_limits_available, rate_limits } = answer;
      if (typeof subscription_type === "string" && subscription_type !== identity.plan) return accountMismatch;
      if (subscription_type !== identity.plan || rate_limits_available !== true || !isObject(rate_limits)) {
        throw new Error("Missing Claude rate limits");
      }
      const quota: SubscriptionQuota = { program: identity.program, account: identity.account, source: "claude-code get_usage", observedAt };
      for (const { field, key, minutes } of cliWindows) {
        const window = rate_limits[field];
        if (window == null) continue;
        if (!isObject(window)) throw new Error("Invalid Claude rate limit");
        const { utilization, resets_at } = window;
        // An unused window will start at the next use. Give it its full duration for scoring.
        const reset = resets_at === null && utilization === 0 ? observedAt + minutes * 60_000
          : parseUtcReset(typeof resets_at === "string" ? resets_at.replace(/\+00:00$/, "Z") : resets_at);
        quota[key] = quotaWindow(utilization, Math.floor(reset / 1000), minutes, observedAt);
      }
      if (!quota.five_hour && !quota.weekly) throw new Error("Missing Claude rate limits");
      return quota;
    };
  }).catch(() => undefined);
  // The probe treats thrown errors as transport failures, so report mismatches through its result.
  if (result === accountMismatch) throw new Error("Account mismatch");
  return result as SubscriptionQuota | undefined;
}
