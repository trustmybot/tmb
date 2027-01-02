import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { takeLock } from "../../engine/index.ts";
import { homeFolder, isObject } from "../common/index.ts";
import { type QuotaProbe, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";

export function statusLineSource(command: string, overrides: readonly string[]) {
  async function identity(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<string> {
    if (overrides.some((name) => env[name]) || Object.keys(env).some((name) => env[name] && (name.startsWith("CLAUDE_CODE_USE_") || name.startsWith("ANTHROPIC_")))) {
      throw new Error("Provider override");
    }
    const program = Bun.which(command, { PATH: env.PATH ?? "" });
    if (!program) throw new Error("Host unavailable");
    const auth = await probe(program, ["auth", "status", "--json"], env);
    if (!isObject(auth) || auth.loggedIn !== true || auth.authMethod !== "claude.ai" || auth.apiProvider !== "firstParty" ||
        (auth.apiKeySource != null && auth.apiKeySource !== "none") ||
        typeof auth.subscriptionType !== "string" || !["pro", "max", "team", "ultra", "enterprise"].includes(auth.subscriptionType) ||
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
  function normalize(input: unknown, account: string, observedAt: number, stored: boolean): SubscriptionQuota {
    const now = Date.now();
    if (!isObject(input) || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now) throw new Error("Invalid observation");
    const quota: SubscriptionQuota = { account, source: "claude-code statusLine", observedAt };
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

  async function recordSnapshot(stdin: string, env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<void> {
    const input: unknown = JSON.parse(stdin);
    if (!isObject(input)) throw new Error("Invalid status line");
    const observedAt = Date.now();
    const account = await identity(env, probe);
    const quota = normalize(input.rate_limits, account, observedAt, false);
    const file = snapshotFile(env, true);
    const temporary = file + "." + randomUUID();
    // All recorders share this directory. Keep host I/O outside the publication lock.
    const lock = file + ".lock";
    let release = takeLock(lock);
    for (let attempt = 0; !release && attempt < 100; attempt++) {
      await Bun.sleep(10);
      release = takeLock(lock);
    }
    if (!release) throw new Error("Quota file busy");
    try {
      if (existsSync(file)) {
        const info = lstatSync(file);
        if (!info.isFile() || info.size > 4096) throw new Error("Unsafe quota file");
        const previous: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (isObject(previous) && typeof previous.observedAt === "number" && previous.observedAt >= observedAt) return;
      }
      writeFileSync(temporary, JSON.stringify(quota), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      release();
      rmSync(temporary, { force: true });
    }
  }

  async function readSnapshot(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota> {
    const file = snapshotFile(env, false);
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 4096 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
      throw new Error("Unsafe quota file");
    }
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    const account = await identity(env, probe);
    if (!isObject(saved) || typeof saved.observedAt !== "number" || saved.account !== account) {
      throw new Error("Account mismatch");
    }
    return normalize(saved, account, saved.observedAt, true);
  }
  return { readSnapshot, recordSnapshot };
}
