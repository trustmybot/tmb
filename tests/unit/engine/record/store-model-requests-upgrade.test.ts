// Schema version 81 (trustmybot/tmb#1436): the usage a version 80 record holds as totals is carried into `model_requests`, none lost and
// none counted twice, and a later reading takes a total's place only when it adds up to it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, amountOf, type ModelUsage, type NewModelRequest, openStore, type PublishedPrice, type RequestConditions, type Store, type UsageOwner, type UsagePart, usageOf } from "../../../../src/engine/record/index.ts";
import { newId } from "../../../../src/engine/platform/index.ts";
import { randomFrom } from "../../../lib/random.ts";
import { openedStore } from "../../../lib/record.ts";
import { dbPath, downgradeModelRequestsToV80, HUMAN, openTestStore, peek, PLANNER, raw, useStoreFixture, WORKER } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
/** The cost, whatever its shape, that each run and session has in the version 80 record. */
const stored = new Map<string, { of: UsageOwner["of"]; cost: unknown }>();
const storeCost = ({ of, id }: UsageOwner, cost: unknown): void => void stored.set(id, { of, cost });
useStoreFixture(() => {
  store?.close();
  store = undefined;
  stored.clear();
});

const CLAUDE: RequestConditions = { host: "claude-code", provider: "anthropic", billing: "subscription" };
const at = (time: string, day = "2026-12-20") => `${day}T${time}.000Z`;
const END = at("12:00:00", "2026-12-22");

const part = (over: Partial<UsagePart> = {}): UsagePart => ({ firstUsedAt: at("10:00:00"), tier: "standard", region: null, promptOver: null, promptUpTo: 200_000, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0, ...over });
const whole = (model: string, over: Partial<ModelUsage> = {}): ModelUsage => ({ model, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0, ...over });
const price = (kind: PublishedPrice["kind"], amount: number, over: Partial<PublishedPrice> = {}): PublishedPrice => ({
  vendor: "anthropic", model: "a", kind, cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount, currency: "USD",
  validFrom: at("00:00:00", "2026-12-01"), validFromBasis: "first_seen", fetchedAt: at("00:00:00", "2026-12-01"), source: "https://example.test/prices", ...over,
});
const PRICES = [price("input", 3), price("output", 15), price("cache_read", 0.3), price("cache_write", 3.75, { cacheTtl: "5m" }), price("cache_write", 6, { cacheTtl: "1h" })];

const idOf = (hostSessionId: string): string => peek((db) => (db.query("SELECT id FROM sessions WHERE host_session_id = ?").get(hostSessionId) as { id: string }).id);
const session = (s: Store, name: string, cost: ModelUsage[] | null = null): UsageOwner => {
  s.openSession({ host: "claude-code", hostSessionId: name, role: "planner" });
  const owner: UsageOwner = { of: "session", id: idOf(name) };
  if (cost !== null) {
    s.endSession("claude-code", name);
    storeCost(owner, cost);
  }
  return owner;
};
const actorIn = ({ id }: UsageOwner): Actor => ({ kind: "agent", role: "planner", host: "claude-code", session: id });

let made = 0;
/** An ended run with this cost. */
function run(s: Store, cost: ModelUsage[] | null, inSession?: UsageOwner): UsageOwner {
  const taskId = s.appendTask(PLANNER, { issueId: s.createIssue(HUMAN, { title: `Goal ${(made += 1)}` }), title: "Work" });
  const id = s.appendRun(inSession === undefined ? WORKER : actorIn(inSession), { taskId, role: "worker" });
  if (cost !== null) storeCost({ of: "run", id }, cost);
  raw(`UPDATE runs SET ended_at = '${END}', provider = 'anthropic', billing = 'subscription', host = 'claude-code' WHERE id = '${id}'`);
  return { of: "run", id };
}

/** Turns the record back to version 80, with the stored costs, and opens it, which upgrades it. */
function upgraded(): Store {
  store?.close();
  const db = new Database(dbPath);
  downgradeModelRequestsToV80(db);
  for (const [id, { of, cost }] of stored) db.query(`UPDATE ${of}s SET cost = ? WHERE id = ?`).run(JSON.stringify(cost), id);
  db.run("PRAGMA user_version = 80");
  db.close();
  return (store = openedStore(openStore(dbPath, { create: false })));
}
const totalsOf = (s: Store, owner: UsageOwner) => s.modelRequests.requestsOf(owner).map(({ total }) => total);

