// Schema version 81 (trustmybot/tmb#1436): each request a model answered is one row, held once whoever reads it, and the usage and the
// amount of a run or a session are sums of its rows. Writing one makes no event, and a rebuild leaves the rows alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, type Amount, amountOf, type ModelRequest, type NewModelRequest, openStore, type PublishedPrice, type RequestConditions, type Store, type UsageOwner, usageOf } from "../../../../src/engine/record/index.ts";
import { runStep, SCHEMA_STEPS, SCHEMA_VERSION } from "../../../../src/engine/record/schema.ts";
import { EventLog } from "../../../../src/engine/record/event-log.ts";
import { randomFrom } from "../../../lib/random.ts";
import { expectEveryRequestAsCost, expectRequestsAsCost, workIn } from "../../../lib/model-requests.ts";
import { openedStore } from "../../../lib/record.ts";
import { besidesConversations, besidesUsage, dbPath, EVENTS_SQL, HUMAN, openTestStore, peek, PLANNER, raw, snapshot, takeTodaysSessions, useStoreFixture, WORKER } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const CLAUDE: RequestConditions = { host: "claude-code", provider: "anthropic", billing: "subscription" };
const DAY = "2026-12-20";
const CLAUDE_WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };

type Over = Partial<ModelRequest["request"]> & Partial<Omit<NewModelRequest, "request">>;
function request(id: string, { model = "a", last = `${DAY}T10:00:05.000Z`, transcript, isTotal, agentId, ...over }: Over = {}): NewModelRequest {
  return {
    id, model, last,
    ...(transcript === undefined ? {} : { transcript }),
    ...(isTotal === undefined ? {} : { isTotal }),
    ...(agentId === undefined ? {} : { agentId }),
    request: { firstUsedAt: `${DAY}T10:00:00.000Z`, tier: "standard", region: null, promptOver: null, promptUpTo: 200_000, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, ...over },
  };
}

function session(s: Store, name: string): UsageOwner {
  s.openSession({ host: "claude-code", hostSessionId: name, role: "planner" });
  return { of: "session", id: peek((db) => db.query("SELECT id FROM sessions WHERE host_session_id = ?").get(name) as { id: string }).id };
}

function run(s: Store): UsageOwner {
  const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Goal" }), title: "Work" });
  return { of: "run", id: s.appendRun(WORKER, { taskId, role: "worker" }) };
}

