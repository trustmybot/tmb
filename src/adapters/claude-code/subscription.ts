import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_SUBSCRIPTION_QUOTA_AGE_MS, takeLock } from "../../engine/index.ts";
import { homeFolder, isObject, programOnAbsolutePath } from "../common/index.ts";
import { type QuotaProbe, type QuotaWindow, quotaWindow, type SubscriptionQuota } from "../host-adapter.ts";
import { readCliQuota } from "./cli-quota.ts";

export const OAUTH_TOKEN_VARIABLE = "CLAUDE_CODE_OAUTH_TOKEN";

class UnverifiedSubscription extends Error {}
class ProgramUnavailable extends Error {}

const windows = ["five_hour", "weekly"] as const;
const RESET_TOLERANCE_MS = 5 * 60 * 1000;
// Leave room for both windows within the 4096-byte file limit.
const MAX_WINDOW_PEAKS = 16;
const MAX_SESSION_STATES = 128;
const MAX_STATE_AGE_MS = 8 * 24 * 60 * 60 * 1000;
const MAX_STATE_FILE_BYTES = MAX_SESSION_STATES * 256 + 2;
// Store the earliest and latest resets in seconds to keep the snapshot small.
type ResetSpan = [first: number, last: number];
type Peak = QuotaWindow & { observedAt: number; span?: ResetSpan };
type Snapshot = Pick<SubscriptionQuota, "account" | "source" | "observedAt"> &
  { receivedAt: number } & Record<typeof windows[number], Peak[]>;
type ReportState = { total: number | null; observedAt: number };

function isApiDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function mergePeaks(readings: Peak[]): Peak[] {
  readings.sort((a, b) => a.resetAt - b.resetAt);
  while (readings.length > 1) {
    let pair: { first: number; second: number; gap: number; span: ResetSpan; sameWindow: boolean } | undefined;
    for (let first = 0; first < readings.length; first++) {
      const a = readings[first]!;
      const [aFirst, aLast] = a.span ?? [a.resetAt / 1000, a.resetAt / 1000];
      // Overlapping spans can put an incompatible peak between two compatible ones.
      for (let second = first + 1; second < readings.length; second++) {
        const b = readings[second]!;
        const gap = b.resetAt - a.resetAt;
        if (gap > RESET_TOLERANCE_MS && second > first + 1) break;
        const [bFirst, bLast] = b.span ?? [b.resetAt / 1000, b.resetAt / 1000];
        const span: ResetSpan = [Math.min(aFirst, bFirst), Math.max(aLast, bLast)];
        const sameWindow = (span[1] - span[0]) * 1000 <= RESET_TOLERANCE_MS;
        if (!sameWindow && (second !== first + 1 || readings.length <= MAX_WINDOW_PEAKS)) continue;
        if (!pair || (sameWindow && !pair.sameWindow) || (sameWindow === pair.sameWindow && gap < pair.gap)) {
          pair = { first, second, gap, span, sameWindow };
        }
      }
    }
    if (!pair) break;
    const { first, second, span, sameWindow } = pair;
    const earlier = readings[first]!;
    const later = readings[second]!;
    // For distinct windows, keep both caps live through the later reset.
    const keepEarlier = sameWindow && earlier.used > later.used;
    readings[keepEarlier ? first : second] = {
      used: Math.max(earlier.used, later.used),
      resetAt: keepEarlier ? earlier.resetAt : later.resetAt,
      observedAt: Math.max(earlier.observedAt, later.observedAt),
      ...(span[0] !== span[1] && { span }),
    };
    readings.splice(keepEarlier ? second : first, 1);
  }
  return readings;
}

function storedWindows(readings: Peak[], observedAt: number) {
  if (readings.length > 1) return readings;
  const only = readings[0];
  if (only?.observedAt !== observedAt) return only;
  const { used, resetAt, span } = only;
  return { used, resetAt, span };
}