describe("the totals the upgrade carries over", () => {
  const split = [
    whole("a", {
      inputTokens: 30, outputTokens: 15, cacheReadTokens: 300, cacheWriteTokens: 12, firstUsedAt: at("10:00:00"), lastUsedAt: at("09:00:00", "2026-12-22"),
      parts: [part({ cacheWriteTokens: 12, cacheWrites: { "5m": 4, "1h": 6 } }), part({ firstUsedAt: at("08:00:00", "2026-12-21") }), part({ firstUsedAt: at("08:00:00", "2026-12-22"), tier: null, region: "us", promptOver: 200_000, promptUpTo: null })],
    }),
    whole("b", { firstUsedAt: at("10:00:00"), lastUsedAt: at("11:00:00") }),
  ];

  test("of split, unsplit, flat and empty costs have the usage and the amount of the stored cost", () => {
    const s = (store = openTestStore());
    const planner = session(s, "s", split);
    const costs = { split: run(s, split, planner), unsplit: run(s, [whole("a")]), flat: run(s, null), flatSplit: run(s, null), nameless: run(s, null), bad: run(s, null), empty: run(s, []), none: run(s, null) };
    const flat = { tokens_in: 10, tokens_out: 5, cache_read_tokens: 100 };
    storeCost(costs.flat, { ...flat, model: "a" });
    storeCost(costs.flatSplit, { ...flat, model: "a", parts: [part()] });
    storeCost(costs.nameless, flat);
    storeCost(costs.bad, [whole("a", { parts: [part({ inputTokens: 9 })] })]);
    const after = upgraded();
    after.prices.addPrices({ prices: PRICES, days: [] }, after.modelRequests.modelsByProvider());

    const read = (owner: UsageOwner) => [after.modelRequests.usageOf(owner), after.modelRequests.amountOf(owner)];
    for (const owner of [costs.split, planner]) {
      expect(after.modelRequests.usageOf(owner)).toEqual(split);
      expect(totalsOf(after, owner)).toEqual(expect.arrayContaining(["split", "split", "split", "unsplit"]));
    }
    expect(after.modelRequests.amountOf(costs.split)).toEqual(amountOf(split, after.prices.pricesOf(["a", "b"], "anthropic"), "anthropic"));
    expect(after.modelRequests.amountOf(costs.split)!.lines).toHaveLength(2);
    // A cost with no last use takes the run's end, which gives the usage a time and no day.
    const ended = { lastUsedAt: END };
    const notSplit = { lines: [], missing: [{ model: "a", why: "not_split" as const }] };
    expect(read(costs.unsplit)).toEqual([[whole("a", ended)], notSplit]);
    expect(read(costs.flat)).toEqual([[whole("a", ended)], notSplit]);
    expect(read(costs.bad)).toEqual([[whole("a", ended)], notSplit]);
    expect(read(costs.flatSplit)).toEqual([[whole("a", { ...ended, firstUsedAt: part().firstUsedAt, parts: [part()] })], amountOf([whole("a", { parts: [part()] })], after.prices.pricesOf(["a"], "anthropic"), "anthropic")]);
    expect(read(costs.nameless)).toEqual([[whole("unknown", ended)], { lines: [], missing: [{ model: "unknown", why: "not_split" }] }]);
    for (const owner of [costs.empty, costs.none]) expect(read(owner)).toEqual([null, null]);
    expect([costs.unsplit, costs.flatSplit].map((owner) => totalsOf(after, owner))).toEqual([["unsplit"], ["split"]]);
  });

  test("an unsplit total with a first time still names no day", () => {
    const s = (store = openTestStore());
    const cost = [whole("a", { firstUsedAt: at("10:00:00"), lastUsedAt: at("11:00:00") })];
    const owner = run(s, cost);
    const after = upgraded();
    expect(after.modelRequests.usageOf(owner)).toEqual(cost);
    expect(after.modelRequests.amountOf(owner)).toEqual({ lines: [], missing: [{ model: "a", why: "not_split" }] });
  });

  test("have the same ids and rows when the step runs again, and leave each run, session and event as it was, with no cost or amount", () => {
    const s = (store = openTestStore());
    const planner = session(s, "s", split);
    run(s, split, planner);
    const rows = () => peek((db) => ["model_requests", "usage_groups", "request_sources"].map((table) => db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all()));
    const held = () => peek((db) => ["runs", "sessions", "events"].map((table) => db.query(`SELECT * FROM ${table} ORDER BY id`).all()));
    const before = held();
    upgraded();
    const first = rows();
    expect(first[0]).toHaveLength(8);
    upgraded();
    expect(rows()).toEqual(first);
    expect(held()).toEqual(before);
    for (const table of ["runs", "sessions"]) expect(peek((db) => db.query(`SELECT name FROM pragma_table_info('${table}') WHERE name IN ('cost', 'amount')`).all())).toEqual([]);
  });

  test("are left alone by a rebuild from older events, whose cost, amount and usage_delta it leaves out", () => {
    const s = (store = openTestStore());
    const planner = session(s, "s", split);
    const worker = run(s, split, planner);
    upgraded();
    const old = JSON.stringify({ cost: split, amount: { lines: [], missing: [] }, usage_delta: split });
    for (const { of, id } of [planner, worker]) {
      raw(`INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_source, at) VALUES ('${newId()}', '${of}', '${id}', 'updated', '${old}', 'tmb', 'lifecycle', '${END}')`);
    }
    const usage = () => [planner, worker].map((owner) => store!.modelRequests.usageOf(owner));
    const before = usage();
    store!.rebuildProjections();
    expect(usage()).toEqual(before);
    expect(before.map((cost) => cost!.length)).toEqual([2, 2]);
  });

  test("of a run still open end at its last known activity, an amount tmb priced again being none", () => {
    const s = (store = openTestStore());
    const owner = run(s, [whole("a")]);
    raw(`UPDATE runs SET ended_at = NULL WHERE id = '${owner.id}'`);
    const last = peek((db) => (db.query("SELECT max(at) AS at FROM events WHERE record_id = ?").get(owner.id) as { at: string }).at);
    raw(`INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_source, at) VALUES ('7ZZZZZZZZZZZZZZZZZZZZZZZZZ', 'run', '${owner.id}', 'updated', '{"amount":null}', 'tmb', 'lifecycle', '2099-01-01T00:00:00.000Z')`);
    expect(upgraded().modelRequests.requestsOf(owner)[0]!.last).toBe(last);
  });
});

