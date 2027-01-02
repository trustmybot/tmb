import type { RoleModel, SettingValues } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";

type Window = { used: number; resetAt: number; scoringResetAt?: number };
type Observation = { source: string; observedAt: number; validUntil?: number; five_hour?: Window; weekly?: Window };
type Limits = NonNullable<SettingValues["quota_balancer"]["limits"]>;
export type SubscriptionCandidate = {
  host: string;
  lastStart: string;
  /** `isBilling` marks a host the policy can never take as its pair is set, whatever its quota or sign-in. */
  quota: Observation | { reason: string; isBilling?: true };
};

export const MAX_SUBSCRIPTION_QUOTA_AGE_MS = 5 * 60_000;
const SIGN_IN_ADVICE = "Check host setup and subscription sign-in, then refresh usage or wait for reset and retry.";
/** What settles a billing refusal. The config is the user's, so an agent asks before it changes either setting. */
export const BILLING_ADVICE =
  "quota_balancer is set, so this role starts only on a subscription. Ask the user before changing either setting: give the role a subscription pair for that host in role_models, a hosted model without API billing or a local server, or remove quota_balancer from the config, which also ends the enforcement of its limits.";

/**
 * Why Quota Balancer never takes a role on `pair`, as the rest of a sentence about it; null when a subscription may run it.
 * Judged from the pair alone, so a brief can say it before a start. No pair, or one with a range, is left to the start to judge.
 */
export function subscriptionRefusal(pair: Pick<RoleModel, "server" | "billing" | "provider" | "range"> | undefined): string | null {
  if (pair === undefined || pair.range !== undefined) return null;
  if (pair.server !== undefined) return "runs on a local server, not a subscription";
  if (pair.provider !== undefined) return `runs on the paid provider ${pair.provider}, not a subscription`;
  return pair.billing === undefined ? null : `is billed by ${pair.billing.toUpperCase()}, not a subscription`;
}

/** What a brief says in place of a start when subscriptionRefusal rules out `role` on every one of `hosts`; null when one of them may take it. */
export function startRefusedOn(role: string, hosts: readonly string[], models: SettingValues["role_models"] | null): string | null {
  const reasons = hosts.map((host) => ({ host, reason: subscriptionRefusal(models?.[host]?.[role]) }));
  if (reasons.length === 0 || reasons.some(({ reason }) => reason === null)) return null;
  return `No start, and no subagent in its place: ${reasons.map(({ host, reason }) => `${host}: the ${role}'s pair ${reason}`).join("; ")}. ${BILLING_ADVICE}`;
}

const time = (ms: number) => new Date(ms).toISOString();

type Rate = { numerator: bigint; denominator: bigint; hourly: number };

// Subtract the decimal readings before any floating-point arithmetic can break a tie.
function decimal(value: number) {
  const [mantissa = "", exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { coefficient: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
}

function quotaRate(cap: number, used: number, milliseconds: number): Rate {
  const limit = decimal(cap);
  const usage = decimal(used);
  const places = Math.max(0, limit.places, usage.places);
  const numerator = limit.coefficient * 10n ** BigInt(places - limit.places)
    - usage.coefficient * 10n ** BigInt(places - usage.places);
  return {
    numerator,
    denominator: BigInt(milliseconds) * 10n ** BigInt(places),
    // Only the evidence needs a floating-point hourly rate.
    hourly: (cap - used) * 3_600_000 / milliseconds,
  };
}

function compareRates(a: Rate, b: Rate) {
  const difference = a.numerator * b.denominator - b.numerator * a.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

/** A window can constrain a launch only until its reset. Never project its next reading. */
export function subscriptionRoute(candidates: SubscriptionCandidate[], limits: Limits, now: number) {
  const evidence = [`Decision at ${time(now)}`];
  const eligible: { host: string; lastStart: string; rate: Rate }[] = [];
  let next = Infinity;
  for (const { host, quota, lastStart } of candidates) {
    if ("reason" in quota) {
      evidence.push(`${host}: ${quota.reason}`);
      continue;
    }
    const age = now - quota.observedAt;
    const { validUntil } = quota;
    if ((validUntil !== undefined && (!Number.isSafeInteger(validUntil) || validUntil <= now || validUntil > 8.64e15)) ||
        !Number.isSafeInteger(quota.observedAt) || quota.observedAt <= 0 || age < 0 || age > MAX_SUBSCRIPTION_QUOTA_AGE_MS || !quota.source.trim()) {
      evidence.push(`${host}: stale or invalid observation (${quota.observedAt}), refresh usage`);
      continue;
    }
    const details: string[] = [];
    let rate: Rate | undefined;
    let invalid = false;
    let limiting = "";
    for (const key of ["five_hour", "weekly"] as const) {
      const window = quota[key];
      const cap = limits[host]?.[key];
      if (!window && cap === undefined) continue;
      const reset = window?.scoringResetAt ?? window?.resetAt;
      if (!window || !Number.isFinite(cap ?? 100) || reset === undefined || !Number.isSafeInteger(reset) || reset <= now || reset > 8.64e15 ||
          !Number.isFinite(window.used) || window.used < 0 || window.used > 100 ||
          !Number.isSafeInteger(window.resetAt) || window.resetAt <= now || window.resetAt > 8.64e15) {
        details.push(`${key} missing, invalid or expired`);
        invalid = true;
        continue;
      }
      const candidate = quotaRate(cap ?? 100, window.used, reset - now);
      if (!rate || compareRates(candidate, rate) < 0) {
        rate = candidate;
        limiting = key;
      }
      if (candidate.numerator <= 0n) next = Math.min(next, window.resetAt);
      const correction = reset === window.resetAt ? "" : `, scoring reset ${time(reset)}`;
      details.push(`${key} ${window.used}% used of ${cap ?? 100}%, resets ${time(window.resetAt)}${correction}`);
    }
    if (!invalid && rate && rate.numerator > 0n) {
      eligible.push({ host, lastStart, rate });
      details.push(`limited by ${limiting} at ${Number(rate.hourly.toPrecision(6))} percentage points/hour`);
    }
    evidence.push(`${host} (${quota.source} at ${time(quota.observedAt)}): ${details.join(", ") || "no usage windows"}`);
  }
  eligible.sort((a, b) => compareRates(b.rate, a.rate) || a.lastStart.localeCompare(b.lastStart) || a.host.localeCompare(b.host));
  const chosen = eligible[0];
  if (!chosen) {
    const reset = Number.isFinite(next) ? ` Next blocked window resets ${time(next)}.` : "";
    const isBilling = ({ quota }: SubscriptionCandidate) => "reason" in quota && quota.isBilling === true;
    const advice = [
      ...(candidates.some(isBilling) ? [BILLING_ADVICE] : []),
      ...(candidates.length > 0 && candidates.every(isBilling) ? [] : [SIGN_IN_ADVICE]),
    ].join(" ");
    throw new HandlerError("refused", `No eligible subscription. ${evidence.join("; ")}.${reset} ${advice}`);
  }
  return { host: chosen.host, evidence: evidence.join("; ") };
}