const count = (table: string): number => peek((db) => (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
const outputs = (s: Store, owner: UsageOwner): number[] => s.modelRequests.requestsOf(owner).map((held) => held.request.outputTokens);

const integer = (random: () => number, min: number, max: number): number => min + Math.floor(random() * (max - min + 1));
const pick = <T>(random: () => number, from: readonly T[]): T => from[integer(random, 0, from.length - 1)]!;

describe("a request is held once", () => {
  test("a later reading raises its counts and its last time, and an earlier one lowers nothing", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    const early = request("m", { outputTokens: 1, last: `${DAY}T10:00:01.000Z` });
    const final = request("m", { outputTokens: 90, inputTokens: 250_000, promptOver: 200_000, promptUpTo: null });
    for (const reading of [early, final, early, final]) s.modelRequests.record(owner, CLAUDE, [reading]);
    expect(s.modelRequests.requestsOf(owner)).toEqual([{ ...final, ...CLAUDE, transcript: null, total: null }]);
    expect(s.modelRequests.usageOf(owner)).toEqual(usageOf([final]));
    // The group of the smaller prompt holds nothing more, so it is gone.
    expect([count("model_requests"), count("usage_groups")]).toEqual([1, 1]);
  });

  describe("when a reading of 1,000 requests is read again", () => {
    const at = (i: number) => new Date(Date.parse(`${DAY}T00:00:00.000Z`) + i * 1_000).toISOString();
    const readings = (from: number, to: number, over: (i: number) => Over = () => ({})) =>
      Array.from({ length: to - from }, (_, i) => request(`m${from + i}`, { firstUsedAt: at(from + i), last: at(from + i), ...over(from + i) }));
    const first = readings(0, 1_000, (i) => (i === 999 ? { outputTokens: 1 } : {}));

    test.each<[string, NewModelRequest[]]>([
      ["a few new ones and the last one's final usage", readings(0, 1_020)],
      ["more new ones than are looked up one by one", readings(0, 1_900)],
      ["the final usage of one that many came after", readings(0, 1_900, (i) => (i === 999 ? { outputTokens: 70 } : {}))],
      ["new ones of another model", readings(0, 1_050, (i) => (i < 1_000 ? {} : { model: "b" }))],
    ])("it gains %s", (_, later) => {
      const s = (store = openTestStore());
      const owner = session(s, "s");
      for (const reading of [first, later, later]) s.modelRequests.record(owner, CLAUDE, reading);
      expect(s.modelRequests.usageOf(owner)).toEqual(usageOf(later));
      expect(count("model_requests")).toBe(later.length);
    });

    test("it gains an early one that it did not hold, and the billing it did not know", () => {
      const s = (store = openTestStore());
      const owner = session(s, "s");
      s.modelRequests.record(owner, { ...CLAUDE, billing: null }, first.toSpliced(300, 1));
      s.modelRequests.record(owner, CLAUDE, first);
      expect(count("model_requests")).toBe(1_000);
      expect(new Set(s.modelRequests.requestsOf(owner).map(({ billing }) => billing))).toEqual(new Set(["subscription"]));
    });

    describe("by a run that also holds those of agents started inside it", () => {
      const nested = readings(5_000, 5_700, (i) => ({ agentId: i < 5_300 ? "x" : "y" }));
      const ownOf = (s: Store, owner: UsageOwner) => s.modelRequests.ownUsageOf(owner);

      test("its own gain new ones, the last one's final usage and a billing known later, and the agents' stay", () => {
        const s = (store = openTestStore());
        const owner = run(s);
        s.modelRequests.record(owner, { ...CLAUDE, billing: null }, first);
        s.modelRequests.record(owner, { ...CLAUDE, billing: null }, nested);
        const later = readings(0, 1_020);
        for (const reading of [later, readings(0, 1_030), later]) s.modelRequests.record(owner, CLAUDE, reading);
        expect(ownOf(s, owner)).toEqual(usageOf(readings(0, 1_030)));
        expect(s.modelRequests.usageOf(owner)).toEqual(usageOf([...readings(0, 1_030), ...nested]));
        const billings = Map.groupBy(s.modelRequests.requestsOf(owner), ({ agentId }) => agentId === undefined);
        expect(new Set(billings.get(true)!.map(({ billing }) => billing))).toEqual(new Set(["subscription"]));
        expect(new Set(billings.get(false)!.map(({ billing }) => billing))).toEqual(new Set([null]));
      });

      test("one of its own that it held for such an agent becomes its own", () => {
        const s = (store = openTestStore());
        const owner = run(s);
        s.modelRequests.record(owner, CLAUDE, [{ ...first[300]!, agentId: "x" }]);
        s.modelRequests.record(owner, CLAUDE, first.toSpliced(300, 1));
        s.modelRequests.record(owner, CLAUDE, first);
        expect(ownOf(s, owner)).toEqual(usageOf(first));
        expect(count("model_requests")).toBe(1_000);
      });

      test("the final usage of an agent that another's requests follow is taken", () => {
        const s = (store = openTestStore());
        const owner = run(s);
        const final = nested.map((each, i) => (i === 299 ? { ...each, request: { ...each.request, outputTokens: 70 } } : each));
        for (const reading of [nested, final]) s.modelRequests.record(owner, CLAUDE, reading);
        expect(s.modelRequests.usageOf(owner)).toEqual(usageOf(final));
      });
    });

    test("those a run holds stay the run's, and a total stays until it is proven", () => {
      const s = (store = openTestStore());
      const [planner, worker, counted] = [session(s, "s"), run(s), session(s, "counted")];
      s.modelRequests.record(worker, CLAUDE, first.slice(0, 2));
      for (let i = 0; i < 2; i += 1) s.modelRequests.record(planner, CLAUDE, first);
      expect([planner, worker].map((owner) => outputs(s, owner).length)).toEqual([998, 2]);
      const own = readings(5_000, 6_000);
      s.modelRequests.recordTotal(counted, CLAUDE, usageOf(own)!, at(6_000));
      s.modelRequests.record(counted, CLAUDE, own.slice(1));
      expect(s.modelRequests.requestsOf(counted).every(({ total }) => total !== null)).toBe(true);
      s.modelRequests.record(counted, CLAUDE, own);
      expect(s.modelRequests.requestsOf(counted).map(({ total }) => total)).toEqual(own.map(() => null));
    });
  });

  test("the same id twice in one reading is one row", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    s.modelRequests.record(owner, CLAUDE, [request("m", { outputTokens: 1 }), request("m", { outputTokens: 7 })]);
    expect(outputs(s, owner)).toEqual([7]);
  });

  test("a run keeps a request that a session's copy holds too, and takes one a session held", () => {
    const s = (store = openTestStore());
    const [planner, worker, later] = [session(s, "s"), run(s), run(s)];
    s.modelRequests.record(worker, { ...CLAUDE, billing: "api" }, [request("runs")]);
    s.modelRequests.record(planner, CLAUDE, [request("runs", { outputTokens: 8 }), request("read-early"), request("own")]);
    s.modelRequests.record(worker, { ...CLAUDE, billing: "api" }, [request("read-early")]);
    s.modelRequests.record(later, CLAUDE, [request("runs")]);
    const held = (owner: UsageOwner) => s.modelRequests.requestsOf(owner).map(({ id, billing }) => [id, billing]);
    expect(held(planner)).toEqual([["own", "subscription"]]);
    expect(held(worker)).toEqual([["read-early", "api"], ["runs", "api"]]);
    expect(held(later)).toEqual([]);
    expect(s.modelRequests.usageOf(later)).toBeNull();
    expect(s.modelRequests.usageOf(worker)![0]!.outputTokens).toBe(13);
    expect(count("model_requests")).toBe(3);
  });

  test("two sessions with a copied transcript count a request once, for the first", () => {
    const s = (store = openTestStore());
    const [first, copy] = [session(s, "first"), session(s, "copy")];
    s.modelRequests.record(first, CLAUDE, [request("m1"), request("m2")]);
    s.modelRequests.record(copy, CLAUDE, [request("m1"), request("m2"), request("m3")]);
    expect([first, copy].map((owner) => outputs(s, owner).length)).toEqual([2, 1]);
  });

  test("an id that is unique only in its transcript, or at another host, is another request", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    s.modelRequests.record(owner, CLAUDE, [request("1"), request("1", { transcript: "x" }), request("1", { transcript: "y" })]);
    s.modelRequests.record(owner, { ...CLAUDE, host: "codex" }, [request("1", { transcript: "x" })]);
    s.modelRequests.record(owner, CLAUDE, [request("1", { transcript: "x" })]);
    expect(s.modelRequests.requestsOf(owner).map(({ host, transcript }) => [host, transcript])).toEqual([["claude-code", null], ["claude-code", "x"], ["claude-code", "y"], ["codex", "x"]]);
  });

  test("a provider or billing not known at a later reading stays as it was, and one known later is taken", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    const unknown = { host: "claude-code", provider: null, billing: null };
    for (const conditions of [unknown, CLAUDE, unknown]) s.modelRequests.record(owner, conditions, [request("m")]);
    expect(s.modelRequests.requestsOf(owner)).toEqual([expect.objectContaining(CLAUDE)]);
  });

  test("the cache writes' lifetimes are those of one reading", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    const lifetimes = (cacheWriteTokens: number, cacheWrites?: Record<string, number>) => s.modelRequests.record(owner, CLAUDE, [request("m", { cacheWriteTokens, ...(cacheWrites === undefined ? {} : { cacheWrites }) })]);
    lifetimes(10, { "1h": 10 });
    lifetimes(10);
    expect(s.modelRequests.requestsOf(owner)[0]!.request.cacheWrites).toEqual({ "1h": 10 });
    lifetimes(12, { "5m": 12 });
    expect(s.modelRequests.requestsOf(owner)[0]!.request.cacheWrites).toEqual({ "5m": 12 });
  });

  test("each id is given back as it was, a host's own form of it or not", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    const random = randomFrom(1);
    const own = Array.from({ length: 100 }, () => `msg_${Array.from({ length: 24 }, () => pick(random, [..."0123456789ABCXYZabcxyz"])).join("")}`);
    const ids = [`msg_${"0".repeat(24)}`, `msg_${"z".repeat(24)}`, "msg_short", `msg_${"-".repeat(24)}`, "", "0b9e6f0c-2f5e-4a51-8f0e-0d6d3c1f2a77", ...own];
    s.modelRequests.record(owner, CLAUDE, ids.map((id) => request(id)));
    expect(s.modelRequests.requestsOf(owner).map(({ id }) => id).sort()).toEqual(ids.sort());
  });

  test("a refused reading writes nothing", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    expect(() => s.modelRequests.record(owner, CLAUDE, [request("m"), request("n", { cacheWriteTokens: 1, cacheWrites: { "1d": 1 } })])).toThrow('a cache write\'s lifetime must be 5m or 1h, got "1d"');
    expect(() => s.modelRequests.record(owner, CLAUDE, [request("m", { last: "noon" })])).toThrow('a request\'s last time must be a time, got "noon"');
    expect(() => s.modelRequests.record(owner, { ...CLAUDE, billing: "gift" as "api" }, [request("m")])).toThrow("a request's billing must be one of subscription, api");
    expect(() => s.modelRequests.record({ of: "run", id: "none" }, CLAUDE, [request("m")])).toThrow("FOREIGN KEY");
    expect(count("model_requests")).toBe(0);
    expect(() => raw("INSERT INTO usage_groups (host, model) VALUES ('h', 'm')")).toThrow("CHECK");
  });
});

