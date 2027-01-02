// How tmb keeps the limit of a run on OpenRouter by its real cost, on a clock the test moves and with a stand-in for OpenRouter.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { HostRunReader, SessionLook, SessionRequest } from "../../../src/adapters/index.ts";
import { LAST_LOOKUPS_MS, RealCost } from "../../../src/cli/commands/openrouter-run.ts";
import { PaidRun, type PaidStop } from "../../../src/cli/commands/paid-run.ts";
import type { HostRunReading, LocalServerFetch } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const MODEL = "z-ai/glm-5-20261201";
const ENDED = { report: { error: null } } as unknown as HostRunReading;

/** The request OpenRouter knows as `id` and the record holds by another id, its answer ended. */
const ended = (id: string): SessionRequest => ({ id: `held-${id}`, providerRequestId: id, isEnded: true });
const streaming = (id: string): SessionRequest => ({ ...ended(id), isEnded: false });

/** What the stand-in says of a request: its real cost, null for a report that names none, or the status it answers with. */
type Said = { usd: number | null } | { status: number };

/** A run on Codex's provider `p`, or on Claude Code, which names none; each `after` lets time pass, shows what the host's file then holds and ticks. */
function runOf(says: (id: string, now: number) => Said | Promise<Said>, { provider = "p", since }: { provider?: string | null; since?: string } = {}) {
  let now = 0;
  let look: SessionLook = null;
  const asked: string[] = [];
  const watches: unknown[][] = [];
  const fetch: LocalServerFetch = async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/endpoints")) return Response.json({ data: { endpoints: [{ provider_name: "Morph", tag: "morph/fp8", quantization: "fp8" }] } });
    const id = searchParams.get("id")!;
    asked.push(id);
    const said = await says(id, now);
    return "status" in said ? new Response(null, { status: said.status }) : Response.json({ data: { model: MODEL, provider_name: "Morph", total_cost: said.usd } });
  };
  const clock = { now: () => now, wait: async (ms: number) => ((now += ms), await Bun.sleep(0)) };
  const realCost = new RealCost("made-up", { fetch, ...clock });
  const requests = (...args: unknown[]) => (watches.push(args), () => look);
  const rule = { variable: "A", hostVariable: "A", vendorVariable: "B", vendor: "OpenRouter", requests };
  const reader = { hostSessionId: () => "one" } as unknown as HostRunReader;
  const run = new PaidRun({ projectDir: "/none", host: "Host", rule, maxUsd: 5, ...(provider === null ? {} : { paidProvider: "p" }), reader, realCost, now: clock.now, ...(since === undefined ? {} : { since }) });
  const after = async (ms: number, requests?: (string | SessionRequest)[]) => {
    now += ms;
    look = requests === undefined ? "unchanged" : { provider, cost: null, requests: requests.map((request) => (typeof request === "string" ? ended(request) : request)) };
    const stop = run.onTick();
    await Bun.sleep(1);
    return stop;
  };
  return { run, realCost, after, asked, watches, clock };
}

test.each(["p", null])("ends the run once its requests' real cost reaches the limit, on a host that names the provider %p", async (provider) => {
  const { run, after, asked, realCost } = runOf(() => ({ usd: 2.5 }), { provider });
  expect(await after(0, ["gen-1"])).toBeUndefined();
  expect(await after(SECOND)).toBeUndefined();
  expect(await after(SECOND, ["gen-1", "gen-2"])).toBeUndefined();
  const stop = await after(SECOND);
  expect(stop).toEqual({ cause: "max_budget", detail: "the run reached its limit of $5: its requests really cost $5, by OpenRouter's reports, and tmb ended it" });
  await run.settle();
  expect(run.atEnd(143, ENDED)).toEqual(stop);
  expect(asked).toEqual(["gen-1", "gen-2"]);
  expect(realCost.reports).toMatchObject(["gen-1", "gen-2"].map((id) => ({ requestId: `held-${id}`, providerRequestId: id, quantization: "fp8" })));
});

test("counts at its end what was still being looked up when the limit was reached", async () => {
  const { run, after } = runOf((id, now) => (id === "late" && now < 3 * SECOND ? { status: 404 } : { usd: 5 }));
  await after(0, ["gen-1", "late"]);
  expect(await after(SECOND)).toMatchObject({ cause: "max_budget" });
  await run.settle();
  expect(run.atEnd(143, ENDED)?.detail).toContain("really cost $10,");
});

