// A paid run's checks where a real start would take too long to show them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { HostRunReader, SessionLook } from "../../../src/adapters/index.ts";
import { PaidRun } from "../../../src/cli/commands/paid-run.ts";
import type { HostRunReading } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const rule = (use: () => SessionLook) => ({ variable: "A", hostVariable: "A", vendorVariable: "B", spending: { provider: "openai", vendor: "OpenAI", watch: () => use } });
const reader = { hostSessionId: () => "one" } as unknown as HostRunReader;

test("a run whose session shows no provider for a minute is ended, as its limit sees nothing", () => {
  let now = 0;
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => null), maxUsd: 5, paidProvider: "p", reader, now: () => now });
  expect(run.onTick()).toBeUndefined();
  now = 59_999;
  expect(run.onTick()).toBeUndefined();
  now = 60_000;
  expect(run.onTick()).toMatchObject({ cause: "failed", detail: expect.stringContaining("Codex left no session file that names who served the run") });
});

test("use that cannot be priced because the record does not open ends the run too", () => {
  const cost = [{ model: "m", inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => ({ provider: "p", cost })), maxUsd: 5, paidProvider: "p", reader });
  expect(run.onTick()).toMatchObject({ cause: "failed", detail: expect.stringContaining("the model m") });
  expect(run.atEnd(1, { report: { error: null } } as unknown as HostRunReading)).toMatchObject({ cause: "failed" });
});

const ending = (error: string | null = null) => ({ report: { error } }) as unknown as HostRunReading;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test("a run whose host names no session for a minute from its first tick is ended", () => {
  let now = 5 * HOUR;
  const silent = { hostSessionId: () => null } as unknown as HostRunReader;
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => null), maxUsd: 5, paidProvider: "p", reader: silent, now: () => now });
  expect(run.onTick()).toBeUndefined();
  now += MINUTE - 1;
  expect(run.onTick()).toBeUndefined();
  now += 1;
  expect(run.onTick()).toEqual({ cause: "failed", detail: "Codex named no session of the run, so nothing could keep its limit and tmb ended it" });
});

describe("a run whose session was read", () => {
  const GONE = "the session file Codex kept of the run is gone or cannot be read";
  const served: SessionLook = { provider: "p", cost: null };
  /** A run already seen once; each step lets time pass and gives what the next look finds. */
  function seenRun() {
    let now = 0;
    let look: SessionLook = served;
    const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => look), maxUsd: 5, paidProvider: "p", reader, now: () => now });
    const after = (ms: number, found: SessionLook) => {
      now += ms;
      look = found;
      return run.onTick();
    };
    expect(after(0, served)).toBeUndefined();
    return { run, after };
  }

  test("goes on for hours while the session is readable and unchanged", () => {
    const { run, after } = seenRun();
    for (let hour = 0; hour < 10; hour += 1) expect(after(HOUR, "unchanged")).toBeUndefined();
    expect(run.atEnd(0, ending())).toBeUndefined();
  });

  test.each([
    ["cannot be read", null, GONE],
    ["names no provider any more", { provider: null, cost: null }, "Codex left no session file that names who served the run"],
  ] as const)("is ended a minute after it was last readable when it %s", (_how, lost, why) => {
    const { run, after } = seenRun();
    expect(after(HOUR, "unchanged")).toBeUndefined();
    expect(after(MINUTE - 1, lost)).toBeUndefined();
    const stop = after(1, lost);
    expect(stop).toEqual({ cause: "failed", detail: `${why}, so nothing could keep its limit and tmb ended it` });
    expect(run.atEnd(1, ending())).toEqual(stop);
  });

  test("goes on when the session is back in time, changed or not, and the minute then starts anew", () => {
    const { after } = seenRun();
    for (const back of ["unchanged", served, "unchanged"] as const) {
      expect(after(MINUTE - 1, null)).toBeUndefined();
      expect(after(1, back)).toBeUndefined();
    }
  });

  test.each([
    [0, null, ""],
    [1, null, ""],
    [1, "401 Unauthorized", "; Codex reported: 401 Unauthorized"],
  ] as const)("is reported as unseen when the session cannot be read at its end, at exit %p with the error %p", (exitCode, error, more) => {
    const { run, after } = seenRun();
    after(1, null);
    expect(run.atEnd(exitCode, ending(error))).toEqual({ cause: "failed", detail: `${GONE}, so tmb could not see what it used${more}` });
  });
});

describe("a run ended at its limit", () => {
  const limited = (looks: SessionLook[]) => {
    const watched = { ...rule(() => looks.shift() ?? null), refusesKey: (error: string) => error.includes("401") };
    const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: watched, maxUsd: 0, paidProvider: "p", reader });
    expect(run.onTick()).toMatchObject({ cause: "max_budget" });
    return run;
  };
  const used: SessionLook = { provider: "p", cost: null };

  test("stays max_budget when its last error holds a 401 it had recovered from", () => {
    expect(limited([used, "unchanged"]).atEnd(1, ending("Reconnecting... 1/5 (401 Unauthorized)"))).toMatchObject({ cause: "max_budget" });
  });

  test("stays max_budget with the amount it was ended at when its session is gone by its end", () => {
    const run = limited([used]);
    expect(run.atEnd(143, ending())).toEqual(run.onTick()!);
  });
});