describe("a session's total", () => {
  const cost = [whole("a", { lastUsedAt: at("11:00:00") })];

  test("is carried over only with tmb work in its conversation, and the rest is counted", () => {
    const s = (store = openTestStore());
    const names = ["idle", "idle too", "task", "run", "issue", "changed issue", "note", "feature", "sender", "receiver", "claimer", "sibling", "worked"];
    const by = Object.fromEntries(names.map((name) => [name, session(s, name, cost)])) as Record<string, UsageOwner>;
    const issueId = s.createIssue(HUMAN, { title: "Goal" });
    s.appendTask(actorIn(by.task!), { issueId, title: "Work" });
    run(s, null, by.run);
    s.createIssue(actorIn(by.issue!), { title: "Found" });
    s.updateIssue(actorIn(by["changed issue"]!), issueId, { title: "Goal, clearer" });
    s.appendComment(actorIn(by.note!), { issueId, kind: "note", body: "Seen" });
    s.createFeature(actorIn(by.feature!), { name: "feat/x", baseBranch: "main", baseCommit: "a".repeat(40) });
    s.messages.create(actorIn(by.sender!), { kind: "request", fromSession: by.sender!.id, toSession: by.receiver!.id, body: "Please" });
    s.messages.create(HUMAN, { kind: "notice", fromSession: null, body: "To all" });
    raw(`UPDATE messages SET held_by = '${by.claimer!.id}' WHERE kind = 'request'`);
    s.createIssue(actorIn(by.worked!), { title: "Other" });
    raw(`UPDATE sessions SET conversation_id = (SELECT conversation_id FROM sessions WHERE id = '${by.worked!.id}') WHERE id = '${by.sibling!.id}'`);

    const after = upgraded();
    const carried = names.filter((name) => after.modelRequests.usageOf(by[name]!) !== null);
    expect(carried).toEqual(names.slice(2));
    expect(names.filter((name) => after.sessionWork.hasTmbWork(by[name]!.id))).toEqual(carried);
    expect(after.modelRequests.leftOut()).toEqual({ sessions: 2, tokens: 230 });
  });

  test("with none left out reads as none", () => {
    store = openTestStore();
    expect(store.modelRequests.leftOut()).toEqual({ sessions: 0, tokens: 0 });
  });

  test("that its claimed run holds too is carried once, on the run", () => {
    const s = (store = openTestStore());
    s.openSession({ host: "claude-code", hostSessionId: "w", role: "worker" });
    const worker: UsageOwner = { of: "session", id: idOf("w") };
    storeCost(worker, cost);
    const claimed = run(s, cost, worker);
    raw(`INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_source, at) VALUES ('7ZZZZZZZZZZZZZZZZZZZZZZZZZ', 'run', '${claimed.id}', 'updated', '{"host_agent_id":"w","bound_at_start":true}', 'tmb', 'lifecycle', '${END}')`);
    const after = upgraded();
    expect([after.modelRequests.usageOf(claimed), after.modelRequests.usageOf(worker)]).toEqual([cost, null]);
    expect(after.modelRequests.leftOut().sessions).toBe(0);
  });
});

