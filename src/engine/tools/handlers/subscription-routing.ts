import type { SettingValues } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";

type Window = { used: number; resetAt: number; scoringResetAt?: number };
type Observation = { source: string; observedAt: number; validUntil?: number; five_hour?: Window; weekly?: Window };
type Limits = NonNullable<SettingValues["quota_balancer"]["limits"]>;
export type SubscriptionCandidate = {
  host: string;
  lastStart: string;
  quota: Observation | { reason: string };
};

const MAX_AGE_MS = 5 * 60_000;
const time = (ms: number) => new Date(ms).toISOString();

/** A window can constrain a launch only until its reset. Never project its next reading. */
export function subscriptionRoute(candidates: SubscriptionCandidate[], limits: Limits, now: number) {
  const evidence = [`Decision at ${time(now)}`];
  const eligible: { host: string; lastStart: string; rate: number }[] = [];
  let next = Infinity;
  for (const { host, quota, lastStart } of candidates) {
    if ("reason" in quota) {
      evidence.push(`${host}: ${quota.reason}`);
      continue;
    }
    const age = now - quota.observedAt;
    const { validUntil } = quota;
    if ((validUntil !== undefined && (!Number.isSafeInteger(validUntil) || validUntil <= now || validUntil > 8.64e15)) ||
        !Number.isSafeInteger(quota.observedAt) || quota.observedAt <= 0 || age < 0 || age > MAX_AGE_MS || !quota.source.trim()) {
      evidence.push(`${host}: stale or invalid observation (${quota.observedAt}), refresh usage`);
      continue;
    }
    const details: string[] = [];
    let rate = Infinity;
    let limiting = "";
    for (const key of ["five_hour", "weekly"] as const) {
      const window = quota[key];
      const cap = limits[host]?.[key];
      if (!window && cap === undefined) continue;
      const reset = window?.scoringResetAt ?? window?.resetAt;
      if (!window || reset === undefined || !Number.isSafeInteger(reset) || reset <= now || reset > 8.64e15 ||
          !Number.isFinite(window.used) || window.used < 0 || window.used > 100 ||
          !Number.isSafeInteger(window.resetAt) || window.resetAt <= now || window.resetAt > 8.64e15) {
        details.push(`${key} missing, invalid or expired`);
        rate = -Infinity;
        continue;
      }
      const available = (cap ?? 100) - window.used;
      const hourly = available * 3_600_000 / (reset - now);
      if (hourly < rate) {
        rate = hourly;
        limiting = key;
      }
      if (available <= 0) next = Math.min(next, window.resetAt);
      const correction = reset === window.resetAt ? "" : `, scoring reset ${time(reset)}`;
      details.push(`${key} ${window.used}% used of ${cap ?? 100}%, resets ${time(window.resetAt)}${correction}`);
    }
    if (rate > 0 && Number.isFinite(rate)) {
      eligible.push({ host, lastStart, rate });
      details.push(`limited by ${limiting} at ${Number(rate.toPrecision(6))} percentage points/hour`);
    }
    evidence.push(`${host} (${quota.source} at ${time(quota.observedAt)}): ${details.join(", ") || "no usage windows"}`);
  }
  eligible.sort((a, b) => b.rate - a.rate || a.lastStart.localeCompare(b.lastStart) || a.host.localeCompare(b.host));
  const chosen = eligible[0];
  if (!chosen) {
    const reset = Number.isFinite(next) ? ` Next blocked window resets ${time(next)}.` : "";
    throw new HandlerError("refused", `No eligible subscription. ${evidence.join("; ")}.${reset} Check host setup and subscription sign-in, then refresh usage or wait for reset and retry.`);
  }
  return { host: chosen.host, evidence: evidence.join("; ") };
}
