// The price copy: one read of the published file into the record, and its start once a day or for a model used since. The
// file comes from a stand-in fetch and every process is a stand-in: no network, no detached process.
import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type PriceCopyState } from "../../../src/engine/index.ts";
import { copyPrices, startPriceCopy } from "../../../src/syncer/index.ts";
import { forgetAmounts, totals } from "../../lib/older-usage.ts";
import { openSplitSession, price, priceFetch, splitUsage } from "../../lib/prices.ts";
import { dir, eventCount, setUpEachTest, withStore, dbPath } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const T0 = new Date("2026-12-22T10:00:00.000Z");
const HOUR = 60 * 60_000;
const before = (ms: number): string => new Date(T0.getTime() - ms).toISOString();
const now = () => T0;
const useModel = (model = "a"): void => withStore((store) => openSplitSession(store, model));
/** What a copy notes it looked for once these models were used, with no provider named. */
const lookedFor = (...models: string[]) => [{ vendor: null, models }];
/** An ended run that used these input tokens of model `a`, not split. */
const olderRun = (inputTokens: number): string =>
  withStore((store) => store.appendRun({ kind: "tmb", source: "lifecycle" }, { role: "worker", startedAt: "2026-12-21T09:00:00.000Z", endedAt: "2026-12-21T11:00:00.000Z", cost: [totals("a", inputTokens)] }));
const state = (): PriceCopyState => withStore((store) => store.prices.copyState());
const setState = (over: Partial<PriceCopyState>): void => withStore((store) => store.prices.setCopyState({ readAt: null, triedAt: null, failure: null, lookedFor: [], dueFor: [], ...over }));
const amounts = (): (number | null)[] => withStore((store) => store.prices.pricesOf(["a"]).map((row) => row.amount));