export function statusLineSource(command: string, overrides: readonly string[], isGateway: (address: string) => boolean) {
  const overrideNames = new Set(overrides);

  async function identity(env: NodeJS.ProcessEnv, probe: QuotaProbe, explainIgnoredToken = false) {
    const hasOverride = [...overrideNames, ...Object.keys(env)].some((name) => {
      const value = env[name];
      if (!value) return false;
      if (name === "ANTHROPIC_BASE_URL" || name === "CLAUDE_CODE_API_BASE_URL") {
        return !value.trim() || isGateway(value);
      }
      return overrideNames.has(name) || name.startsWith("CLAUDE_CODE_USE_") || name.startsWith("ANTHROPIC_");
    });
    if (hasOverride) throw new Error("Provider override");
    const program = programOnAbsolutePath(command, env.PATH);
    if (!program) throw new ProgramUnavailable("Claude Code is unavailable. Put claude in a folder listed by its absolute path in PATH. Relative entries are skipped.");
    // Claude Code reports a signed-out account as JSON with exit status 1.
    const auth = await probe(program, ["auth", "status", "--json"], env, undefined, explainIgnoredToken
      ? (code, result) => code === 1 && isObject(result) && result.loggedIn === false
      : undefined);
    if (!isObject(auth) || typeof auth.loggedIn !== "boolean" ||
        (auth.loggedIn && typeof auth.authMethod !== "string")) throw new Error("Invalid sign-in status");
    if (!auth.loggedIn || auth.authMethod !== "claude.ai" || auth.apiProvider !== "firstParty" ||
        (auth.apiKeySource != null && auth.apiKeySource !== "none") ||
        typeof auth.subscriptionType !== "string" || !["pro", "max", "team", "ultra", "enterprise"].includes(auth.subscriptionType)) {
      throw new UnverifiedSubscription("Unverified subscription");
    }
    if (typeof auth.email !== "string" || !auth.email.trim() || typeof auth.orgId !== "string" || !auth.orgId.trim()) {
      throw new Error("Missing subscription account identity");
    }
    const account = createHash("sha256").update(JSON.stringify([auth.email, auth.orgId, auth.subscriptionType])).digest("hex");
    return { program, account, email: auth.email, plan: auth.subscriptionType };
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
  function normalize(input: unknown, account: string, observedAt: number, stored: boolean, repair = false, receivedAt = observedAt): Snapshot {
    const now = Date.now();
    if (!isObject(input) || !Number.isSafeInteger(observedAt) || observedAt <= 0 ||
        !Number.isSafeInteger(receivedAt) || receivedAt < observedAt || receivedAt > now) throw new Error("Invalid observation");
    const quota: Snapshot = { account, source: "claude-code statusLine", observedAt, receivedAt, five_hour: [], weekly: [] };
    for (const key of windows) {
      const value = input[!stored && key === "weekly" ? "seven_day" : key];
      if (value == null) continue;
      const readings = stored && Array.isArray(value) ? value : [value];
      const peaks: Peak[] = [];
      for (const window of readings) {
        try {
          if (!isObject(window)) throw new Error("Invalid window");
          if (stored && typeof window.resetAt !== "number") throw new Error("Missing reset time");
          const seconds = stored ? Number(window.resetAt) / 1000 : window.resets_at;
          const at = stored && window.observedAt !== undefined ? window.observedAt : observedAt;
          if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0 || at > observedAt) throw new Error("Invalid window time");
          // An answer can predate the status line report by longer than the window's horizon.
          if (stored && Number(window.resetAt) <= at) throw new Error("Invalid reset time");
          const receipt = stored ? Math.min(receivedAt, Number(window.resetAt) - 1) : receivedAt;
          const checked = quotaWindow(stored ? window.used : window.used_percentage, seconds, key === "weekly" ? 10080 : 300, receipt);
          const span = stored ? window.span : undefined;
          if (span !== undefined && (!Array.isArray(span) || span.length !== 2 ||
              !span.every(value => Number.isSafeInteger(value) && value > 0) ||
              span[0] > checked.resetAt / 1000 || span[1] < checked.resetAt / 1000 || span[0] === span[1])) {
            throw new Error("Invalid reset span");
          }
          if (!stored || checked.resetAt > now) peaks.push({ ...checked, observedAt: at, span: span as ResetSpan | undefined });
        } catch (error) {
          if (!repair) throw error;
          // A corrupt sibling must neither erase a valid peak nor block a replacement.
        }
      }
      quota[key] = mergePeaks(peaks);
    }
    if (!quota.five_hour.length && !quota.weekly.length) throw new Error("Missing quota");
    return quota;
  }

  function quotaContents(file: string, maxBytes = 4096): string | undefined {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return undefined;
    if (!entry.isFile()) throw new Error("Unsafe quota file");
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > maxBytes || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
        throw new Error("Unsafe quota file");
      }
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  }

  function replaceQuotaFile(file: string, data: object): void {
    const temporary = file + "." + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  function readReportStates(file: string, now: number): Map<string, ReportState> | undefined {
    try {
      const contents = quotaContents(file, MAX_STATE_FILE_BYTES);
      if (contents === undefined) return undefined;
      const input: unknown = JSON.parse(contents);
      if (!isObject(input)) return undefined;
      const states = new Map<string, ReportState>();
      for (const [key, value] of Object.entries(input)) {
        if (!/^[a-f0-9]{64}$/u.test(key) || !isObject(value)) return undefined;
        const { total, observedAt } = value;
        if ((total !== null && !isApiDuration(total)) || typeof observedAt !== "number" ||
            !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now) return undefined;
        if (now - observedAt <= MAX_STATE_AGE_MS) states.set(key, { total, observedAt });
      }
      return states;
    } catch {
      return undefined;
    }
  }

  function dateReport(file: string, key: string, total: number | null, receivedAt: number): number {
    const states = readReportStates(file, Date.now()) ?? new Map<string, ReportState>();
    const prior = states.get(key);
    const observedAt = prior?.total === total ? Math.min(prior.observedAt, receivedAt) : receivedAt;
    if (!prior || (prior.total === total ? observedAt < prior.observedAt : receivedAt > prior.observedAt ||
        (receivedAt === prior.observedAt && total !== null && prior.total !== null && total > prior.total))) {
      states.set(key, { total, observedAt });
    }
    const newest = [...states].sort(([, a], [, b]) => a.observedAt - b.observedAt).slice(-MAX_SESSION_STATES);
    try {
      replaceQuotaFile(file, Object.fromEntries(newest));
    } catch {
      // A sidecar that cannot be replaced must not block publication of the usage peaks.
    }
    return observedAt;
  }

  function storedQuota(contents: string, repair = false): Snapshot {
    const saved: unknown = JSON.parse(contents);
    if (!isObject(saved) || typeof saved.account !== "string" || !/^[a-f0-9]{64}$/u.test(saved.account) ||
        saved.source !== "claude-code statusLine" || typeof saved.observedAt !== "number" ||
        (saved.receivedAt !== undefined && typeof saved.receivedAt !== "number")) {
      throw new Error("Invalid quota snapshot");
    }
    return normalize(saved, saved.account, saved.observedAt, true, repair, saved.receivedAt);
  }

  async function withQuotaLock<T>(file: string, action: () => T): Promise<T> {
    const lock = file + ".lock";
    let release = takeLock(lock);
    for (let attempt = 0; !release && attempt < 100; attempt++) {
      await Bun.sleep(10);
      release = takeLock(lock);
    }
    if (!release) throw new Error("Quota file busy");
    try {
      return action();
    } finally {
      release();
    }
  }

  async function recordSnapshot(stdin: string, env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<void> {
    const receivedAt = Date.now();
    const input: unknown = JSON.parse(stdin);
    if (!isObject(input)) throw new Error("Invalid status line");
    const quota = normalize(input.rate_limits, "", receivedAt, false);
    const apiDuration = isObject(input.cost) ? input.cost.total_api_duration_ms : undefined;
    const total = typeof input.session_id === "string" && input.session_id.trim() && isApiDuration(apiDuration) ? apiDuration : null;
    const reportIdentity = total === null
      ? ["readings", windows.map(key => quota[key].map(({ used, resetAt }) => [used, resetAt]))]
      : ["session", input.session_id];
    const key = createHash("sha256").update(JSON.stringify(reportIdentity)).digest("hex");
    const file = snapshotFile(env, true);
    const statesFile = path.join(path.dirname(file), "claude-code-states.json");
    // Reserve the answer's time before checking sign-in, with host I/O outside the lock.
    const observedAt = await withQuotaLock(file, () => dateReport(statesFile, key, total, receivedAt));
    const { account } = await identity(env, probe);
    await withQuotaLock(file, () => {
      const contents = quotaContents(file);
      let previous: Snapshot | undefined;
      if (contents !== undefined) {
        try {
          previous = storedQuota(contents, true);
        } catch {
          // Only invalid cache contents are replaceable. File access errors must propagate.
        }
      }
      // Guard account switches with receipt order even when an idle answer stays old.
      if (previous && previous.account !== account && previous.receivedAt > receivedAt) return;
      const now = Date.now();
      const state = readReportStates(statesFile, now)?.get(key);
      quota.account = account;
      quota.observedAt = state?.total === total ? Math.min(observedAt, state.observedAt) : observedAt;
      for (const window of windows) {
        quota[window] = quota[window].filter(peak => peak.resetAt > now);
        for (const peak of quota[window]) peak.observedAt = quota.observedAt;
      }
      if (!quota.five_hour.length && !quota.weekly.length) throw new Error("Missing quota");
      if (previous?.account === account) {
        // A newer file can carry an older observation of either window.
        quota.observedAt = Math.max(previous.observedAt, quota.observedAt);
        quota.receivedAt = Math.max(previous.receivedAt, quota.receivedAt);
        for (const key of windows) {
          quota[key] = mergePeaks([...previous[key], ...quota[key]]);
        }
      }
      const saved = {
        ...quota,
        receivedAt: quota.receivedAt === quota.observedAt ? undefined : quota.receivedAt,
        five_hour: storedWindows(quota.five_hour, quota.observedAt),
        weekly: storedWindows(quota.weekly, quota.observedAt),
      };
      replaceQuotaFile(file, saved);
    });
  }

  async function readSnapshot(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<SubscriptionQuota> {
    const { account, program } = await identity(env, probe);
    return { ...recheckSnapshot(env, account), program };
  }

  async function readQuota(env: NodeJS.ProcessEnv, probe: QuotaProbe) {
    const { [OAUTH_TOKEN_VARIABLE]: token, CLAUDECODE: _parentSession, ...subscriptionEnv } = env;
    let signedIn: Awaited<ReturnType<typeof identity>>;
    try {
      signedIn = await identity(subscriptionEnv, probe, Boolean(token));
    } catch (error) {
      if (error instanceof ProgramUnavailable) return { reason: error.message };
      if (token && error instanceof UnverifiedSubscription) {
        return { reason: `Quota Balancer does not use ${OAUTH_TOKEN_VARIABLE}. Sign in with claude auth login.` };
      }
      throw error;
    }
    const quota = await readCliQuota(signedIn, subscriptionEnv, probe);
    const readCurrentSnapshot = () => ({ ...recheckSnapshot(env, signedIn.account), program: signedIn.program });
    if (!quota) return { quota: readCurrentSnapshot(), recheck: readCurrentSnapshot };
    if (quota.five_hour && quota.weekly) return { quota };
    const recheck = () => {
      try {
        const snapshot = readCurrentSnapshot();
        const age = Date.now() - snapshot.observedAt;
        if (age >= 0 && age <= MAX_SUBSCRIPTION_QUOTA_AGE_MS &&
            windows.some(key => !quota[key] && snapshot[key])) return snapshot;
      } catch {
        // A snapshot that cannot be read for this account leaves the CLI reading usable.
      }
      return quota;
    };
    const reading = recheck();
    return reading === quota ? { quota } : { quota: reading, recheck };
  }

  function recheckSnapshot(env: NodeJS.ProcessEnv, account: string): Omit<SubscriptionQuota, "program"> {
    const contents = quotaContents(snapshotFile(env, false));
    if (contents === undefined) throw new Error("Missing quota snapshot");
    const saved = storedQuota(contents);
    if (saved.account !== account) throw new Error("Account mismatch");
    const quota: Omit<SubscriptionQuota, "program"> = { account, source: saved.source, observedAt: saved.observedAt };
    for (const key of windows) {
      const readings = saved[key];
      if (!readings.length) continue;
      const peak = readings.reduce((a, b) => b.used > a.used || (b.used === a.used && b.resetAt > a.resetAt) ? b : a);
      // Simultaneous observations use the longer horizon to avoid overstating the rate.
      const latest = readings.reduce((a, b) => b.observedAt > a.observedAt || (b.observedAt === a.observedAt && b.resetAt > a.resetAt) ? b : a);
      quota[key] = { used: peak.used, resetAt: peak.resetAt };
      if (latest.resetAt !== peak.resetAt) quota[key].scoringResetAt = latest.resetAt;
      // The freshest reading can expire before the peak. Recompute after any overlapping reset.
      if (readings.length > 1) quota.validUntil = Math.min(quota.validUntil ?? Infinity, ...readings.map(peak => peak.resetAt));
      // Routing checks one timestamp. Each window needs a fresh live observation.
      quota.observedAt = Math.min(quota.observedAt, latest.observedAt);
    }
    return quota;
  }
  return { readQuota, readSnapshot, recordSnapshot, recheckSnapshot };
}
