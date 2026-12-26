// The published price file, read from a local server: whole into typed rows, or not at all with a reason.
import { createServer } from "node:net";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PRICE_FILE_URL, readPriceFile } from "../../../src/syncer/index.ts";

setDefaultTimeout(30_000);

const TIME = "2026-12-22T07:24:49.049Z";
const MB = 1024 * 1024;

const row = (over: Record<string, unknown> = {}) => ({
  vendor: "anthropic", model: "a", kind: "input", cache_ttl: null, tier: "standard", prompt_over: null, prompt_up_to: null, region: null,
  amount: 3, currency: "USD", valid_from: TIME, valid_from_basis: "first_seen", fetched_at: TIME, source: "https://example.test/prices", ...over,
});
const day = (over: Record<string, unknown> = {}) => ({ date: "2026-12-21", base: "EUR", rates: { USD: 1.0707, JPY: 173 }, fetched_at: TIME, ...over });
const file = (over: Record<string, unknown> = {}) => ({ schema_version: 1, vendors: {}, prices: [row()], exchange_rates: { source: "https://example.test/rates", checked_at: TIME, days: [day()] }, ...over });
const withDays = (...days: unknown[]) => file({ exchange_rates: { source: "x", checked_at: null, days } });

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

/** Serves one answer on this machine, and returns its address. */
function serve(answer: (request: Request) => Response): string {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  return `http://127.0.0.1:${server.port}/prices.json`;
}
const readJson = (body: unknown) => readPriceFile({ url: serve(() => Response.json(body)) });

/** A wait that returns at once and keeps how long it was asked to be. */
function noWait() {
  const waits: number[] = [];
  return { waits, wait: async (ms: number) => void waits.push(ms) };
}

async function whyOf(answer: ReturnType<typeof readPriceFile>): Promise<string> {
  const read = await answer;
  if (read.ok) throw new Error("the file was read");
  expect(read.why).not.toContain("\n");
  return read.why;
}

describe("a whole file", () => {
  test("is read into typed rows and days in the file's order, new names included", async () => {
    const prices = [
      row({ vendor: "new-vendor", model: "z", kind: "cache_write", cache_ttl: "7d", tier: "new-tier", prompt_over: 200_000, region: "mars", currency: "XTS", valid_from_basis: "new-basis" }),
      row({ amount: null, prompt_up_to: 200_000 }),
      row({ amount: 0, valid_from: "2026-12-01T00:00:00Z" }),
    ];
    const days = [day({ date: "2026-12-18", base: "XTS", rates: {} }), day()];
    const typed = { vendor: "anthropic", model: "a", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD", validFrom: TIME, validFromBasis: "first_seen", fetchedAt: TIME, source: "https://example.test/prices" };
    expect(await readJson({ ...withDays(...days), prices })).toEqual({
      ok: true,
      file: {
        prices: [
          { ...typed, vendor: "new-vendor", model: "z", kind: "cache_write", cacheTtl: "7d", tier: "new-tier", promptOver: 200_000, region: "mars", currency: "XTS", validFromBasis: "new-basis" },
          { ...typed, amount: null, promptUpTo: 200_000 },
          { ...typed, amount: 0, validFrom: "2026-12-01T00:00:00Z" },
        ],
        days: [
          { date: "2026-12-18", base: "XTS", rates: {}, fetchedAt: TIME },
          { date: "2026-12-21", base: "EUR", rates: { USD: 1.0707, JPY: 173 }, fetchedAt: TIME },
        ],
      },
    } as Awaited<ReturnType<typeof readPriceFile>>);
  });

  test("with no rows and no days is whole", async () => {
    expect(await readJson({ ...withDays(), prices: [] })).toEqual({ ok: true, file: { prices: [], days: [] } });
  });

  test("that comes at the first ask is asked for once, with a user agent that says only tmb", async () => {
    const asked: [string, string | null][] = [];
    const url = serve((request) => {
      asked.push([request.method, request.headers.get("user-agent")]);
      return Response.json(file());
    });
    expect((await readPriceFile({ url })).ok).toBe(true);
    expect(asked).toEqual([["GET", "tmb"]]);
  });

  test("is asked for at the published address when none is given", async () => {
    const asked: string[] = [];
    const answer = async (url: string | URL | Request) => {
      asked.push(String(url));
      return Response.json(file());
    };
    expect((await readPriceFile({ fetch: answer as unknown as typeof fetch })).ok).toBe(true);
    expect(asked).toEqual([PRICE_FILE_URL]);
  });
});

describe("a server error or a lost connection is asked again", () => {
  /** Answers each ask with the next status, the last one from then on; returns the read, the asks made and the waits between them. */
  async function readAfter(...statuses: number[]) {
    const { waits, wait } = noWait();
    let asks = 0;
    const url = serve(() => Response.json(file(), { status: statuses[Math.min(asks++, statuses.length - 1)] }));
    const read = await readPriceFile({ url, wait });
    return { read, asks, waits };
  }

  test("up to three 5xx in a row, then the file is read", async () => {
    expect(await readAfter(503, 200)).toMatchObject({ read: { ok: true }, asks: 2, waits: [2000] });
    expect(await readAfter(500, 502, 503, 200)).toMatchObject({ read: { ok: true }, asks: 4, waits: [2000, 4000, 8000] });
  });

  test("a connection closed before the answer or in the middle of the body, then the file is read", async () => {
    const body = JSON.stringify(file());
    const head = `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`;
    const answers = ["", head + body.slice(0, 20), head + body];
    const { waits, wait } = noWait();
    const lossy = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () => socket.end(answers.shift() ?? ""));
    });
    await new Promise<void>((resolve) => lossy.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = lossy.address() as { port: number };
      expect(await readPriceFile({ url: `http://127.0.0.1:${port}/prices.json`, wait })).toMatchObject({ ok: true });
      expect({ left: answers, waits }).toEqual({ left: [], waits: [2000, 4000] });
    } finally {
      lossy.close();
    }
  });

  test("four times at most, and the last ask's reason is the one given", async () => {
    const { read, asks, waits } = await readAfter(500, 500, 500, 503);
    expect({ asks, waits }).toEqual({ asks: 4, waits: [2000, 4000, 8000] });
    expect(await whyOf(Promise.resolve(read))).toEndWith("the answer was 503");
  });

  test("but no other status, no unusable file and no timeout, which are asked for once", async () => {
    const answers: [() => Response | Promise<Response>, string][] = [
      ...[203, 403, 404, 429].map((status): [() => Response, string] => [() => Response.json(file(), { status }), `the answer was ${status}`]),
      [() => new Response("<html>"), "it is not JSON"],
      [() => Response.json(file({ schema_version: 2 })), "its schema_version is not 1, the one this tmb reads"],
      [() => Response.json(file({ prices: [null] })), "prices[0] is not an object"],
      [() => new Response(" ".repeat(20 * MB + 1)), "it is over 20 MB"],
      [() => new Promise<Response>(() => {}), "no whole answer within 0.5 s"],
    ];
    for (const [answer, why] of answers) {
      const { waits, wait } = noWait();
      let asks = 0;
      const url = serve((() => {
        asks += 1;
        return answer();
      }) as () => Response);
      expect(await whyOf(readPriceFile({ url, wait, timeoutMs: why.startsWith("no whole") ? 500 : undefined }))).toEndWith(why);
      expect({ why, asks, waits }).toEqual({ why, asks: 1, waits: [] });
      await server?.stop(true);
    }
  });
});