describe("a later reading of an owner with a total", () => {
  const request = (id: string, time: string, over: Partial<NewModelRequest["request"]> & { model?: string; last?: string } = {}): NewModelRequest => {
    const { model = "a", last = time, ...tokens } = over;
    return { id, model, last: at(last), request: { ...part({ firstUsedAt: at(time) }), ...tokens } };
  };
  const counted = [request("m1", "10:00:00"), request("m2", "10:10:00", { outputTokens: 50 }), request("m3", "10:20:00", { model: "b", last: "10:30:00" })];
  const later = request("m4", "10:40:00");
  const total = usageOf(counted)!;
  const ids = (s: Store, owner: UsageOwner) => s.modelRequests.requestsOf(owner).map(({ id, total: mark }) => mark ?? id).sort();

  for (const kind of ["run", "session"] as const) {
    test(`that adds up to a ${kind}'s total takes its place, and read again changes nothing`, () => {
      const s = (store = openTestStore());
      const owner = kind === "run" ? run(s, total) : session(s, "s", total);
      if (kind === "session") s.createIssue(actorIn(owner), { title: "Work" });
      const after = upgraded();
      expect(ids(after, owner)).toEqual(["split", "split"]);
      for (let i = 0; i < 2; i += 1) {
        after.modelRequests.record(owner, CLAUDE, [...counted, later]);
        expect(ids(after, owner)).toEqual(["m1", "m2", "m3", "m4"]);
        expect(after.modelRequests.usageOf(owner)).toEqual(usageOf([...counted, later]));
      }
      expect(peek((db) => db.query("SELECT 1 FROM usage_groups WHERE id NOT IN (SELECT group_id FROM model_requests)").all())).toEqual([]);
    });
  }

  test("that does not add up leaves the total and adds only what began after its last time", () => {
    const s = (store = openTestStore());
    const readings: Record<string, NewModelRequest[]> = {
      "one is gone": counted.slice(1),
      "one is more": [...counted, request("m0", "10:05:00")],
      "another model": [counted[0]!, counted[1]!, { ...counted[2]!, model: "c" }],
      "another count, the same sum": [request("m1", "10:00:00", { inputTokens: 11, outputTokens: 4 }), ...counted.slice(1)],
      "one under way at the last time": [counted[0]!, counted[1]!, request("m3", "10:20:00", { model: "b", last: "10:35:00", outputTokens: 9 })],
      "one with no time": [...counted, { ...counted[0]!, id: "m9", last: null, request: { ...counted[0]!.request, firstUsedAt: null } }],
      "none of the counted ones": [],
    };
    const owners = Object.keys(readings).map(() => run(s, total));
    const after = upgraded();
    for (const [i, [why, reading]] of Object.entries(readings).entries()) {
      for (let twice = 0; twice < 2; twice += 1) {
        // Each run's requests have their own ids, as one id is held once in the record.
        after.modelRequests.record(owners[i]!, CLAUDE, [...reading, later].map((each) => ({ ...each, id: `${i}-${each.id}` })));
        expect(ids(after, owners[i]!), why).toEqual([`${i}-m4`, "split", "split"]);
      }
      expect(after.modelRequests.usageOf(owners[i]!), why).toEqual(usageOf([...counted, later]));
    }
  });

  test("keeps a model with an unsplit total not split until a reading proves it", () => {
    const s = (store = openTestStore());
    const owner = run(s, total.map(({ parts: _, ...usage }) => usage));
    const after = upgraded();
    after.modelRequests.record(owner, CLAUDE, [later]);
    expect(ids(after, owner)).toEqual(["m4", "unsplit", "unsplit"]);
    expect(after.modelRequests.usageOf(owner)!.map(({ model, outputTokens, parts }) => [model, outputTokens, parts])).toEqual([["a", 60, undefined], ["b", 5, undefined]]);
    after.modelRequests.record(owner, CLAUDE, [...counted, later]);
    expect(after.modelRequests.usageOf(owner)).toEqual(usageOf([...counted, later]));
  });

  test("proves it with the tokens its host counts beyond the requests it names, which stay part of the reading", () => {
    const s = (store = openTestStore());
    const owner = run(s, total);
    const after = upgraded();
    const reading = [{ ...counted[0]!, isTotal: true }, ...counted.slice(1)];
    after.modelRequests.record(owner, CLAUDE, reading);
    expect(ids(after, owner)).toEqual(["m2", "m3", "unnamed"]);
    // They are no total carried over, so a request from before their last time is still added.
    const early = request("m0", "09:00:00");
    after.modelRequests.record(owner, CLAUDE, [early, ...reading]);
    expect(after.modelRequests.usageOf(owner)).toEqual(usageOf([early, ...counted]));
  });

  test("counts a request read twice once", () => {
    const s = (store = openTestStore());
    const owner = run(s, total);
    const after = upgraded();
    after.modelRequests.record(owner, CLAUDE, [request("m2", "10:10:00", { outputTokens: 1 }), ...counted]);
    expect(after.modelRequests.usageOf(owner)).toEqual(total);
    expect(ids(after, owner)).toEqual(["m1", "m2", "m3"]);
  });

  test("that is refused leaves the total", () => {
    const s = (store = openTestStore());
    const owner = run(s, total);
    const after = upgraded();
    expect(() => after.modelRequests.record(owner, CLAUDE, [...counted, { ...later, request: { ...later.request, cacheWriteTokens: 1, cacheWrites: { "1d": 1 } } }])).toThrow("lifetime");
    expect(ids(after, owner)).toEqual(["split", "split"]);
  });

  test("in any order and in any pieces never counts a token twice", () => {
    const s = (store = openTestStore());
    const cases = Array.from({ length: 40 }, (_, seed) => {
      const random = randomFrom(seed + 1);
      const all = Array.from({ length: 12 }, (__, i) => request(`${seed}-${i}`, `10:${String(i * 4).padStart(2, "0")}:00`, { model: random() < 0.5 ? "a" : "b", outputTokens: 1 + Math.floor(random() * 90) }));
      const before = 1 + Math.floor(random() * 11);
      return { random, all, owner: run(s, usageOf(all.slice(0, before))) };
    });
    const after = upgraded();
    for (const { random, all, owner } of cases) {
      for (let i = 0; i < 6; i += 1) after.modelRequests.record(owner, CLAUDE, all.filter(() => random() < 0.7).sort(() => random() - 0.5));
      const sum = (usage: ModelUsage[]) => usage.reduce((tokens, { outputTokens }) => tokens + outputTokens, 0);
      expect(sum(after.modelRequests.usageOf(owner)!)).toBeLessThanOrEqual(sum(usageOf(all)!));
      after.modelRequests.record(owner, CLAUDE, all);
      expect(after.modelRequests.usageOf(owner)).toEqual(usageOf(all));
      expect(totalsOf(after, owner)).not.toContain("split");
    }
  });
});

