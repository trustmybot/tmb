// A paid run's checks where a real start would take too long to show them.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { HostRunReader, PaidUse } from "../../../src/adapters/index.ts";
import { PaidRun } from "../../../src/cli/commands/paid-run.ts";
import type { HostRunReading } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const rule = (use: () => PaidUse | null) => ({ variable: "A", hostVariable: "A", vendorVariable: "B", spending: { provider: "openai", vendor: "OpenAI", watch: () => use } });
const reader = { hostSessionId: () => "one" } as unknown as HostRunReader;

test("a run whose session shows no provider for a minute is ended, as its limit sees nothing", () => {
  let now = 0;
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => null), maxUsd: 5, paidProvider: "p", reader, now: () => now });
  expect(run.onTick()).toBeUndefined();
  now = 59_999;
  expect(run.onTick()).toBeUndefined();
  now = 60_000;
  expect(run.onTick()).toMatchObject({ cause: "failed", detail: expect.stringContaining("keeps no session file") });
});

test("use that cannot be priced because the record does not open ends the run too", () => {
  const cost = [{ model: "m", inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  const run = new PaidRun({ projectDir: "/none", host: "Codex", rule: rule(() => ({ provider: "p", cost })), maxUsd: 5, paidProvider: "p", reader });
  expect(run.onTick()).toMatchObject({ cause: "failed", detail: expect.stringContaining("the model m") });
  expect(run.atEnd(1, { report: { error: null } } as unknown as HostRunReading)).toMatchObject({ cause: "failed" });
});