test("asks again for a report that is late, and never for one it found", async () => {
  const { run, after, asked, realCost } = runOf((_id, now) => (now < 5 * SECOND ? { status: 404 } : { usd: 1 }));
  await after(0, ["gen-1"]);
  for (let second = 0; second < 30; second += 1) expect(await after(SECOND)).toBeUndefined();
  expect(asked).toEqual(["gen-1", "gen-1", "gen-1"]);
  await run.settle();
  expect(asked).toHaveLength(3);
  expect(realCost).toMatchObject({ usd: 1, missing: 0 });
  expect(run.atEnd(0, ENDED)).toBeUndefined();
});

test("looks up a few at a time, and a lookup that hangs holds up neither the run nor its end for long", async () => {
  const { run, after, asked, realCost, clock } = runOf(() => new Promise<Said>(() => {}));
  const ids = Array.from({ length: 10 }, (_, n) => `gen-${n}`);
  expect(await after(0, ids)).toBeUndefined();
  expect(await after(SECOND)).toBeUndefined();
  expect(asked).toHaveLength(4);
  const endedAt = clock.now();
  await run.settle();
  expect(clock.now() - endedAt).toBe(LAST_LOOKUPS_MS);
  expect(realCost).toMatchObject({ missing: 10, requests: 10 });
  expect(run.atEnd(0, ENDED)).toBeUndefined();
});

test.each([401, 403])("ends the run when OpenRouter refuses the key with %p", async (status) => {
  const { run, after } = runOf(() => ({ status }));
  await after(0, ["gen-1"]);
  const stop = await after(SECOND);
  expect(stop).toEqual({ cause: "failed", detail: "OpenRouter refused the key in A when tmb looked up the run's requests, so nothing could keep its limit and tmb ended it" });
  await run.settle();
  expect(run.atEnd(143, ENDED)).toEqual(stop);
});

test("a key refused only after the host ended well fails the run too", async () => {
  const { run, after } = runOf((_id, now) => ({ status: now < SECOND ? 404 : 401 }));
  await after(0, ["gen-1"]);
  await run.settle();
  expect(run.atEnd(0, ENDED)).toMatchObject({ cause: "failed", detail: expect.stringContaining("OpenRouter refused the key in A") });
});

const BLIND: PaidStop = { cause: "failed", detail: "OpenRouter gave no report of the run's answers in time, so nothing could keep its limit and tmb ended it" };
const missing = (status: number) => (id: string) => (id === "found" ? { usd: 1 } : { status });

