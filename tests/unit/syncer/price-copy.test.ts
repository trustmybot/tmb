// The price copy: one read of the published file into the record, and its start at most once a day. The
// file comes from a stand-in fetch and every process is a stand-in: no network, no detached process.
import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type PriceCopyState } from "../../../src/engine/index.ts";
import { copyPrices, startPriceCopy } from "../../../src/syncer/index.ts";
import { forgetAmounts, totals } from "../../lib/older-usage.ts";
import { openSplitSession, price, priceFetch, splitUsage } from "../../lib/prices.ts";
import { dir, eventCount, setUpEachTest, withStore, dbPath } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const T0 = new Date("2026-12-22T10:00:00.000Z");
const HOUR = 60 * 60_000;
const before = (ms: number): string => new Date(T0.getTime() - ms).toISOString();
const now = () => T0;
const useModel = (): void => withStore((store) => openSplitSession(store, "a"));
/** An ended run that used these input tokens of model `a`, not split. */
const olderRun = (inputTokens: number): string =>
  withStore((store) => store.appendRun({ kind: "tmb", source: "lifecycle" }, { role: "worker", startedAt: "2026-12-21T09:00:00.000Z", endedAt: "2026-12-21T11:00:00.000Z", cost: [totals("a", inputTokens)] }));
const state = (): PriceCopyState => withStore((store) => store.prices.copyState());
const setState = (over: Partial<PriceCopyState>): void => withStore((store) => store.prices.setCopyState({ readAt: null, triedAt: null, failure: null, ...over }));
const amounts = (): (number | null)[] => withStore((store) => store.prices.pricesOf(["a"]).map((row) => row.amount));

describe("copyPrices", () => {
  test("stores what is new and notes the time, clearing an earlier failure", async () => {
    useModel();
    setState({ triedAt: before(HOUR), failure: "down" });
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price(), price({ model: "unused" })] }) })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 0 });
    expect(amounts()).toEqual([3]);
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: null });
  });

  test("a file that cannot be read changes no price, keeps the last good read and notes why", async () => {
    useModel();
    await copyPrices(dir, { now: () => new Date(before(HOUR)), fetch: priceFetch({ prices: [price()] }) });
    const broken = priceFetch({ prices: [price({ amount: 9 }), price({ amount: "free" })] });
    const why = expect.stringContaining("prices[1] has no valid amount");
    expect(await copyPrices(dir, { now, fetch: broken })).toEqual({ ok: false, why });
    expect(amounts()).toEqual([3]);
    expect(state()).toEqual({ readAt: before(HOUR), triedAt: T0.toISOString(), failure: why });
  });

  test("splits older usage before the file is read, so its model's prices come in, and searches for each once", async () => {
    const [found, lost] = [olderRun(5), olderRun(6)];
    forgetAmounts(dbPath());
    let searches = 0;
    const splitsOf = () => {
      searches += 1;
      // Another writer is free while the transcripts are read.
      withStore((store) => store.createIssue({ kind: "human" }, { title: "Written meanwhile" }));
      return new Map([[found, [splitUsage("a")]]]);
    };
    const fetch = priceFetch({ prices: [price()] });
    expect(await copyPrices(dir, { now, fetch, splitsOf })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 1 });
    withStore((store) => {
      expect(store.getRun(found)).toMatchObject({ cost: [splitUsage("a")], amount: { lines: [{ model: "a", day: "2026-12-21" }], missing: [] } });
      expect(store.getRun(lost)).toMatchObject({ cost: [totals("a", 6)], amount: { lines: [], missing: [{ model: "a", why: "not_split" }] } });
    });
    const events = eventCount();
    expect(await copyPrices(dir, { now, fetch, splitsOf })).toEqual({ ok: true, added: { rows: 0, days: 0 }, split: 0 });
    expect({ searches, events: eventCount() }).toEqual({ searches: 1, events });
  });

  test("a search that breaks is noted, the prices are still copied, and the next copy searches again", async () => {
    useModel();
    const run = olderRun(5);
    forgetAmounts(dbPath());
    const why = "could not split the older usage: broken";
    const breaks = () => {
      throw new Error("broken");
    };
    const fetch = priceFetch({ prices: [price()] });
    expect(await copyPrices(dir, { now, fetch, splitsOf: breaks })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 0, splitFailure: why });
    expect(amounts()).toEqual([3]);
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: why });

    expect(await copyPrices(dir, { now, fetch, splitsOf: () => new Map([[run, [splitUsage("a")]]]) })).toEqual({ ok: true, added: { rows: 0, days: 0 }, split: 1 });
    expect(state().failure).toBeNull();
  });

  test("a split that cannot be written still lets the prices in, with the splits written before it counted", async () => {
    useModel();
    const runs = Array.from({ length: 51 }, () => olderRun(5));
    forgetAmounts(dbPath());
    // The search's order is the record's own, so the fault is on whichever comes after the first transaction's 50.
    const last = withStore((store) => store.prices.unsplitUsages().at(-1)!.id);
    const db = new Database(dbPath());
    db.run(`CREATE TRIGGER broken BEFORE UPDATE ON runs WHEN OLD.id = '${last}' BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`);
    db.close();
    const splitsOf = () => new Map(runs.map((id) => [id, [splitUsage("a")]]));
    const splitFailure = "could not split the older usage: disk trouble";
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price()] }), splitsOf })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 50, splitFailure });
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: splitFailure });
  });

  test("when the search breaks and the file cannot be read either, the file's reason is noted", async () => {
    olderRun(5);
    forgetAmounts(dbPath());
    const splitsOf = () => {
      throw new Error("broken");
    };
    const why = expect.stringContaining("could not read the price file");
    expect(await copyPrices(dir, { now, fetch: priceFetch(null), splitsOf })).toEqual({ ok: false, why });
    expect(state()).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: why });
  });

  test("holds no lock on the record while the file is read", async () => {
    useModel();
    const answer = priceFetch({ prices: [price()] });
    const whileRead = (async (...args: Parameters<typeof fetch>) => {
      withStore((store) => store.createIssue({ kind: "human" }, { title: "Written meanwhile" }));
      return answer(...args);
    }) as unknown as typeof fetch;
    expect(await copyPrices(dir, { now, fetch: whileRead })).toMatchObject({ ok: true });
    expect(withStore((store) => store.listIssues().map((issue) => issue.title))).toEqual(["Written meanwhile"]);
  });

  test("a project with no record reads nothing and gets none", async () => {
    rmSync(path.dirname(dbPath()), { recursive: true, force: true });
    const never = (() => {
      throw new Error("the file was read");
    }) as unknown as typeof fetch;
    expect(await copyPrices(dir, { fetch: never })).toEqual({ ok: false, why: expect.stringContaining("no tmb database") });
    expect(existsSync(dbPath())).toBe(false);
  });
});

