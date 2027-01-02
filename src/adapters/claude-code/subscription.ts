import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { takeLock } from "../../engine/index.ts";
import { homeFolder, isObject } from "../common/index.ts";
import { type QuotaProbe, type QuotaWindow, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";

const windows = ["five_hour", "weekly"] as const;
type Peak = QuotaWindow & { observedAt: number };
type Snapshot = Pick<SubscriptionQuota, "account" | "source" | "observedAt"> & Record<typeof windows[number], Map<number, Peak>>;

function retainPeak(peaks: Map<number, Peak>, reading: Peak) {
  const prior = peaks.get(reading.resetAt);
  if (!prior) peaks.set(reading.resetAt, reading);
  else {
    prior.used = Math.max(prior.used, reading.used);
    prior.observedAt = Math.max(prior.observedAt, reading.observedAt);
  }
}

function storedWindows(peaks: Map<number, Peak>, observedAt: number) {
  const readings = [...peaks.values()];
  // Leave room for both windows within the 4096-byte file limit.
  if (readings.length > 16) {
    return { used: 100, resetAt: Math.max(...peaks.keys()), observedAt: Math.max(...readings.map(p => p.observedAt)) };
  }
  if (readings.length > 1) return readings;
  const only = readings[0];
  return only?.observedAt === observedAt ? { used: only.used, resetAt: only.resetAt } : only;
}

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
  function normalize(input: unknown, account: string, observedAt: number, stored: boolean, repair = false): Snapshot {
    const now = Date.now();
    if (!isObject(input) || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now) throw new Error("Invalid observation");
    const quota: Snapshot = { account, source: "claude-code statusLine", observedAt, five_hour: new Map(), weekly: new Map() };
    for (const key of windows) {
      const value = input[!stored && key === "weekly" ? "seven_day" : key];
      if (value == null) continue;
      const readings = stored && Array.isArray(value) ? value : [value];
      for (const window of readings) {
        try {
          if (!isObject(window)) throw new Error("Invalid window");
          if (stored && typeof window.resetAt !== "number") throw new Error("Missing reset time");
          const seconds = stored ? Number(window.resetAt) / 1000 : window.resets_at;
          const at = stored && window.observedAt !== undefined ? window.observedAt : observedAt;
          if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0 || at > observedAt) throw new Error("Invalid window time");
          // Validate against receipt time so a subsequent reset retires only this window.
          const checked = quotaWindow(stored ? window.used : window.used_percentage, seconds, key === "weekly" ? 10080 : 300, at);
          if (checked.resetAt > now) retainPeak(quota[key], { ...checked, observedAt: at });
        } catch (error) {
          if (!repair) throw error;
          // A corrupt sibling must neither erase a valid peak nor block a replacement.
        }
      }
    }
    if (!quota.five_hour.size && !quota.weekly.size) throw new Error("Missing quota");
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

  function storedQuota(contents: string, repair = false): Snapshot {
    const saved: unknown = JSON.parse(contents);
    if (!isObject(saved) || typeof saved.account !== "string" || !/^[a-f0-9]{64}$/u.test(saved.account) ||
        saved.source !== "claude-code statusLine" || typeof saved.observedAt !== "number") {
      throw new Error("Invalid quota snapshot");
    }
    return normalize(saved, saved.account, saved.observedAt, true, repair);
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
        let previous: Snapshot | undefined;
        try {
          previous = storedQuota(contents, true);
        } catch {
          // Only invalid cache contents are replaceable. File access errors must propagate.
        }
        if (previous && previous.account !== account && previous.observedAt > observedAt) return;
        if (previous?.account === account) {
          // A newer file can carry an older observation of either window.
          quota.observedAt = Math.max(previous.observedAt, observedAt);
          for (const key of windows) {
            for (const peak of previous[key].values()) retainPeak(quota[key], peak);
          }
        }
      }
      const saved = {
        ...quota,
        five_hour: storedWindows(quota.five_hour, quota.observedAt),
        weekly: storedWindows(quota.weekly, quota.observedAt),
      };
      writeFileSync(temporary, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      release();
      rmSync(temporary, { force: true });
    }
  }

  async function readSnapshot(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota> {
    return recheckSnapshot(env, await identity(env, probe));
  }

  function recheckSnapshot(env: NodeJS.ProcessEnv, account: string): SubscriptionQuota {
    const contents = snapshotContents(snapshotFile(env, false));
    if (contents === undefined) throw new Error("Missing quota snapshot");
    const saved = storedQuota(contents);
    if (saved.account !== account) throw new Error("Account mismatch");
    const quota: SubscriptionQuota = { account, source: saved.source, observedAt: saved.observedAt };
    for (const key of windows) {
      const readings = [...saved[key].values()];
      if (!readings.length) continue;
      const peak = readings.reduce((a, b) => b.used > a.used || (b.used === a.used && b.resetAt > a.resetAt) ? b : a);
      // Simultaneous observations use the longer horizon to avoid overstating the rate.
      const latest = readings.reduce((a, b) => b.observedAt > a.observedAt || (b.observedAt === a.observedAt && b.resetAt > a.resetAt) ? b : a);
      quota[key] = { used: peak.used, resetAt: peak.resetAt };
      if (latest.resetAt !== peak.resetAt) quota[key].scoringResetAt = latest.resetAt;
      // The freshest reading can expire before the peak. Recompute after any overlapping reset.
      if (readings.length > 1) quota.validUntil = Math.min(quota.validUntil ?? Infinity, ...saved[key].keys());
      // Routing checks one timestamp. Each window needs a fresh live observation.
      quota.observedAt = Math.min(quota.observedAt, latest.observedAt);
    }
    return quota;
  }
  return { readSnapshot, recordSnapshot, recheckSnapshot };
}