test("the upgrade leaves the cost alone of a host's report and drops the columns nothing read, and a rebuild agrees", () => {
  const s = (store = openTestStore());
  const report = { hostSessionId: "h", models: ["a"], turns: 2, events: { init: { count: 1, kept: [{}] } }, exitCode: 0 };
  const cost = { vendorReportedCost: { amount: 0.5, currency: "USD" } };
  const [costed, costless, none] = [run(s, null), run(s, null), run(s, null)];
  // The events of an older tmb hold the whole report; the rows below hold it too until the upgrade.
  const reports: [UsageOwner, object][] = [[costed, { ...report, ...cost }], [costless, { ...report, vendorReportedCost: null }]];
  for (const [{ id }, held] of reports) {
    s["log"].update(WORKER, "run", id, { host_report: held });
    raw(`UPDATE runs SET host_report = '${JSON.stringify(held)}' WHERE id = '${id}'`);
  }
  const after = upgraded();
  const held = () => peek((db) => db.query("SELECT id, host_report FROM runs").all() as { id: string; host_report: string | null }[]).map(({ id, host_report }) => [id, host_report]);
  const expected = [[costed.id, JSON.stringify(cost)], [costless.id, null], [none.id, null]];
  expect(Object.fromEntries(held())).toEqual(Object.fromEntries(expected));
  const columns = (table: string) => peek((db) => (db.query("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[]).map(({ name }) => name));
  expect(columns("runs")).not.toContain("extension_id");
  for (const column of ["created_by", "updated_at"]) expect(columns("sessions")).not.toContain(column);
  after.rebuildProjections();
  expect(Object.fromEntries(held())).toEqual(Object.fromEntries(expected));
});