test.each([[404, []], [500, []], [404, ["found"]], [500, ["found"]]])("ends the run when two ended answers wait a minute, each asked for with %p, after the reports of %p", async (status, found) => {
  const { after } = runOf(missing(status));
  await after(10 * MINUTE, found);
  await after(SECOND, [...found, "gen-1"]);
  await after(30 * SECOND, [...found, "gen-1", "gen-2"]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test.each([[[]], [["found"]]])("a single ended answer with no report never ends the run, after the reports of %p", async (found) => {
  const { after } = runOf(missing(404));
  await after(10 * MINUTE, found);
  await after(SECOND, [...found, "gen-1"]);
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
});

test.each([[["lost-1"]], [["lost-1", "lost-2"]]])("goes on through an hour's command once an answer newer than %p has its report, and still asks for theirs", async (lost) => {
  const { after, asked, realCost } = runOf(missing(404));
  await after(0, lost);
  await after(30 * SECOND, [...lost, "found"]);
  const before = asked.length;
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
  expect(asked.slice(before)).toEqual(expect.arrayContaining(lost));
  expect(realCost).toMatchObject({ missing: lost.length, requests: lost.length + 1 });
});

test("lost answers do not count towards the two that end the run", async () => {
  const { after } = runOf(missing(404));
  await after(0, ["lost-1", "lost-2"]);
  await after(SECOND, ["lost-1", "lost-2", "found"]);
  await after(SECOND, ["lost-1", "lost-2", "found", "gen-1"]);
  expect(await after(10 * MINUTE)).toBeUndefined();
  await after(0, ["lost-1", "lost-2", "found", "gen-1", "gen-2"]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test("reports that name no cost are kept and not asked for again, and end the run as answers with no report do", async () => {
  const { after, asked, realCost } = runOf((id) => ({ usd: id === "found" ? 1 : null }));
  await after(0, ["found"]);
  await after(SECOND, ["found", "gen-1"]);
  expect(await after(10 * MINUTE)).toBeUndefined();
  await after(0, ["found", "gen-1", "gen-2"]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
  expect(asked).toEqual(["found", "gen-1", "gen-2"]);
  expect(realCost).toMatchObject({ usd: 1, requests: 3, missing: 2, reports: [{ costUsd: 1 }, { costUsd: null }, { costUsd: null }] });
});

test("counts a request with no report and one whose report names no cost alike as missing its cost", async () => {
  const { run, after, realCost } = runOf((id) => (id === "lost" ? { status: 404 } : { usd: id === "found" ? 1 : null }));
  await after(0, ["found", "lost", "uncosted"]);
  await run.settle();
  expect(realCost).toMatchObject({ usd: 1, requests: 3, missing: 2 });
});

test("a late report of an older answer gives the newer ones no more time", async () => {
  const { after, realCost } = runOf((id, now) => (id === "late" && now >= 50 * SECOND ? { usd: 1 } : { status: 404 }));
  await after(0, ["late"]);
  await after(SECOND, ["late", "gen-1", "gen-2"]);
  await after(50 * SECOND);
  expect(realCost.reports).toHaveLength(1);
  expect(await after(10 * SECOND - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test("a subagent's answers are newer or older by when they ended, wherever the host's files list them", async () => {
  const { after } = runOf(missing(404));
  const main = ["main-1", "main-2"];
  await after(0, [...main, streaming("found")]);
  await after(SECOND, [...main, "found"]);
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
  await after(0, [...main, "main-3", "found", "sub-1"]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test("a report found of an answer not yet seen to end makes the answers that ended before it older", async () => {
  const { after, realCost } = runOf(missing(404));
  await after(0, ["gen-1", "gen-2"]);
  await after(SECOND, ["gen-1", "gen-2", streaming("found")]);
  expect(realCost.reports).toHaveLength(1);
  expect(await after(10 * MINUTE)).toBeUndefined();
});

test("an answer that is still streaming never counts as waiting, and does from its end on", async () => {
  const { after, asked } = runOf(() => ({ status: 404 }));
  await after(0, [streaming("gen-1"), streaming("gen-2")]);
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
  const before = asked.length;
  await after(SECOND, ["gen-1", streaming("gen-2")]);
  expect(asked.slice(before)).toContain("gen-1");
  expect(await after(MINUTE)).toBeUndefined();
  await after(0, ["gen-1", "gen-2"]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test("an answer with no generation id is a request with no report, asked for under no other id", async () => {
  const { run, realCost, after, asked, clock } = runOf(() => ({ usd: 1 }));
  const unnamed: SessionRequest = { id: "held", providerRequestId: null, isEnded: true };
  await after(0, ["gen-1", unnamed]);
  const endedAt = clock.now();
  await run.settle();
  expect(clock.now() - endedAt).toBeLessThan(SECOND);
  expect(asked).toEqual(["gen-1"]);
  expect(realCost).toMatchObject({ requests: 2, missing: 1, usd: 1 });
});

test("answers with no generation id end the run as those with no report do", async () => {
  const { after } = runOf(() => ({ usd: 1 }));
  const unnamed = (id: string): SessionRequest => ({ id, providerRequestId: null, isEnded: true });
  await after(0, ["gen-1"]);
  await after(SECOND, ["gen-1", unnamed("held-a")]);
  expect(await after(10 * MINUTE)).toBeUndefined();
  await after(0, ["gen-1", unnamed("held-a"), unnamed("held-b")]);
  expect(await after(MINUTE - 1)).toBeUndefined();
  expect(await after(1)).toEqual(BLIND);
});

test("a command that runs for an hour ends nothing, before the first answer or after it", async () => {
  const { run, after } = runOf(() => ({ usd: 1 }));
  await after(0, []);
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
  await after(0, ["gen-1"]);
  for (let minute = 0; minute < 60; minute += 1) expect(await after(MINUTE)).toBeUndefined();
  await run.settle();
  expect(run.atEnd(0, ENDED)).toBeUndefined();
});

test("ends the run when its session file names another provider", async () => {
  const { after } = runOf(() => ({ usd: 1 }), { provider: "openai" });
  expect(await after(0, ["gen-1"])).toMatchObject({ cause: "failed", detail: 'Host ran on the provider "openai" and not on the one that takes the key in A, so the run is stopped' });
});

test("a run that ended well with no answered request proves no use of the key", async () => {
  const { run, after } = runOf(() => ({ usd: 1 }), { provider: null });
  await after(0, []);
  await run.settle();
  expect(run.atEnd(0, ENDED)).toMatchObject({ cause: "failed", detail: expect.stringContaining("nothing shows that it used the key in A") });
});

test("a continued session is watched from this start on alone", async () => {
  const since = "2027-01-01T10:00:00.000Z";
  const { after, watches } = runOf(() => ({ usd: 1 }), { since });
  await after(0, ["gen-2"]);
  expect(watches).toEqual([["one", since]]);
});