// --- sums -------------------------------------------------------------------------------

const price = (over: Partial<PublishedPrice>): PublishedPrice => ({
  vendor: "anthropic", model: "a", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
  validFrom: "2026-12-01T00:00:00.000Z", validFromBasis: "first_seen", fetchedAt: "2026-12-01T00:00:00.000Z", source: "https://example.test/prices", ...over,
});
/** Prices of model `a` for each kind, tier, region, prompt range and cache lifetime, one raised on the second day; `b` has an input price only, and `c` none. */
const PRICES: PublishedPrice[] = [
  ...["standard", "fast"].flatMap((tier, t) => [null, "us"].flatMap((region, r) => [[null, 200_000], [200_000, null]].flatMap(([promptOver, promptUpTo], p) => {
    const at = { tier, region, promptOver: promptOver!, promptUpTo: promptUpTo! };
    const amount = 1 + t + r / 10 + p / 3;
    return [
      price({ ...at, amount }), price({ ...at, amount: amount * 2, validFrom: "2026-12-21T00:00:00.000Z" }),
      price({ ...at, kind: "output", amount: amount * 5 }), price({ ...at, kind: "cache_read", amount: amount / 10 }),
      price({ ...at, kind: "cache_write", cacheTtl: "5m", amount: amount * 1.25 }), price({ ...at, kind: "cache_write", cacheTtl: "1h", amount: amount * 2 }),
    ];
  }))),
  price({ model: "b" }),
];

