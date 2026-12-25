// The token a change carries: the page keeps the one it read, reads it again when the server refuses
// it, as after a restart, and sends the change once more, never a third time.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { RequestGuard } from "../../../src/dashboard/http/request-guard.ts";
import { failure, HttpError } from "../../../src/dashboard/http/http.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// Loaded by a non-literal path, as live-refresh.test.ts does, to keep the page out of the root typecheck.
const CLIENT = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "api", "client.ts");
const { saveTheme } = (await import(CLIENT)) as { saveTheme(key: string, value: string): Promise<void> };

const realFetch = globalThis.fetch;
let guard: RequestGuard;
let handsOut: () => string;
let refusal: HttpError | null;
let sent: string[];
let saved: string[];

beforeEach(() => {
  guard = new RequestGuard();
  handsOut = () => guard.token;
  refusal = null;
  sent = [];
  saved = [];
  globalThis.fetch = (async (route: string, init?: RequestInit) => {
    sent.push(route);
    if (route === "/api/token") return Response.json({ token: handsOut() });
    try {
      guard.checkToken(new Request(new URL(route, "http://127.0.0.1").href, init));
      if (refusal !== null) throw refusal;
    } catch (error) {
      return failure(error);
    }
    saved.push((JSON.parse(String(init!.body)) as { value: string }).value);
    return Response.json({});
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a change after a restart is saved with the new token, which the next change reuses", async () => {
  await saveTheme("font", "geist");
  guard = new RequestGuard();
  sent = [];
  await saveTheme("font", "system");
  await saveTheme("font", "geist");
  expect(saved).toEqual(["geist", "system", "geist"]);
  expect(sent).toEqual(["/api/theme", "/api/token", "/api/theme", "/api/theme"]);
});

test("changes sent together after a restart are each saved once, on one new token", async () => {
  await saveTheme("font", "geist");
  guard = new RequestGuard();
  sent = [];
  await Promise.all([saveTheme("font", "system"), saveTheme("background", "rain")]);
  expect(saved.sort()).toEqual(["geist", "rain", "system"]);
  expect(sent.filter((route) => route === "/api/token")).toHaveLength(1);
});

test("a token refused again is reported after one retry, with what to do", async () => {
  await saveTheme("font", "geist");
  guard = new RequestGuard();
  handsOut = () => "wrong";
  sent = [];
  await expect(saveTheme("font", "system")).rejects.toThrow("reload the page");
  expect(sent).toEqual(["/api/theme", "/api/token", "/api/theme"]);
  expect(saved).toEqual(["geist"]);
});

test("a refusal for any other reason is not sent again", async () => {
  await saveTheme("font", "geist");
  sent = [];
  refusal = new HttpError(403, "forbidden_host", "the dashboard answers only on its own address");
  await expect(saveTheme("font", "system")).rejects.toThrow("only on its own address");
  expect(sent).not.toContain("/api/token");
  expect(sent).toHaveLength(1);
});
