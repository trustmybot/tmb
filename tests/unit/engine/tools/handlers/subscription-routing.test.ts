import { expect, setDefaultTimeout, test } from "bun:test";
import { subscriptionRoute } from "../../../../../src/engine/tools/handlers/subscription-routing.ts";

setDefaultTimeout(30_000);

const now = 1_800_000_000_000;
const sample = (host: string, weekly: number, five = 0, lastStart = "") => ({
  host, lastStart, quota: {
    source: "fake", observedAt: now,
    weekly: { used: weekly, resetAt: now + 600_000 },
    five_hour: { used: five, resetAt: now + 600_000 },
  },
});

test("rank by the tighter window and spread ties across recorded launches", () => {
  const a = sample("codex", 90);
  const b = sample("claude-code", 5);
  expect(subscriptionRoute([a, b], {}, now).host).toBe(b.host);
  expect(subscriptionRoute([a, b], { [b.host]: { five_hour: 8 } }, now).host).toBe(a.host);
  expect(subscriptionRoute([sample("a", 5, 0, "1"), sample("b", 5)], {}, now).host).toBe("b");
  expect(subscriptionRoute([sample("b", 5), sample("a", 5)], {}, now).host).toBe("a");
});

test("repeated observations shift more launches to the larger subscription", () => {
  let small = 0, large = 0;
  for (let turn = 0; turn < 30; turn++) {
    const { host } = subscriptionRoute([sample("a", small * 10), sample("b", large * 2)], {}, now);
    if (host === "a") small++;
    else large++;
  }
  expect([small, large]).toEqual([5, 25]);
});

test("inclusive caps, independent resets and missing required windows", () => {
  const limits = { a: { weekly: 90, five_hour: 80 } };
  const blocked = sample("a", 90, 80);
  blocked.quota.weekly.resetAt = now + 900_000;
  expect(() => subscriptionRoute([blocked], limits, now)).toThrow(new Date(now + 600_000).toISOString());
  expect(() => subscriptionRoute([sample("a", 90, 0)], limits, now)).toThrow("weekly 90%");
  expect(() => subscriptionRoute([sample("a", 0, 80)], limits, now)).toThrow("five_hour 80%");
  expect(subscriptionRoute([sample("a", 89.99, 79.99)], limits, now).host).toBe("a");
  const a = sample("a", 0);
  expect(() => subscriptionRoute([a], { a: { weekly: 0 } }, now)).toThrow("No eligible");
  expect(() => subscriptionRoute([{ ...a, quota: { ...a.quota, weekly: undefined } }], limits, now)).toThrow("weekly missing");
  a.quota.weekly.resetAt = now;
  expect(() => subscriptionRoute([a], limits, now)).toThrow("expired");
});

for (const key of ["weekly", "five_hour"] as const) {
  test(`dispatch rejects ${key} freshness that expires after recheck`, () => {
    const host = "claude-code";
    const quota = {
      source: "claude-code statusLine", observedAt: now - 10_000, validUntil: now,
      [key]: { used: 80, resetAt: now + 600_000 },
    };
    const route = (at: number) => subscriptionRoute([{ host, lastStart: "", quota }], { [host]: { [key]: 95 } }, at);
    expect(route(now - 1).host).toBe(host);
    expect(() => route(now)).toThrow("stale or invalid observation");
    expect(() => route(now + 1)).toThrow("stale or invalid observation");
  });
}

test("reject stale, future and unavailable evidence", () => {
  const candidate = sample("a", 1);
  for (const validUntil of [NaN, Infinity, now + 0.5, 8.64e15 + 1]) {
    const quota = { ...candidate.quota, validUntil };
    expect(() => subscriptionRoute([{ ...candidate, quota }], {}, now)).toThrow("invalid observation");
  }
  for (const delta of [-300_001, 1]) expect(() => subscriptionRoute([sample("a", 1)], {}, now - delta)).toThrow("invalid observation");
  expect(() => subscriptionRoute([{ host: "a", lastStart: "", quota: { reason: "unknown account" } }], {}, now)).toThrow("unknown account");
});