/** A made-up request; one in thirty has no time, and one in four counts of a kind is none. */
function anyRequest(random: () => number): Omit<ModelRequest, "id"> {
  const tokens = () => (random() < 0.25 ? 0 : integer(random, 1, 400_000));
  const at = integer(random, Date.parse("2026-12-19T22:00:00.000Z"), Date.parse("2026-12-22T02:00:00.000Z"));
  const isTimed = random() > 1 / 30;
  const isOver = pick(random, [true, false, null]);
  const [short, long, unknown] = [tokens(), tokens(), pick(random, [0, 0, 7])];
  const cacheWrites = pick<Record<string, number> | undefined>(random, [{ "5m": short, "1h": long }, { "5m": short }, { "1h": long }, undefined]);
  return {
    model: pick(random, ["a", "a", "b", "c"]),
    last: isTimed ? new Date(at + integer(random, 0, 7_200_000)).toISOString() : null,
    request: {
      firstUsedAt: isTimed ? new Date(at).toISOString() : null, tier: pick(random, ["standard", "fast", null]), region: pick(random, [null, "us"]),
      promptOver: isOver === true ? 200_000 : null, promptUpTo: isOver === false ? 200_000 : null,
      inputTokens: tokens(), outputTokens: tokens(), cacheReadTokens: tokens(), cacheWriteTokens: short + long + unknown,
      ...(cacheWrites === undefined ? {} : { cacheWrites }),
    },
  };
}

/** Has the next price copy take the prices of `a` and `b`. */
function addPrices(s: Store): void {
  const part = usageOf([request("m")])!;
  s.openSession({ host: "claude-code", hostSessionId: "priced", role: "planner" });
  s.endSession("claude-code", "priced", ["a", "b"].map((model) => ({ ...part[0]!, model })));
  s.prices.addPrices({ prices: PRICES, days: [] }, s.modelRequests.modelsByProvider());
}

describe("the usage and the amount of an owner", () => {
  test("equal, field by field, what the rules give for the same requests, for each of many owners read at once", () => {
    const s = (store = openTestStore());
    addPrices(s);
    let made = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const random = randomFrom(seed);
      const perOwner = Array.from({ length: integer(random, 1, 4) }, () => Array.from({ length: integer(random, 0, 25) }, () => anyRequest(random)));
      const owners = perOwner.map((requests, i): UsageOwner => {
        const owner = i % 2 === 0 ? session(s, `s${(made += 1)}`) : run(s);
        s.modelRequests.record(owner, CLAUDE, requests.map((each) => ({ id: String((made += 1)), ...each })));
        return owner;
      });
      const usages = s.modelRequests.usagesOf(owners);
      const amounts = s.modelRequests.amountsOf(owners);
      for (const [i, owner] of owners.entries()) {
        const expected = usageOf(perOwner[i]!);
        const why = `seed ${seed}, owner ${i}`;
        expect(usages.get(owner.id) ?? null, why).toEqual(expected);
        expect(s.modelRequests.usageOf(owner), why).toEqual(expected);
        const amount = amountOf(expected, s.prices.pricesOf((expected ?? []).map(({ model }) => model), "anthropic"), "anthropic");
        expect(amounts.get(owner.id) ?? null, why).toEqual(amount);
        expect(s.modelRequests.amountOf(owner), why).toEqual(amount);
      }
    }
  });

  test("a price that comes later is used with no write", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    s.modelRequests.record(owner, CLAUDE, [request("m", { inputTokens: 1_000_000, outputTokens: 0 })]);
    expect(s.modelRequests.amountOf(owner)).toEqual({ lines: [], missing: [{ model: "a", day: DAY, why: "no_price" }] });
    addPrices(s);
    expect(s.modelRequests.amountOf(owner)).toEqual({ lines: [{ model: "a", day: DAY, currency: "USD", low: 1, high: 1, prices: [1] }], missing: [] });
  });

  test("requests that two providers served are each priced at their own, in one line of the day", () => {
    const s = (store = openTestStore());
    addPrices(s);
    const owner = session(s, "s");
    const million = { inputTokens: 1_000_000, outputTokens: 0 };
    s.modelRequests.record(owner, CLAUDE, [request("m1", million)]);
    s.modelRequests.record(owner, { ...CLAUDE, provider: "firstParty" }, [request("m2", million)]);
    expect(s.modelRequests.amountOf(owner)!.lines).toEqual([expect.objectContaining({ model: "a", low: 2, high: 2 })]);
    s.modelRequests.record(owner, { ...CLAUDE, provider: "bedrock" }, [request("m3", million)]);
    const whole: Amount = { lines: [], missing: [{ model: "a", day: DAY, why: "no_price" }] };
    expect(s.modelRequests.amountOf(owner)).toEqual(whole);
    expect(s.modelRequests.usageOf(owner)).toHaveLength(1);
  });

  test("are null for an owner with no request", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    expect([s.modelRequests.usageOf(owner), s.modelRequests.amountOf(owner), s.modelRequests.requestsOf(owner), s.modelRequests.usagesOf([]).size]).toEqual([null, null, [], 0]);
  });
});

