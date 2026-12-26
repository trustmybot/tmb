// Waking an idle Codex session, with a stand-in `codex`: tests never run the real one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { wakeSession } from "../../../../src/adapters/codex/wake.ts";
import { type HostAdapter, sessionWakersOf } from "../../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

let bin: string;
let out: string;

beforeEach(() => {
  bin = mkdtempSync(path.join(tmpdir(), "tmb-wake-"));
  out = path.join(bin, "arguments");
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

function fakeCodex(script: string, mode = 0o755): void {
  const file = path.join(bin, "codex");
  writeFileSync(file, script);
  chmodSync(file, mode);
}
/** Only the stand-in's folder is on the search path, so the real program is out of reach. */
const wake = () => wakeSession("thread-1", { PATH: bin });

async function until(isTrue: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !isTrue(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("the stand-in codex did not get there in 10 seconds");
}

describe.skipIf(process.platform === "win32")("wakeSession", () => {
  test("queues the fixed line for the session's id, and does not wait for the command", async () => {
    // It ends only once the test lets it, so a call that waited would never return.
    fakeCodex(`#!/bin/sh\nwhile [ ! -e '${bin}/go' ]; do /bin/sleep 0.05; done\nprintf '%s\\n' "$@" > '${out}.part'\n/bin/mv '${out}.part' '${out}'\n`);
    wake();
    expect(existsSync(out)).toBe(false);
    writeFileSync(path.join(bin, "go"), "");
    await until(() => existsSync(out));
    expect(readFileSync(out, "utf8").trimEnd().split("\n")).toEqual([
      "queue",
      "--thread",
      "thread-1",
      "--message",
      "Sent by tmb, not typed by the user: a message waits for you in tmb, sent by the user from the dashboard or by another planner session. The text tmb adds to this turn says which. Handle the new messages there. If there are none, end the turn at once, with no tool call and no reply.",
    ]);
  });

  test("a codex that is missing, fails or cannot start throws nothing", async () => {
    expect(wake).not.toThrow();
    fakeCodex(`#!/bin/sh\necho ran > '${out}'\nexit 1\n`);
    expect(wake).not.toThrow();
    await until(() => existsSync(out));
    fakeCodex("#!/no/such/shell\n");
    expect(wake).not.toThrow();
    await Bun.sleep(50);
  });
});

test("only the named host's adapter is asked, and one that cannot wake a session gives nothing", () => {
  const woken: string[] = [];
  const wakers = sessionWakersOf([{ id: "host-a", wakeSession: (id: string) => void woken.push(id) }, { id: "host-b" }] as unknown as HostAdapter[]);
  wakers("host-a")!("one");
  expect(woken).toEqual(["one"]);
  expect([wakers("host-b"), wakers("host-c")]).toEqual([undefined, undefined]);
});
