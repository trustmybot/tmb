import { createHash } from "node:crypto";
import { version } from "../../engine/index.ts";
import { isObject, programOnAbsolutePath } from "../common/index.ts";
import { type QuotaProbe, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";
import { API_KEY, HOST_COMMAND, HOST_ID } from "./host.ts";

export { HOST_ID };

const plans = new Set(["plus", "pro", "prolite", "go", "team", "business", "self_serve_business_prolite", "enterprise", "edu"]);

export async function readServerQuota(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota | { reason: string }> {
  const overrides = [API_KEY.variable, API_KEY.vendorVariable, "CODEX_API_KEY", "OPENAI_BASE_URL",
    "OPENAI_API_BASE", "OPENAI_API_TYPE", "OPENAI_AUTH_TOKEN", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT",
    "CODEX_MODEL_PROVIDER", "CODEX_PROVIDER", "CODEX_BASE_URL", "CODEX_OSS_PROVIDER", "CODEX_ACCESS_TOKEN", "OPENAI_API_BASE_URL", "OPENAI_API_KEY_FILE", "CODEX_API_BASE_URL", "OPENAI_CUSTOM_HEADERS"];
  if (overrides.some((name) => env[name])) throw new Error("Provider override");
  const program = programOnAbsolutePath(HOST_COMMAND, env.PATH);
  if (!program) return { reason: "Codex is unavailable. Put codex in a folder listed by its absolute path in PATH. Relative entries are skipped." };

  let binding: string | undefined;
  let plan: string | undefined;
  const reply = await probe(program, ["app-server"], env, (send) => {
    let expected = 1;
    send({ id: expected, method: "initialize", params: { clientInfo: { name: "tmb", version } } });
    return (message) => {
      if (!isObject(message)) throw new Error("Account uncertain");
      if ("method" in message) {
        const { params, emittedAtMs } = message;
        const timestamped = "emittedAtMs" in message;
        if (expected === 1 || !isObject(params) || Object.keys(message).length !== (timestamped ? 3 : 2) ||
            (timestamped && (typeof emittedAtMs !== "number" || !Number.isSafeInteger(emittedAtMs) || emittedAtMs < 0))) {
          throw new Error("Account uncertain");
        }
        const fields = Object.keys(params).length;
        if (message.method === "skills/changed" && fields === 0) return;
        if (message.method === "remoteControl/status/changed" && fields === 4 &&
            typeof params.status === "string" && params.status.trim() &&
            ["serverName", "installationId", "environmentId"].every((key) =>
              params[key] === null || typeof params[key] === "string")) return;
        if (message.method !== "account/updated" || fields !== 3 || params.reason !== "workspaceRoutingReady" ||
            params.authMode !== "chatgpt" || typeof params.planType !== "string" || !plans.has(params.planType) ||
            (plan !== undefined && plan !== params.planType)) throw new Error("Account uncertain");
        // Either readiness or account/read can establish the plan first. Only account/read binds the identity.
        plan = params.planType;
        return;
      }
      const { result } = message;
      if (message.id !== expected || message.error != null || !isObject(result)) throw new Error("Invalid response");
      if (expected === 1) {
        send({ method: "initialized" });
        send({ id: ++expected, method: "account/read", params: { refreshToken: false } });
      } else if (expected === 2) {
        const account = result.account;
        if (!isObject(account) || account.type !== "chatgpt" || typeof account.email !== "string" || !account.email.trim() ||
            typeof account.planType !== "string" || !plans.has(account.planType) ||
            (plan !== undefined && plan !== account.planType)) throw new Error("Unverified subscription");
        plan = account.planType;
        const identity = [account.email, plan];
        for (const field of ["accountId", "workspaceId"]) {
          const id = account[field];
          if (id == null) continue;
          if (typeof id !== "string" || !id.trim()) throw new Error("Invalid account identifier");
          identity.push(field, id);
        }
        binding = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
        send({ id: ++expected, method: "account/rateLimits/read" });
      } else {
        return result;
      }
    };
  });
  if (!binding || !isObject(reply)) throw new Error("Missing limits");
  const limits = reply.rateLimitsByLimitId == null ? reply.rateLimits :
    isObject(reply.rateLimitsByLimitId) ? reply.rateLimitsByLimitId.codex : null;
  if (!isObject(limits) || (limits.limitId != null && limits.limitId !== HOST_ID) ||
      (limits.planType != null && limits.planType !== plan)) throw new Error("Unverified limits");
  const quota: SubscriptionQuota = { program, account: binding, source: "codex app-server", observedAt: Date.now() };
  for (const window of [limits.primary, limits.secondary]) {
    if (window == null) continue;
    if (!isObject(window)) throw new Error("Invalid window");
    const minutes = window.windowDurationMins;
    if (minutes !== 300 && minutes !== 10080) throw new Error("Unexpected duration");
    const key = minutes === 300 ? "five_hour" : "weekly";
    if (quota[key]) throw new Error("Unexpected window");
    quota[key] = quotaWindow(window.usedPercent, window.resetsAt, minutes, quota.observedAt);
  }
  if (!quota.five_hour && !quota.weekly) throw new Error("No limits");
  return quota;
}