test("an owner's requests come in time order, the tokens beyond those the host names marked", () => {
  const s = (store = openTestStore());
  const owner = session(s, "s");
  const at = (hour: string) => ({ firstUsedAt: `${DAY}T${hour}:00:00.000Z`, last: `${DAY}T${hour}:30:00.000Z` });
  s.modelRequests.record(owner, CLAUDE, [request("x", at("12")), request("z", at("09")), request("y", { ...at("11"), isTotal: true })]);
  expect(s.modelRequests.requestsOf(owner).map(({ id, total }) => [id, total])).toEqual([["z", null], ["y", "unnamed"], ["x", null]]);
});

test("the owners between two times are those with a request under way from the first up to, not at, the second", () => {
  const s = (store = openTestStore());
  const [planner, worker, untimed] = [session(s, "s"), run(s), session(s, "untimed")];
  s.modelRequests.record(planner, CLAUDE, [request("m1"), request("m2")]);
  s.modelRequests.record(worker, CLAUDE, [request("m3", { firstUsedAt: `${DAY}T09:59:59.000Z`, last: `${DAY}T10:00:02.000Z` })]);
  s.modelRequests.record(untimed, CLAUDE, [request("m4", { firstUsedAt: null, last: null })]);
  const between = (from: string, to: string) => s.modelRequests.ownersBetween(`${DAY}T${from}.000Z`, `${DAY}T${to}.000Z`);
  expect(between("10:00:00", "10:00:01")).toEqual([planner, worker]);
  expect(between("09:00:00", "10:00:00")).toEqual([worker]);
  expect(between("10:00:05", "11:00:00")).toEqual([planner]);
  expect(between("10:00:06", "11:00:00")).toEqual([]);
});

// --- outside the change log -------------------------------------------------------------

const TABLES = ["request_sources", "usage_groups", "model_requests"] as const;
const rowsOf = () => peek((db) => TABLES.map((table) => db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all()));

test("recording requests writes no event, and a rebuild from the events leaves the rows as they are", () => {
  const s = (store = openTestStore());
  const [planner, worker] = [session(s, "s"), run(s)];
  const events = () => peek((db) => db.query("SELECT * FROM events ORDER BY id").all());
  const before = events();
  s.modelRequests.record(planner, CLAUDE, [request("m1"), request("m2", { transcript: "x" })]);
  s.modelRequests.record(worker, CLAUDE, [request("m1"), request("m3")]);
  expect(events()).toEqual(before);
  const held = rowsOf();
  expect(held.map((rows) => rows.length)).toEqual([2, 2, 3]);
  s.rebuildProjections();
  expect(rowsOf()).toEqual(held);
  expect(peek((db) => db.query("PRAGMA foreign_key_check").all())).toEqual([]);
});

test("a recorded request adds a row for the model it names, and a rebuild finds the model again", () => {
  const s = (store = openTestStore());
  const owner = session(s, "s");
  s.modelRequests.record(owner, CLAUDE, [request("m1", { model: "claude-opus-5-6" }), request("m2", { model: "<synthetic>" }), request("m3", { model: "unknown" })]);
  const models = [{ id: "claude-opus-5-6", family: "Claude", model: "Opus", version: "5.6" }];
  expect(s.models.list()).toEqual(models);
  raw("DELETE FROM models");
  s.rebuildProjections();
  expect(s.models.list()).toEqual(models);
});