describe("copyPrices", () => {
  test("stores what is new and notes the time, clearing an earlier failure", async () => {
    useModel();
    setState({ triedAt: before(HOUR), failure: "down" });
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price(), price({ model: "unused" })] }) })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 0 });
    expect(amounts()).toEqual([3]);
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: null, lookedFor: lookedFor("a"), dueFor: [] });
  });

  test("looks for a model a start needs though nothing used it, until its price is held", async () => {
    withStore((store) => (store.prices.want("anthropic", "a"), store.prices.want("anthropic", "a")));
    const wanted = [{ provider: "anthropic", models: ["a"] }];
    expect(await copyPrices(dir, { now, fetch: priceFetch(null) })).toMatchObject({ ok: false });
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price({ model: "b" })] }) })).toMatchObject({ ok: true, added: { rows: 0 } });
    expect(state().wanted).toEqual(wanted);
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price()] }) })).toMatchObject({ ok: true, added: { rows: 1 } });
    expect(amounts()).toEqual([3]);
    expect(state().wanted).toBeUndefined();
  });

  test("a file that cannot be read changes no price, keeps the last good read and notes why", async () => {
    useModel();
    await copyPrices(dir, { now: () => new Date(before(HOUR)), fetch: priceFetch({ prices: [price()] }) });
    const broken = priceFetch({ prices: [price({ amount: 9 }), price({ amount: "free" })] });
    const why = expect.stringContaining("prices[1] has no valid amount");
    expect(await copyPrices(dir, { now, fetch: broken })).toEqual({ ok: false, why });
    expect(amounts()).toEqual([3]);
    expect(state()).toEqual({ readAt: before(HOUR), triedAt: T0.toISOString(), failure: why, lookedFor: lookedFor("a"), dueFor: [] });
  });

  test("a server error or a lost connection is asked again in the same copy, which stores the prices", async () => {
    useModel();
    const lost = (async () => {
      throw new Error("the connection was closed");
    }) as unknown as typeof fetch;
    const answers = [priceFetch(null), lost, priceFetch(null), priceFetch({ prices: [price()] })];
    const next = ((...args: Parameters<typeof fetch>) => answers.shift()!(...args)) as unknown as typeof fetch;
    expect(await copyPrices(dir, { now, fetch: next, wait: async () => undefined })).toEqual({ ok: true, added: { rows: 1, days: 1 }, split: 0 });
    expect(amounts()).toEqual([3]);
    expect(state()).toMatchObject({ readAt: T0.toISOString(), failure: null });
  });

  test("a copy whose every ask fails ends after four, changes no price and notes the last reason", async () => {
    useModel();
    await copyPrices(dir, { now: () => new Date(before(HOUR)), fetch: priceFetch({ prices: [price()] }) });
    let asks = 0;
    const down = (async () => new Response("down", { status: ++asks < 4 ? 500 : 503 })) as unknown as typeof fetch;
    const why = expect.stringMatching(/: the answer was 503$/);
    expect(await copyPrices(dir, { now, fetch: down, wait: async () => undefined })).toEqual({ ok: false, why });
    expect({ asks, amounts: amounts() }).toEqual({ asks: 4, amounts: [3] });
    expect(state()).toEqual({ readAt: before(HOUR), triedAt: T0.toISOString(), failure: why, lookedFor: lookedFor("a"), dueFor: [] });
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
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: why, lookedFor: lookedFor("a"), dueFor: [] });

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
    expect(state()).toEqual({ readAt: T0.toISOString(), triedAt: T0.toISOString(), failure: splitFailure, lookedFor: lookedFor("a"), dueFor: [] });
  });

  test("when the search breaks and the file cannot be read either, the file's reason is noted", async () => {
    olderRun(5);
    forgetAmounts(dbPath());
    const splitsOf = () => {
      throw new Error("broken");
    };
    const why = expect.stringContaining("could not read the price file");
    expect(await copyPrices(dir, { now, fetch: priceFetch(null), wait: async () => undefined, splitsOf })).toEqual({ ok: false, why });
    expect(state()).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: why, lookedFor: [], dueFor: [] });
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

  test("a model used while the file is read is looked for with it, and one used after is not noted", async () => {
    useModel();
    const answer = priceFetch({ prices: [price(), price({ model: "meanwhile" })] });
    const whileRead = (async (...args: Parameters<typeof fetch>) => {
      useModel("meanwhile");
      return answer(...args);
    }) as unknown as typeof fetch;
    expect(await copyPrices(dir, { now, fetch: whileRead })).toMatchObject({ ok: true, added: { rows: 2 } });
    useModel("after");
    expect(state().lookedFor).toEqual(lookedFor("a", "meanwhile"));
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
    expect(atSpawn).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: null, lookedFor: [], dueFor: [{ provider: null, models: ["a"] }] });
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
    for (const [times, starts] of cases) {
      const held = { ...times, lookedFor: lookedFor("a") };
      setState(held);
      expect({ held, started: start().started }).toEqual({ held, started: starts });
    }
  });

  /** The state after a copy that looked for these models `ms` ago and ended well. */
  const copied = (ms: number, ...models: string[]): Partial<PriceCopyState> => ({ readAt: before(ms), triedAt: before(ms), lookedFor: lookedFor(...models) });
  const MINUTE = 60_000;

  test("a model the last good copy did not look for starts one at once, and starts that come together start one", () => {
    useModel();
    setState(copied(MINUTE, "a"));
    expect(start().started).toBe(false);
    useModel("b");
    expect(start().started).toBe(true);
    expect(state()).toMatchObject({ readAt: before(MINUTE), triedAt: T0.toISOString(), lookedFor: lookedFor("a") });
    expect(start().started).toBe(false);
  });

  /** Whether a copy starts once model `a` is used through `provider`, when a good copy looked for it at these vendors. */
  const startsAt = (provider: string | null, ...vendors: (string | null)[]): boolean => {
    withStore((store) => store.setSessionProvider("claude-code", "used-a", provider));
    setState({ ...copied(MINUTE), lookedFor: vendors.map((vendor) => ({ vendor, models: ["a"] })) });
    return start().started;
  };

  test("a model looked for at one vendor is new at another, by whichever word the host names it", () => {
    useModel();
    expect(startsAt("firstParty", "openai")).toBe(true);
    expect(startsAt("anthropic", "openai", "anthropic")).toBe(false);
    expect(startsAt("firstParty", "anthropic")).toBe(false);
  });

  test("a model looked for with no provider named is not new at its vendor, but at OpenRouter, which spells ids its own way", () => {
    useModel();
    expect(startsAt("anthropic", null)).toBe(false);
    expect(startsAt("openrouter", null)).toBe(true);
    expect(startsAt("openrouter", null, "openrouter")).toBe(false);
  });

  test("a model of a provider that is no vendor of the price list starts none", () => {
    useModel();
    for (const provider of ["local", "tmb_local_1f", "bedrock"]) expect({ provider, started: startsAt(provider) }).toEqual({ provider, started: false });
  });

  test("a copy adds what it looked for to what earlier ones did, so a model that left the record and comes back is not new", async () => {
    useModel();
    setState({ ...copied(MINUTE), lookedFor: [{ vendor: "openai", models: ["left"] }, { vendor: null, models: ["b"] }] });
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price()] }) })).toMatchObject({ ok: true });
    expect(state().lookedFor).toEqual([{ vendor: "openai", models: ["left"] }, { vendor: null, models: ["a", "b"] }]);
    useModel("left");
    withStore((store) => store.setSessionProvider("claude-code", "used-left", "openai"));
    expect(start().started).toBe(false);
  });

  test("a run of a model looked for at another vendor gets a copy at once, and its amount at its own vendor's price", async () => {
    useModel();
    withStore((store) => store.setSessionProvider("claude-code", "used-a", "openai"));
    const listed = [price({ vendor: "openai" }), price({ vendor: "openrouter", model: "maker/a", amount: 4 })];
    expect(await copyPrices(dir, { now: () => new Date(before(MINUTE)), fetch: priceFetch({ prices: listed }) })).toMatchObject({ ok: true, added: { rows: 1 } });
    const run = stoppedRun("openrouter");
    const amount = () => withStore((store) => store.getRun(run)!.amount);
    expect(amount()).toMatchObject({ lines: [], missing: [{ model: "a", why: "no_price" }] });
    expect(start().started).toBe(true);
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: listed }) })).toMatchObject({ ok: true, added: { rows: 1 } });
    expect(amount()).toMatchObject({ lines: [{ model: "a", low: 0.00002, high: 0.00002 }], missing: [] });
  });

  const TMB = { kind: "tmb", source: "lifecycle" } as const;
  /** An ended run that used model `a`, with the provider its host named at its stop. */
  const stoppedRun = (provider: string | null): string =>
    withStore((store) => {
      const run = store.appendRun(TMB, { role: "worker", startedAt: "2026-12-21T09:00:00.000Z", endedAt: "2026-12-21T11:00:00.000Z", cost: [splitUsage("a")] });
      store.runs.setRunProvider(TMB, run, provider);
      return run;
    });
  /** Stores a host's report that names the run's provider, or that a local server served it as `localModel`. */
  const report = (run: string, { provider = null, localModel }: { provider?: string | null; localModel?: string }): void =>
    withStore((store) => {
      const none = { hostSessionId: null, models: [], tokens: [], vendorReportedCost: null, turns: null, durationMs: null, timeToFirstTokenMs: null, stopReason: null, status: null, isError: false, error: null, serviceTier: null, events: {} };
      store.runs.setHostReport(TMB, run, { report: none, answer: null, model: null, provider, usage: null, tools: null, nestedTools: null }, { exitCode: 0, signal: null, wallMs: 1 }, false, localModel);
    });

  /** The provider a run holds at its stop, at each start, what its host's report then says, and how many copies all the starts make. */
  const REPORTED_LATER: Record<string, { atStop: (n: number) => string | null; reported: Parameters<typeof report>[1]; starts: number }> = {
    "a random provider, then local": { atStop: (n) => `tmb_local_${n}`, reported: { localModel: "a" }, starts: 0 },
    "no provider, then local": { atStop: () => null, reported: { localModel: "a" }, starts: 1 },
    "no provider, then local and renamed": { atStop: () => null, reported: { localModel: "renamed" }, starts: 1 },
    "anthropic, then local": { atStop: () => "anthropic", reported: { localModel: "a" }, starts: 1 },
    "anthropic, then local and renamed": { atStop: () => "anthropic", reported: { localModel: "renamed" }, starts: 1 },
    "openrouter, then local and renamed": { atStop: () => "openrouter", reported: { localModel: "renamed" }, starts: 1 },
    "no provider, then anthropic": { atStop: () => null, reported: { provider: "anthropic" }, starts: 1 },
  };
  for (const [name, { atStop, reported, starts }] of Object.entries(REPORTED_LATER)) {
    for (const ends of ["before", "after"] as const) {
      test(`three runs with ${name} start ${starts} in all when the copy ends ${ends} the report`, async () => {
        useModel("old");
        setState(copied(MINUTE, "old"));
        let copies = 0;
        let clock = T0.getTime();
        const startWhenDue = (): boolean => {
          clock += MINUTE;
          const started = startPriceCopy(dir, { command: ["/bin/tmb"], now: () => new Date(clock), spawn: () => 7 });
          if (started) copies += 1;
          return started;
        };
        const copy = async () => {
          clock += MINUTE;
          expect(await copyPrices(dir, { now: () => new Date(clock), fetch: priceFetch({ prices: [price({ model: "old" })] }) })).toMatchObject({ ok: true });
        };
        for (let n = 1; n <= 3; n += 1) {
          const run = stoppedRun(atStop(n));
          const atItsStop = startWhenDue();
          if (atItsStop && ends === "before") await copy();
          report(run, reported);
          const atItsReport = startWhenDue();
          if ((atItsStop && ends === "after") || atItsReport) await copy();
        }
        expect(copies).toBe(starts);
      });
    }
  }

  test("a run whose report names OpenRouter after a copy looked for its model with no provider starts one more, for OpenRouter's spelling, and the next runs none", async () => {
    const copy = () => copyPrices(dir, { now, fetch: priceFetch({ prices: [price({ vendor: "openrouter", model: "maker/a", amount: 4 })] }) });
    const first = stoppedRun(null);
    expect(start().started).toBe(true);
    expect(await copy()).toMatchObject({ ok: true, added: { rows: 0 } });
    report(first, { provider: "openrouter" });
    expect(start().started).toBe(true);
    expect(await copy()).toMatchObject({ ok: true, added: { rows: 1 } });
    expect(withStore((store) => store.getRun(first)!.amount)).toMatchObject({ lines: [{ model: "a" }], missing: [] });
    const next = stoppedRun(null);
    expect(start().started).toBe(false);
    report(next, { provider: "openrouter" });
    expect(start().started).toBe(false);
  });

  test("a copy looks for the models that made it due though the record no longer holds them, and notes them", async () => {
    useModel("old");
    setState(copied(MINUTE, "old"));
    const run = stoppedRun("anthropic");
    expect(start().started).toBe(true);
    expect(state().dueFor).toEqual([{ provider: "anthropic", models: ["a"] }]);
    report(run, { localModel: "renamed" });
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price()] }) })).toMatchObject({ ok: true, added: { rows: 1 } });
    expect(amounts()).toEqual([3]);
    expect(state()).toMatchObject({ lookedFor: [{ vendor: null, models: ["old"] }, { vendor: "anthropic", models: ["a"] }], dueFor: [] });
  });

  test("a failed copy notes none of the models that made it due as looked for, and one still used starts the next after the hour", async () => {
    useModel("old");
    setState(copied(MINUTE, "old"));
    stoppedRun("anthropic");
    expect(start().started).toBe(true);
    expect(await copyPrices(dir, { now, fetch: priceFetch(null), wait: async () => undefined })).toMatchObject({ ok: false });
    expect(state().lookedFor).toEqual(lookedFor("old"));
    const later = (ms: number) => startPriceCopy(dir, { command: ["/bin/tmb"], now: () => new Date(T0.getTime() + ms), spawn: () => 7 });
    expect(later(HOUR)).toBe(false);
    expect(later(HOUR + 1)).toBe(true);
  });

  test("a state that names no models it looked for starts one early copy", () => {
    useModel();
    setState({ readAt: before(MINUTE), triedAt: before(MINUTE) });
    expect(start().started).toBe(true);
  });

  test("a model with no published price starts one early copy, then none within the day", async () => {
    useModel();
    setState(copied(MINUTE, "a"));
    useModel("unpriced");
    expect(start().started).toBe(true);
    expect(await copyPrices(dir, { now, fetch: priceFetch({ prices: [price()] }) })).toMatchObject({ ok: true });
    expect(start().started).toBe(false);
    setState({ ...state(), readAt: before(24 * HOUR), triedAt: before(24 * HOUR) });
    expect(start().started).toBe(false);
  });

  test("a new model waits an hour after a try that failed or has not ended", () => {
    useModel();
    useModel("b");
    const read = { readAt: before(2 * HOUR), lookedFor: lookedFor("a") };
    const cases: [Partial<PriceCopyState>, boolean][] = [
      [{ ...read, triedAt: before(HOUR), failure: "down" }, false],
      [{ ...read, triedAt: before(HOUR) }, false],
      [{ ...read, triedAt: before(HOUR + 1), failure: "down" }, true],
      [{ ...read, triedAt: before(2 * HOUR), failure: "could not split the older usage: broken" }, true],
    ];
    for (const [held, starts] of cases) {
      setState(held);
      expect({ held, started: start().started }).toEqual({ held, started: starts });
    }
  });

  test("takes no write lock when no copy is due", () => {
    useModel();
    setState(copied(MINUTE, "a"));
    const writer = new Database(dbPath());
    try {
      writer.run("BEGIN IMMEDIATE");
      const began = performance.now();
      expect(start().started).toBe(false);
      // A start that asked for the lock would wait for the writer.
      expect(performance.now() - began).toBeLessThan(1_000);
      expect(state()).toMatchObject({ triedAt: before(MINUTE) });
    } finally {
      writer.run("ROLLBACK");
      writer.close();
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
    await copyPrices(dir, { now, fetch: priceFetch(null), wait: async () => undefined, splitsOf: () => new Map() });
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
    expect(state()).toEqual({ readAt: null, triedAt: T0.toISOString(), failure: "could not start /bin/tmb sync prices: spawn exploded", lookedFor: [], dueFor: [{ provider: null, models: ["a"] }] });
  });
});
