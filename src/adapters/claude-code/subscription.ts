import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

  function snapshotContents(file: string): string | undefined {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return undefined;
    if (!entry.isFile()) throw new Error("Unsafe quota file");
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > 4096 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
        throw new Error("Unsafe quota file");
      }
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  }

  function storedQuota(contents: string): SubscriptionQuota {
    const saved: unknown = JSON.parse(contents);
    if (!isObject(saved) || typeof saved.account !== "string" || !/^[a-f0-9]{64}$/u.test(saved.account) ||
        saved.source !== "claude-code statusLine" || typeof saved.observedAt !== "number") {
      throw new Error("Invalid quota snapshot");
    }
    return normalize(saved, saved.account, saved.observedAt, true);
  }

  async function recordSnapshot(stdin: string, env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<void> {
    const input: unknown = JSON.parse(stdin);
    if (!isObject(input)) throw new Error("Invalid status line");
    const observedAt = Date.now();
    const account = await identity(env, probe);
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
      const quota = normalize(input.rate_limits, account, observedAt, false);
      const contents = snapshotContents(file);
      if (contents !== undefined) {
        let previous: SubscriptionQuota | undefined;
        try {
          previous = storedQuota(contents);
        } catch {
          // Only invalid cache contents are replaceable. File access errors must propagate.
        }
        if (previous && previous.observedAt > observedAt) return;
        if (previous?.observedAt === observedAt && previous.account === account) {
          // Neither report is newer. Keep each higher reading with its own reset.
          for (const key of ["five_hour", "weekly"] as const) {
            const prior = previous[key];
            const current = quota[key];
            if (prior && (!current || prior.used > current.used ||
                (prior.used === current.used && prior.resetAt > current.resetAt))) quota[key] = prior;
          }
        }
      }
      writeFileSync(temporary, JSON.stringify(quota), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      release();
      rmSync(temporary, { force: true });
    }
  }

  async function readSnapshot(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota> {
    const contents = snapshotContents(snapshotFile(env, false));
    if (contents === undefined) throw new Error("Missing quota snapshot");
    const account = await identity(env, probe);
    const quota = storedQuota(contents);
    if (quota.account !== account) throw new Error("Account mismatch");
    return quota;
  }
  return { readSnapshot, recordSnapshot };
}
