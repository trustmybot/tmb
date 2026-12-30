// The page window the dashboard's tests open in the shared test process leaves that process its own queueMicrotask.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { closePageWindow, openPageWindow } from "../../lib/page-window.ts";

setDefaultTimeout(30_000);

const own = globalThis.queueMicrotask;
const isWindowOpen = () => "document" in globalThis;

afterEach(closePageWindow);

describe("the page window", () => {
  test("opens with its options, and queueMicrotask is the process's own while it is open and after it closes", async () => {
    openPageWindow({ url: "http://127.0.0.1/#/runs" });
    expect((globalThis as unknown as { location: { hash: string } }).location.hash).toBe("#/runs");
    expect(globalThis.queueMicrotask).toBe(own);
    await closePageWindow();
    expect(isWindowOpen()).toBe(false);
    expect(globalThis.queueMicrotask).toBe(own);
  });

  test("closing it twice does nothing the second time", async () => {
    openPageWindow();
    await closePageWindow();
    await closePageWindow();
    expect(isWindowOpen()).toBe(false);
    expect(globalThis.queueMicrotask).toBe(own);
  });

  test("closing it removes the flag that tells React it is under test", async () => {
    openPageWindow();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await closePageWindow();
    expect("IS_REACT_ACT_ENVIRONMENT" in globalThis).toBe(false);
  });
});