test("a request takes about 100 bytes with its indexes", () => {
  const s = (store = openTestStore());
  const owners = Array.from({ length: 200 }, (_, i) => session(s, `s${i}`));
  const bytes = () => peek((db) => (db.query("SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS n").get() as { n: number }).n);
  const before = bytes();
  // Real ids begin with their time, so a later one sorts after an earlier one.
  const id = (n: number) => `msg_011Ci${String(n).padStart(7, "0")}${Bun.hash(String(n)).toString(36).padStart(12, "0").slice(0, 12)}`;
  for (const [i, owner] of owners.entries()) {
    s.modelRequests.record(owner, CLAUDE, Array.from({ length: 50 }, (_, k) => request(id(i * 50 + k), { inputTokens: 3, outputTokens: 400 + k, cacheReadTokens: 90_000 + k * 999, cacheWriteTokens: 2_000 + k, cacheWrites: { "5m": 0, "1h": 2_000 + k } })));
  }
  expect(count("model_requests")).toBe(10_000);
  expect((bytes() - before) / 10_000).toBeWithin(80, 116);
});

test("a version 80 record keeps every row and event, gets the empty tables, and takes requests", () => {
  const db = new Database(dbPath, { create: true });
  for (const step of SCHEMA_STEPS.slice(0, 80)) runStep(db, step);
  takeTodaysSessions(db);
  db.run("PRAGMA user_version = 80");
  const id = new EventLog(db).create(PLANNER, "session", { host: "claude-code", host_session_id: "s", role: "planner", started_at: `${DAY}T00:00:00.000Z`, tmb_version: "2.0.0" });
  db.close();
  const held = () => peek((each) => [besidesConversations(snapshot(each)), each.query(EVENTS_SQL).all()]);
  const before = held();

  const s = (store = openedStore(openStore(dbPath, { create: false })));
  const [rows, events] = before as [Record<string, unknown[]>, unknown[]];
  expect(held()).toEqual([{ ...rows, sessions: rows.sessions!.map(besidesUsage) }, events]);
  expect(rowsOf()).toEqual([[], [], []]);
  expect(peek((each) => each.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  s.modelRequests.record({ of: "session", id }, CLAUDE, [request("m")]);
  expect(s.modelRequests.usageOf({ of: "session", id })).toEqual(usageOf([request("m")]));
});

describe("a reading's requests go to the run whose agent made them", () => {
  const cost = (...requests: NewModelRequest[]) => usageOf(requests.filter(({ agentId }) => agentId === undefined))!;
  const ids = (s: Store, id: string) => s.modelRequests.requestsOf({ of: "run", id }).map((held) => (held.agentId === undefined ? held.id : `${held.id} of ${held.agentId}`));
  let minute = 0;
  /** A run of the host's agent `agentId`, started a minute after the one before. */
  function agentRun(s: Store, agentId: string): string {
    const id = s.appendRun(CLAUDE_WORKER, { role: "worker", startedAt: `${DAY}T09:${String(minute++).padStart(2, "0")}:00.000Z`, billing: "subscription" });
    s.bindRunAgent(WORKER, id, agentId);
    return id;
  }
  const end = (s: Store, id: string, requests: NewModelRequest[], more: Partial<Parameters<Store["endRun"]>[2]> = {}) =>
    s.endRun(WORKER, id, { outcome: "finished", endedAt: `${DAY}T12:00:00.000Z`, cost: cost(...requests), requests, ...more });
  const [own, child, grandchild] = [request("own"), request("c", { agentId: "child", outputTokens: 20 }), request("g", { agentId: "grandchild", outputTokens: 300 })];

  test("those of agents started inside it at two levels are the run's, beside its cost, once however often they are read", () => {
    const s = (store = openTestStore());
    const run = agentRun(s, "outer");
    end(s, run, [own, child, grandchild]);
    s.setRunCost(WORKER, run, cost(own), undefined, undefined, undefined, undefined, { requests: [own, child, grandchild] });
    expect(ids(s, run).sort()).toEqual(["c of child", "g of grandchild", "own"]);
    expect(expectRequestsAsCost(s, { of: "run", id: run })).toHaveLength(2);
    expect(s.modelRequests.usageOf({ of: "run", id: run })![0]!.outputTokens).toBe(325);
  });

  test("an agent's own run takes them from the run above when it records later, and has them at once when it is there", () => {
    const s = (store = openTestStore());
    const outer = agentRun(s, "outer");
    end(s, outer, [own, child, grandchild]);
    const inner = agentRun(s, "child");
    end(s, inner, [request("c", { outputTokens: 20 }), grandchild]);
    expect([outer, inner].map((id) => ids(s, id).sort())).toEqual([["own"], ["c", "g of grandchild"]]);
    // The outer run's next reading lists them all again.
    s.runs.setRunRequests(WORKER, outer, { requests: [own, child, grandchild, request("c2", { agentId: "child" })] });
    expect([outer, inner].map((id) => ids(s, id).sort())).toEqual([["own"], ["c", "c2", "g of grandchild"]]);
  });

  test("one that may be a copy leaves a session what it holds, but for the session that claimed the run", () => {
    const s = (store = openTestStore());
    const planner = session(s, "planner");
    const worker = session(s, "worker");
    s.modelRequests.record(planner, CLAUDE, [request("planner's")]);
    s.modelRequests.record(worker, CLAUDE, [request("claimed")]);
    const run = agentRun(s, "worker");
    const copies = ["planner's", "claimed", "new"].map((id) => ({ ...request(id), mayBeCopy: true }));
    end(s, run, copies);
    expect(ids(s, run).sort()).toEqual(["claimed", "new"]);
    expect([planner, worker].map((owner) => s.modelRequests.requestsOf(owner).map(({ id }) => id))).toEqual([["planner's"], []]);
  });

  test("a resumed agent's earlier run keeps what it holds, and a copy in another agent's transcript moves nothing", () => {
    const s = (store = openTestStore());
    const [first, resumed, fork] = [agentRun(s, "agent"), agentRun(s, "agent"), agentRun(s, "fork")];
    end(s, first, [own]);
    end(s, resumed, [own, request("later", { firstUsedAt: `${DAY}T11:00:00.000Z`, last: null })]);
    end(s, fork, [own]);
    expect([first, resumed, fork].map((id) => ids(s, id))).toEqual([["own"], ["later"], []]);
    expect(count("model_requests")).toBe(2);
  });

  test("a run whose total nothing proves holds those of the agents inside it beside the total", () => {
    const s = (store = openTestStore());
    const run = agentRun(s, "outer");
    s.endRun(WORKER, run, { outcome: "finished", endedAt: `${DAY}T12:00:00.000Z`, cost: cost(own, request("lost")) });
    s.runs.setRunRequests(WORKER, run, { requests: [own, child] });
    expect(s.modelRequests.requestsOf({ of: "run", id: run }).map(({ total, agentId }) => [total, agentId])).toEqual([[null, "child"], ["split", undefined]]);
    expect(expectRequestsAsCost(s, { of: "run", id: run })).toHaveLength(1);
    s.runs.setRunRequests(WORKER, run, { requests: [own, request("lost"), child] });
    expect(ids(s, run).sort()).toEqual(["c of child", "lost", "own"]);
  });

  test("a run says how many agents' requests it may miss, not one with a run of its own, until a reading finds them", () => {
    const s = (store = openTestStore());
    agentRun(s, "has-a-run");
    const run = agentRun(s, "outer");
    const missing = (...agents: (string | null)[]) => agents.map((agentId) => ({ agentId, cause: "starter_unknown" as const }));
    end(s, run, [own], { missingRequests: [...missing("has-a-run", "x", null), { agentId: "y", cause: "unreadable" }], usage: { usageSource: "transcript" } });
    expect(s.getRun(run)!.missingRequests).toEqual({ starter_unknown: 2, unreadable: 1 });
    const events = () => s.history(run).length;
    const before = events();
    s.runs.setRunRequests(WORKER, run, { requests: [own], missingRequests: [...missing("x", null), { agentId: "y", cause: "unreadable" }] });
    expect(events()).toBe(before);
    // A write that says nothing of the requests says nothing of the missing ones either.
    s.setRunCost(WORKER, run, cost(own));
    expect(s.getRun(run)!.missingRequests).not.toBeNull();
    s.runs.setRunRequests(WORKER, run, { requests: [own] });
    expect(s.getRun(run)!.missingRequests).toBeNull();
    s.rebuildProjections();
    expect(s.getRun(run)!.missingRequests).toBeNull();
  });
});

describe("a usage that came with no requests is held as totals", () => {
  const LAST = `${DAY}T10:00:05.000Z`;
  const totalsOf = (s: Store, owner: UsageOwner) => s.modelRequests.requestsOf(owner).map(({ total }) => total);

  test("on a run made with its cost, at its end and at a later reading, the newest in place of the one before", () => {
    const s = (store = openTestStore());
    const plain = (outputTokens: number) => [{ model: "a", inputTokens: 1, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const id = s.appendRun(WORKER, { role: "worker", cost: plain(1) });
    expectEveryRequestAsCost(s);
    s.endRun(WORKER, id, { outcome: "finished", cost: plain(5) });
    expectEveryRequestAsCost(s);
    s.setRunCost(WORKER, id, plain(9));
    expectEveryRequestAsCost(s);
    expect(totalsOf(s, { of: "run", id })).toEqual(["unsplit"]);
  });

  test("and gives way to the requests of a session's reading that proves it", () => {
    const s = (store = openTestStore());
    const owner = session(s, "s");
    const read = [request("m1"), request("m2", { model: "b" })];
    s.sessions.recordUsage("claude-code", "s", usageOf(read));
    expect(totalsOf(s, owner)).toEqual(["split", "split"]);
    s.sessions.recordUsage("claude-code", "s", usageOf(read), false, { requests: read });
    expect(totalsOf(s, owner)).toEqual([null, null]);
    const more = [...read, request("m3", { firstUsedAt: LAST })];
    s.sessions.endSession("claude-code", "s", usageOf(more), false, { requests: more });
    expect(totalsOf(s, owner)).toEqual([null, null, null]);
    expectEveryRequestAsCost(s);
  });

  test.each([
    ["stay when its transcript does not add up to them", [request("m1")], ["unsplit"], 10],
    ["give way to its transcript's requests when they add up", [request("m1"), request("m2")], [null, null], 10],
  ] as const)("a command-line run's output totals %s", (_, transcript, held, outputTokens) => {
    const s = (store = openTestStore());
    const id = s.appendRun(WORKER, { role: "worker", startedAt: `${DAY}T09:00:00.000Z` });
    s.endRun(WORKER, id, { outcome: "stopped", endedAt: `${DAY}T12:00:00.000Z` });
    const report = { hostSessionId: null, vendorReportedCost: null, isError: null, error: null };
    const usage = [{ model: "a", inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    s.setHostReport(WORKER, id, { report, answer: null, model: "a", provider: null, usage, tools: null, nestedTools: null }, { exitCode: 0, signal: null });
    s.setRunCost(WORKER, id, usageOf(transcript)!, undefined, undefined, undefined, undefined, { requests: [...transcript] });
    const owner = { of: "run", id } as const;
    expect(totalsOf(s, owner)).toEqual([...held]);
    expect(s.modelRequests.usageOf(owner)![0]!.outputTokens).toBe(outputTokens);
    expect(s.getRun(id)!.cost).toEqual(s.modelRequests.usageOf(owner));
  });
});

test("a provider learnt later is set on all the owner's requests, and a billing on those that lack one", () => {
  const s = (store = openTestStore());
  const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: "Goal" }), title: "Work" });
  const id = s.appendRun(CLAUDE_WORKER, { taskId, role: "worker" });
  s.setRunProvider(WORKER, id, "first");
  const read = [request("m1"), request("m2", { tier: "batch" })];
  s.endRun(WORKER, id, { outcome: "finished", cost: usageOf(read), requests: read });
  const held = () => s.modelRequests.requestsOf({ of: "run", id }).map(({ provider, billing }) => [provider, billing]);
  expect(held()).toEqual([["first", null], ["first", null]]);
  s.setRunBilling(WORKER, id, "api");
  s.setRunProvider(WORKER, id, "second");
  s.setRunBilling(WORKER, id, "subscription");
  expect(held()).toEqual([["second", "api"], ["second", "api"]]);
  expect(count("usage_groups")).toBe(2);
});

test("a reading the record refuses is held as totals, and neither the cost nor its caller is lost", () => {
  const s = (store = openTestStore());
  session(s, "s");
  workIn(s, "claude-code", "s");
  const read = [request("m1")];
  s.sessions.recordUsage("claude-code", "s", usageOf(read), false, { requests: [{ ...read[0]!, last: "not a time" }] });
  expect(s.sessionOf("claude-code", "s")!.cost).toEqual(usageOf(read));
  expectEveryRequestAsCost(s);
});

test("a session of 20,000 held requests is recorded again with 10 new ones at little cost", () => {
  const s = (store = openTestStore());
  const owner = session(s, "s");
  const start = Date.parse(`${DAY}T00:00:00.000Z`);
  const all = Array.from({ length: 20_050 }, (_, i) => request(`msg_01${String(i).padStart(22, "A")}`, { firstUsedAt: new Date(start + i * 1000).toISOString(), last: new Date(start + i * 1000 + 500).toISOString(), cacheReadTokens: 1000 }));
  s.modelRequests.record(owner, CLAUDE, all.slice(0, 20_000));
  // About 60 ms on a developer's machine. The bound is only against a cost per held request, on a machine busy with other tests.
  const took = [1, 2, 3, 4, 5].map((round) => {
    const reading = all.slice(0, 20_000 + round * 10);
    const began = performance.now();
    s.modelRequests.record(owner, CLAUDE, reading);
    return performance.now() - began;
  });
  expect(count("model_requests")).toBe(20_050);
  expect(Math.min(...took)).toBeLessThan(500);
});