describe("a file that cannot be read gives a reason and throws nothing", () => {
  test("no network", async () => {
    const url = serve(() => new Response());
    await server?.stop(true);
    expect(await whyOf(readPriceFile({ url, wait: noWait().wait }))).toContain(`could not read the price file at ${url}: `);
  });

  test("a status other than 200, though its body is a whole file", async () => {
    for (const status of [203, 404, 500]) expect(await whyOf(readPriceFile({ url: serve(() => Response.json(file(), { status })), wait: noWait().wait }))).toEndWith(`the answer was ${status}`);
  });

  test("an answer that never comes, or stops in the middle", async () => {
    const silent = (() => new Promise<Response>(() => {})) as unknown as () => Response;
    const stalled = () => new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode('{"schema_version": 1,')) }));
    for (const answer of [silent, stalled]) expect(await whyOf(readPriceFile({ url: serve(answer), timeoutMs: 200 }))).toEndWith("no whole answer within 0.2 s");
  });

  test("a body over the cap, and one at the cap is read", async () => {
    const whole = JSON.stringify(file());
    expect((await readPriceFile({ url: serve(() => new Response(whole.padEnd(20 * MB))) })).ok).toBe(true);
    expect(await whyOf(readPriceFile({ url: serve(() => new Response(whole.padEnd(20 * MB + 1))) }))).toEndWith("it is over 20 MB");
  });

  test("text that is not JSON", async () => {
    for (const text of ["", "<html>", JSON.stringify(file()).slice(0, -1)]) expect(await whyOf(readPriceFile({ url: serve(() => new Response(text)) }))).toEndWith("it is not JSON");
  });

  test("another schema_version, or none", async () => {
    for (const body of [file({ schema_version: 2 }), file({ schema_version: "1" }), {}, [], null]) expect(await whyOf(readJson(body))).toContain("schema_version is not 1");
  });

  test("no list of prices or of days", async () => {
    expect(await whyOf(readJson(file({ prices: {} })))).toEndWith("prices is not a list");
    for (const exchange_rates of [undefined, {}, { days: {} }]) expect(await whyOf(readJson(file({ exchange_rates })))).toEndWith("exchange_rates.days is not a list");
  });

  test.each([
    ["vendor", ""], ["model", 1], ["kind", "toString"], ["cache_ttl", 5], ["tier", null], ["prompt_over", 0], ["prompt_up_to", 1.5], ["region", ""], ["amount", -1], ["amount", "3"], ["amount", undefined],
    ["currency", "usd"], ["valid_from", "2026-12-22"], ["valid_from", "2026-02-30T00:00:00Z"], ["valid_from_basis", null], ["fetched_at", "2026-12-22T25:00:00Z"], ["source", ""],
  ])("one row whose %s is %p", async (name, value) => {
    expect(await whyOf(readJson(file({ prices: [row(), row({ [name]: value })] })))).toEndWith(`prices[1] has no valid ${name}`);
  });

  test("an amount too large to be a number", async () => {
    const text = JSON.stringify(file()).replace('"amount":3', '"amount":1e999');
    expect(await whyOf(readPriceFile({ url: serve(() => new Response(text)) }))).toEndWith("prices[0] has no valid amount");
  });

  test.each([
    ["date", "2026-13-01"], ["date", "21-12-2026"], ["base", ""], ["rates", { USD: 0 }], ["rates", { USD: "1" }], ["rates", []], ["fetched_at", "today"],
  ])("one day whose %s is %p", async (name, value) => {
    expect(await whyOf(readJson(withDays(day(), day({ [name]: value }))))).toEndWith(`exchange_rates.days[1] has no valid ${name}`);
  });

  test("an entry that is not an object", async () => {
    expect(await whyOf(readJson(file({ prices: [null] })))).toEndWith("prices[0] is not an object");
    expect(await whyOf(readJson(withDays("2026-12-21")))).toEndWith("exchange_rates.days[0] is not an object");
  });
});