for (const host of ["codex", "claude-code"]) {
  test(`stale feedback from ${host} cannot win over fresh usage`, () => {
    const other = host === "codex" ? "claude-code" : "codex";
    const delayed = sample(host, 1);
    const fresh = sample(other, 80);
    delayed.quota.observedAt -= 300_001;
    const result = subscriptionRoute([delayed, fresh], {}, now);
    expect(result.host).toBe(other);
    expect(result.evidence).toContain(`${host}: stale`);
  });
}

test("weekly points per hour favor a near reset unless a cap or short window limits it", () => {
  const hour = 3_600_000;
  const full = sample("a", 5);
  full.quota.weekly.resetAt = now + 168 * hour;
  const near = { host: "b", lastStart: "", quota: {
    source: "fake", observedAt: now, weekly: { used: 85, resetAt: now + 2 * hour },
  } };
  expect(subscriptionRoute([full, near], {}, now).host).toBe("b");
  expect(subscriptionRoute([full, near], { b: { weekly: 86 } }, now).host).toBe("a");
  const constrained = { ...near, quota: { ...near.quota, five_hour: { used: 99, resetAt: now + 5 * hour } } };
  expect(subscriptionRoute([full, constrained], {}, now).host).toBe("a");
});

test("time alone changes the winner and a millisecond matters before rounding", () => {
  const a = sample("a", 80);
  const b = sample("b", 90);
  a.quota.weekly.resetAt = now + 600_000;
  b.quota.weekly.resetAt = now + 360_000;
  expect(subscriptionRoute([a, b], {}, now).host).toBe("a");
  expect(subscriptionRoute([a, b], {}, now + 120_000).host).toBe("a");
  expect(subscriptionRoute([a, b], {}, now + 120_001).host).toBe("b");
});

test("evidence distinguishes the scoring reset from the peak used for caps", () => {
  const a = sample("a", 80);
  const weekly = { ...a.quota.weekly, scoringResetAt: now + 3_600_000 };
  const candidate = { ...a, quota: { ...a.quota, weekly } };
  const { evidence } = subscriptionRoute([candidate], { a: { weekly: 90 } }, now);
  expect(evidence).toContain(`Decision at ${new Date(now).toISOString()}`);
  expect(evidence).toContain(`scoring reset ${new Date(weekly.scoringResetAt).toISOString()}`);
  expect(evidence).toContain("limited by weekly at 10 percentage points/hour");
  expect(() => subscriptionRoute([candidate], { a: { weekly: 80 } }, now))
    .toThrow(`Next blocked window resets ${new Date(weekly.resetAt).toISOString()}`);
  weekly.scoringResetAt = now;
  expect(() => subscriptionRoute([candidate], {}, now)).toThrow("expired");
});

test("equal decimal rates favor the never-started host in either order until a reset moves by 1 ms", () => {
  const claude = sample("claude-code", 99.9);
  const codex = sample("codex", 99, 0, "1");
  claude.quota.weekly.resetAt = now + 3_600_000;
  codex.quota.weekly.resetAt = now + 36_000_000;
  for (const candidates of [[claude, codex], [codex, claude]]) {
    expect(subscriptionRoute(candidates, {}, now).host).toBe("claude-code");
    codex.quota.weekly.resetAt--;
    expect(subscriptionRoute(candidates, {}, now).host).toBe("codex");
    codex.quota.weekly.resetAt++;
  }
});

test("fractional caps preserve ties between hosts and between scoring windows", () => {
  const a = sample("a", 99.812341, 0.0000001);
  const b = sample("b", 0, 0, "1");
  a.quota.weekly.resetAt = now + 3_600_000;
  a.quota.five_hour.resetAt = b.quota.weekly.resetAt = now + 36_000_000;
  const limits = { a: { weekly: 99.912341, five_hour: 1.0000001 }, b: { weekly: 1 } };
  const result = subscriptionRoute([b, a], limits, now);
  expect(result.host).toBe("a");
  expect(result.evidence).toContain("limited by five_hour at 0.1 percentage points/hour");
  a.quota.weekly.resetAt++;
  const later = subscriptionRoute([a, b], limits, now);
  expect(later.host).toBe("b");
  expect(later.evidence).not.toContain("limited by five_hour");
});
