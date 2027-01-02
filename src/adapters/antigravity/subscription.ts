import { isObject, parseUtcReset, programOnAbsolutePath } from "../common/index.ts";
import type { QuotaProbe, QuotaWindow } from "../host-adapter.ts";
import { HOST_COMMAND, HOST_ID, ROLE_RUN } from "./host.ts";

export { HOST_ID };

const RESET_SKEW_MS = 60_000;
const ACCOUNT_NOT_REPORTED = "antigravity-account-not-reported";
const windows = [["5h", 300], ["weekly", 10080]] as const;

function usedPercent(remaining: number): number {
  // Subtract in decimal so values such as 0.93 become exactly 7 percent used.
  const [mantissa, exponent = "0"] = String(remaining).split("e");
  const [whole, fraction = ""] = mantissa!.split(".");
  const places = fraction.length - Number(exponent);
  const used = 10n ** BigInt(places) - BigInt(whole + fraction);
  return Number(`${used}e${2 - places}`);
}

function usageWindow(bucket: Record<string, unknown>, id: string, window: string, minutes: number, now: number): QuotaWindow {
  const remaining = bucket.remaining_fraction;
  if (bucket.window !== window || typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) {
    throw new Error(`Invalid Antigravity quota for ${id}`);
  }
  const end = now + minutes * 60_000;
  if (remaining === 1 && !Object.hasOwn(bucket, "reset_time")) {
    return { used: 0, resetAt: end };
  }
  const reset = parseUtcReset(bucket.reset_time);
  const skew = window === "5h" && remaining === 1 ? RESET_SKEW_MS : 0;
  if (!Number.isFinite(reset) || reset <= now || reset > end + skew) {
    throw new Error(`Invalid or expired Antigravity reset for ${id}`);
  }
  return { used: usedPercent(remaining), resetAt: Math.min(reset, end) };
}

export async function readUsageQuota(env: NodeJS.ProcessEnv, probe: QuotaProbe) {
  const program = programOnAbsolutePath(HOST_COMMAND, env.PATH);
  if (!program) return { reason: "Antigravity CLI is unavailable. Put agy in a folder listed by its absolute path in PATH. Relative entries are skipped." };

  const reply = await probe(program, ["usage", "--json"], env);
  const observedAt = Date.now();
  if (!isObject(reply) || reply.status !== "SUCCESS" || !isObject(reply.command) ||
      reply.command.name !== "usage" || !isObject(reply.command.data) || !Array.isArray(reply.command.data.groups)) {
    return { reason: "Invalid Antigravity usage response. Check subscription sign-in and agy version." };
  }
  const seen = new Set<string>();
  const groups: Map<string, Record<string, unknown>>[] = [];
  for (const group of reply.command.data.groups) {
    if (!isObject(group) || typeof group.name !== "string" || !Array.isArray(group.buckets)) {
      return { reason: "Invalid Antigravity quota group" };
    }
    const buckets = new Map<string, Record<string, unknown>>();
    for (const bucket of group.buckets) {
      if (!isObject(bucket) || typeof bucket.id !== "string" || !bucket.id) {
        return { reason: "Invalid Antigravity quota bucket" };
      }
      if (seen.has(bucket.id)) return { reason: "Duplicate Antigravity quota bucket" };
      seen.add(bucket.id);
      buckets.set(bucket.id, bucket);
    }
    groups.push(buckets);
  }

  // Until dispatch supplies the planned model, neither group's windows are eligible.
  const quota = { program, account: ACCOUNT_NOT_REPORTED, source: "agy usage --json", observedAt };
  return { ...quota, recheck: (argv: readonly string[]) => {
    const flag = argv.indexOf(ROLE_RUN.model, 3);
    const model = flag < 0 ? undefined : argv[flag + 1];
    if (!model?.trim() || model.startsWith("-")) {
      return { reason: "Set the role's model for Antigravity before starting on a subscription." };
    }
    const prefix = model.startsWith("gemini-") ? "gemini" : "3p";
    const group = groups.find(buckets => windows.some(([window]) => buckets.has(`${prefix}-${window}`)));
    if (!group) return { reason: `Missing Antigravity ${prefix} quota group` };
    try {
      const [five_hour, weekly] = windows.map(([window, minutes]) => {
        const id = `${prefix}-${window}`;
        const bucket = group.get(id);
        if (!bucket) throw new Error(`Missing Antigravity quota bucket ${id}`);
        return usageWindow(bucket, id, window, minutes, observedAt);
      });
      return { ...quota, five_hour, weekly };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { reason: error.message };
    }
  } };
}
