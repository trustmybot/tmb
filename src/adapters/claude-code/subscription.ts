import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homeFolder, isObject } from "../common/index.ts";
import { type QuotaProbe, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";
import { API_KEY, API_RUN, HOST_COMMAND, HOST_ID, LOCAL_RUN } from "./host.ts";

export { HOST_ID };

async function identity(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<string> {
  const overrides = [API_KEY.variable, API_KEY.hostVariable, ...API_RUN.blankedEnv,
    ...LOCAL_RUN.unsetEnv.filter((name) => name !== "CLAUDE_CODE_ENTRYPOINT")];
  if (overrides.some((name) => env[name]) || Object.keys(env).some((name) => env[name] && (name.startsWith("CLAUDE_CODE_USE_") || name.startsWith("ANTHROPIC_")))) {
    throw new Error("Provider override");
  }
  const program = Bun.which(HOST_COMMAND, { PATH: env.PATH ?? "" });
  if (!program) throw new Error("Host unavailable");
  const auth = await probe(program, ["auth", "status", "--json"], env);
  if (!isObject(auth) || auth.loggedIn !== true || auth.authMethod !== "claude.ai" || auth.apiProvider !== "firstParty" ||
      (auth.apiKeySource != null && auth.apiKeySource !== "none") ||
      typeof auth.subscriptionType !== "string" || !["pro", "max", "team", "enterprise"].includes(auth.subscriptionType) ||
      typeof auth.email !== "string" || !auth.email.trim() || typeof auth.orgId !== "string" || !auth.orgId.trim()) {
    throw new Error("Unverified subscription");
  }
  return createHash("sha256").update(JSON.stringify([auth.email, auth.orgId, auth.subscriptionType])).digest("hex");
}

function snapshotFile(env: NodeJS.ProcessEnv, create: boolean): string {
  const home = homeFolder(env);
  if (!path.isAbsolute(home)) throw new Error("Missing home");
  const folder = path.join(home, ".tmb-quota");
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const info = lstatSync(folder);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    throw new Error("Unsafe quota directory");
  }
  return path.join(folder, "claude-code.json");
}

// Rebuild the public result on both paths. Neither the status line nor the file is trusted.
function normalize(input: unknown, observedAt: number, stored: boolean): SubscriptionQuota {
  const now = Date.now();
  if (!isObject(input) || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now) throw new Error("Invalid observation");
  const quota: SubscriptionQuota = { source: "claude-code statusLine", observedAt };
  for (const key of ["five_hour", "weekly"] as const) {
    const window = input[!stored && key === "weekly" ? "seven_day" : key];
    if (window == null) continue;
    if (!isObject(window)) throw new Error("Invalid window");
    if (stored && typeof window.resetAt !== "number") throw new Error("Missing reset time");
    const seconds = stored ? Number(window.resetAt) / 1000 : window.resets_at;
    quota[key] = quotaWindow(stored ? window.used : window.used_percentage, seconds, key === "weekly" ? 10080 : 300, now);
  }
  if (!quota.five_hour && !quota.weekly) throw new Error("Missing quota");
  return quota;
}

export async function recordSnapshot(stdin: string, env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<void> {
  const input: unknown = JSON.parse(stdin);
  if (!isObject(input)) throw new Error("Invalid status line");
  const observedAt = Date.now();
  const account = await identity(env, probe);
  const quota = normalize(input.rate_limits, observedAt, false);
  const file = snapshotFile(env, true);
  const temporary = file + "." + randomUUID();
  try {
    writeFileSync(temporary, JSON.stringify({ account, ...quota }), { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export async function readSnapshot(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota> {
  const file = snapshotFile(env, false);
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 4096 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    throw new Error("Unsafe quota file");
  }
  const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isObject(saved) || typeof saved.observedAt !== "number" || saved.account !== await identity(env, probe)) {
    throw new Error("Account mismatch");
  }
  return normalize(saved, saved.observedAt, true);
}
