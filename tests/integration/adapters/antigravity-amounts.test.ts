// What an Antigravity run comes to, from its hooks or its kept transcript through the real price copy. The price file is a stand-in.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../src/adapters/antigravity/index.ts";
import { HOST_ADAPTERS, splitReaderOf } from "../../../src/adapters/index.ts";
import type { Store } from "../../../src/engine/index.ts";
import { copyPrices } from "../../../src/syncer/index.ts";
import { agyTranscript, type AgyResponse, withHome, writeConversation } from "../../lib/agy-conversation.ts";
import { forgetAmounts, totals } from "../../lib/older-usage.ts";
import { price, priceFetch } from "../../lib/prices.ts";
import { openRecord, withRecordAt } from "../../lib/record.ts";
import { appendOpenTask } from "../../unit/adapters/task-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "antigravity" } as const;
const WORKER = { kind: "agent", role: "worker", host: "antigravity" } as const;
const SESSION = "07f3ccfe-cc3b-4716-9723-a1f35232b80e";
const MODEL = "gemini-helium-medium";
const START = "2026-12-21T09:00:00.000Z";
const END = "2026-12-21T11:00:00.000Z";
const M = 1_000_000;
const RESPONSES: AgyResponse[] = [
  { at: "2026-12-21T10:00:00Z", model: MODEL, input: 50_000, cacheRead: 150_000 },
  { at: "2026-12-21T10:10:00Z", model: MODEL, input: 50_001, cacheRead: 150_000 },
];
const google = (over: Record<string, unknown>) => price({ vendor: "google", model: "gemini-helium", ...over });
const PRICES = [
  google({ prompt_up_to: 200_000, amount: 2 }), google({ prompt_over: 200_000, amount: 4 }),
  google({ kind: "cache_read", prompt_up_to: 200_000, amount: 0.2 }), google({ kind: "cache_read", prompt_over: 200_000, amount: 0.4 }),
  google({ model: "gemini-helium-lite", amount: 1 }),
];
const TOTAL = Number(((50_000 * 2 + 150_000 * 0.2 + 50_001 * 4 + 150_000 * 0.4) / M).toFixed(10));

let project: string;
let home: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-agy-amounts-")));
  home = path.join(project, "home");
  mkdirSync(home);
  openRecord({}, project).store.close();
});
afterEach(() => {
  setSystemTime();
  rmSync(project, { recursive: true, force: true });
});

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);
const copy = () => withHome(home, () => copyPrices(project, { now: () => new Date("2026-12-22T10:00:00.000Z"), fetch: priceFetch({ prices: PRICES }), splitsOf: splitReaderOf(HOST_ADAPTERS) }));

test("a record with no Google row gets them with one copy after a run, and the run its amount", async () => {
  setSystemTime(new Date(START));
  const task = withStore((store) => appendOpenTask(store, project, PLANNER));
  const folder = path.join(project, ".tmb", "worktrees", "a");
  const transcriptPath = path.join(project, "transcript.jsonl");
  writeFileSync(transcriptPath, agyTranscript(RESPONSES));
  const hook = (name: string, fields: object) => adapter.answerHook(name, JSON.stringify({ conversationId: SESSION, rootConversationId: SESSION, cwd: folder, workspacePaths: [folder], ...fields }), { unattended: false, start: { line: `task_id=${task}`, id: "start-1" } });
  const saved = process.env.TMB_TEST;
  delete process.env.TMB_TEST;
  try {
    hook("session-start", { lastUserInput: "Go." });
    hook("stop", { fullyIdle: true, transcriptPath });
  } finally {
    if (saved !== undefined) process.env.TMB_TEST = saved;
  }
  const run = () => withStore((store) => store.listTaskRuns(task)[0]!);
  expect(run()).toMatchObject({ model: MODEL, provider: null, amount: { lines: [], missing: [{ why: "no_price" }] } });

  expect(await copy()).toMatchObject({ ok: true, added: { rows: 4 } });
  expect(run()).toMatchObject({ model: MODEL, provider: null, cost: [{ model: MODEL }], amount: { lines: [{ model: MODEL, day: "2026-12-21", low: TOTAL, high: TOTAL, prices: [1, 2, 3, 4] }], missing: [] } });
  expect(await copy()).toMatchObject({ ok: true, added: { rows: 0 } });
});

test("an older run whose transcript is kept gets its parts and amount at the next copy, and one with none keeps its cost and says not_split", async () => {
  const cost = { ...totals(MODEL, 100_001), cacheReadTokens: 300_000 };
  const older = (input: number) => withStore((store) => store.appendRun(WORKER, { role: "worker", startedAt: START, endedAt: END, cost: [{ ...cost, inputTokens: input }] }));
  const [kept, lost] = [older(100_001), older(7)];
  forgetAmounts(path.join(project, ".tmb", "trajectory.db"));
  writeConversation(home, "subagent", agyTranscript(RESPONSES));

  expect(await copy()).toMatchObject({ ok: true, added: { rows: 4 }, split: 1 });
  withStore((store) => {
    expect(store.getRun(kept)).toMatchObject({ provider: null, cost: [{ ...cost, parts: [{ promptUpTo: 200_000 }, { promptOver: 200_000 }] }], amount: { lines: [{ model: MODEL, low: TOTAL, high: TOTAL }], missing: [] } });
    expect(store.getRun(lost)!.cost).toEqual([{ ...cost, inputTokens: 7 }]);
    expect(store.getRun(lost)!.amount).toEqual({ lines: [], missing: [{ model: MODEL, why: "not_split" }] });
  });
});

for (const keepers of [["antigravity-cli"], ["antigravity"], ["antigravity-cli", "antigravity"]] as const) {
  test(`an older session and run whose transcripts are in ${keepers.join(" and ")} get their parts and amount, and no provider`, async () => {
    const cost = [{ ...totals(MODEL, 100_001), cacheReadTokens: 300_000 }];
    setSystemTime(new Date(START));
    const run = withStore((store) => {
      store.openSession({ host: "antigravity", hostSessionId: SESSION, role: "planner" });
      return store.appendRun(WORKER, { role: "worker", startedAt: START, endedAt: END, cost: [{ ...cost[0]!, inputTokens: 100_000 }] });
    });
    setSystemTime(new Date(END));
    withStore((store) => store.endSession("antigravity", SESSION, cost));
    setSystemTime();
    forgetAmounts(path.join(project, ".tmb", "trajectory.db"));
    for (const keeper of keepers) {
      writeConversation(home, SESSION, agyTranscript(RESPONSES), keeper);
      writeConversation(home, "subagent", agyTranscript([{ ...RESPONSES[0]!, input: 49_999 }, RESPONSES[1]!]), keeper);
    }

    expect(await copy()).toMatchObject({ ok: true, split: 2 });
    const split = { provider: null, cost: [{ parts: [{ promptUpTo: 200_000 }, { promptOver: 200_000 }] }] };
    withStore((store) => {
      expect(store.sessionOf("antigravity", SESSION)).toMatchObject({ ...split, amount: { lines: [{ model: MODEL, low: TOTAL, high: TOTAL }], missing: [] } });
      expect(store.getRun(run)).toMatchObject({ ...split, amount: { lines: [{ model: MODEL }], missing: [] } });
    });
  });
}
