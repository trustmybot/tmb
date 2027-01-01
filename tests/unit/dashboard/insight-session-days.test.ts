// A session's tokens and amount stand on the days and hours it used them, in the reader's time zone, whenever it began (trustmybot/tmb#1463).
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { ModelRequest, ModelUsage, PublishedPrice, UsagePart } from "../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const M = 1_000_000;
const HOST = "host-a";
const STARTED = "2026-03-09T20:00:00.000Z";
/** Three uses, of 1, 2 and 4 million tokens at $1 a million: at 23:30 UTC on March 9, 03:00 on March 10 and 22:00 on March 11. */
const USES = [["2026-03-09T23:30:00.000Z", 1], ["2026-03-10T03:00:00.000Z", 2], ["2026-03-11T22:00:00.000Z", 4]] as const;
const NO_FILTERS = { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] };
const price: PublishedPrice = {
  vendor: "vendor-a", model: "a", kind: "output", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 1, currency: "USD",
  validFrom: "2026-01-01T00:00:00Z", validFromBasis: "published", fetchedAt: STARTED, source: "https://example.test/prices",
};
const partOf = ([at, millions]: (typeof USES)[number]): UsagePart => ({
  firstUsedAt: at, tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: 0, outputTokens: millions * M, cacheReadTokens: 0, cacheWriteTokens: 0,
});
const REQUESTS: ModelRequest[] = USES.map((use, i) => ({ id: `m${i}`, model: "a", last: use[0], request: partOf(use) }));
/** Their sum. Given with no request, it is what an older session holds: a total split into its parts. */
const COST: ModelUsage[] = [{ model: "a", firstUsedAt: USES[0][0], lastUsedAt: USES[2][0], inputTokens: 0, outputTokens: 7 * M, cacheReadTokens: 0, cacheWriteTokens: 0, parts: USES.map(partOf) }];

let record: TestRecord;
let db: Database;
let queries: RecordQueries;
beforeEach(() => {
  record = openRecord();
  db = new Database(record.path);
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

function sessionThatUsed(cost: ModelUsage[], requests: ModelRequest[] = []): void {
  record.store.openSession({ host: HOST, hostSessionId: "s", role: "planner" });
  record.store.endSession(HOST, "s", cost, false, { requests });
  db.query("UPDATE sessions SET started_at = ?").run(STARTED);
  record.store.prices.addPrices({ prices: [price], days: [] }, record.store.modelRequests.modelsByProvider());
}
type Zone = { tzOffset: number };
const read = (from: string | null, to: string, { tzOffset }: Zone, granularity?: "hour") => queries.insights.insightTokens({ period: { from, to }, tzOffset, filters: NO_FILTERS, ...(granularity && { granularity }) });
/** The output tokens, in millions, and the dollars of the session in a period. */
const usedIn = (...of: Parameters<typeof read>) => {
  const { buckets, amount } = read(...of);
  return { tokens: buckets.flatMap((bucket) => bucket.mainModels).reduce((sum, model) => sum + model.output, 0) / M, dollars: amount.totals.map(({ low }) => low) };
};

for (const [name, requests] of [["requests", REQUESTS], ["a carried total in parts, and no readings", []]] as const) {
  describe(`a session of several days that holds ${name}`, () => {
    beforeEach(() => sessionThatUsed(COST, [...requests]));

    for (const [zone, tzOffset, days] of [
      ["behind UTC", -480, { "2026-03-09": 3, "2026-03-10": 0, "2026-03-11": 4, "2026-03-12": 0 }],
      ["in UTC", 0, { "2026-03-09": 1, "2026-03-10": 2, "2026-03-11": 4, "2026-03-12": 0 }],
      ["ahead of UTC", 540, { "2026-03-09": 0, "2026-03-10": 3, "2026-03-11": 0, "2026-03-12": 4 }],
    ] as const) {
      test(`shows its whole amount in a period that holds it, and tokens and amount on the same days, ${zone}`, () => {
        expect(usedIn("2026-03-09", "2026-03-12", { tzOffset })).toEqual({ tokens: 7, dollars: [7] });
        for (const [day, used] of Object.entries(days)) expect([day, usedIn(day, day, { tzOffset })]).toEqual([day, { tokens: used, dollars: used === 0 ? [] : [used] }]);
        expect(usedIn(null, "2026-03-31", { tzOffset })).toEqual({ tokens: 7, dollars: [7] });
      });
    }

    test("shows in a period that starts after it began what it used there, and by the hour the hour of each use", () => {
      expect(usedIn("2026-03-11", "2026-03-31", { tzOffset: 0 })).toEqual({ tokens: 4, dollars: [4] });
      const hours = read("2026-03-10", "2026-03-10", { tzOffset: 0 }, "hour").buckets.filter((bucket) => bucket.mainModels.length > 0);
      expect(hours.map((bucket) => bucket.from)).toEqual(["2026-03-10T03"]);
    });
  });
}

test("a total with no parts stands whole on the day of its first use, with no amount", () => {
  sessionThatUsed([{ model: "a", firstUsedAt: USES[1][0], lastUsedAt: USES[2][0], inputTokens: 0, outputTokens: 7 * M, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
  expect(usedIn("2026-03-10", "2026-03-10", { tzOffset: 0 })).toEqual({ tokens: 7, dollars: [] });
  expect(usedIn("2026-03-11", "2026-03-31", { tzOffset: 0 })).toEqual({ tokens: 0, dollars: [] });
});