describe("startPriceCopy", () => {
  /** Starts a copy with a stand-in process that answers `pid`; returns whether it started, and each command spawned. */
  function start(pid: number | null = 7, onSpawn: () => void = () => undefined) {
    const spawned: { command: readonly string[]; cwd: string }[] = [];
    const started = startPriceCopy(dir, {
      command: ["/bin/tmb"],
      now,
      spawn: (command, { cwd }) => {
        onSpawn();
        spawned.push({ command, cwd });
        return pid;
      },
    });
    return { started, spawned };
  }

  test("starts one copy with the build's own command, the try noted before the start, and a second start finds it", () => {
    useModel();
    let atSpawn: PriceCopyState | undefined;
    const first = start(7, () => {
      atSpawn = state();
    });
    expect(first).toEqual({ started: true, spawned: [{ command: ["/bin/tmb", "sync", "prices"], cwd: dir }] });
    expect(atSpawn).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: null });
    expect(start()).toEqual({ started: false, spawned: [] });
  });

  test("starts only once the last read is over 24 hours old and the last try over 1 hour old", () => {
    useModel();
    const cases: [Partial<PriceCopyState>, boolean][] = [
      [{ readAt: before(24 * HOUR), triedAt: before(24 * HOUR) }, false],
      [{ readAt: before(24 * HOUR + 1), triedAt: before(24 * HOUR + 1) }, true],
      [{ readAt: before(48 * HOUR), triedAt: before(HOUR), failure: "down" }, false],
      [{ readAt: before(48 * HOUR), triedAt: before(HOUR + 1), failure: "down" }, true],
      [{ triedAt: before(HOUR), failure: "down" }, false],
      [{ triedAt: before(HOUR + 1), failure: "down" }, true],
    ];
    for (const [held, starts] of cases) {
      setState(held);
      expect({ held, started: start().started }).toEqual({ held, started: starts });
    }
  });

  test("starts nothing when no model was used with split usage, or the project has no record", () => {
    expect(start()).toEqual({ started: false, spawned: [] });
    expect(state().triedAt).toBeNull();
    rmSync(path.dirname(dbPath()), { recursive: true, force: true });
    expect(start()).toEqual({ started: false, spawned: [] });
  });

  test("starts when nothing is split yet but a run waits for its split, and not once it was searched for", async () => {
    olderRun(5);
    forgetAmounts(dbPath());
    expect(start().started).toBe(true);
    setState({});
    await copyPrices(dir, { now, fetch: priceFetch(null), splitsOf: () => new Map() });
    setState({});
    expect(start().started).toBe(false);
  });

  test("a process that does not start never throws, and is noted as the failure", () => {
    useModel();
    expect(start(null).started).toBe(false);
    expect(state().failure).toBe("could not start /bin/tmb sync prices: it gave no pid");
    setState({});
    const explode = () => {
      throw new Error("spawn exploded");
    };
    expect(start(7, explode).started).toBe(false);
    expect(state()).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: "could not start /bin/tmb sync prices: spawn exploded" });
  });
});
