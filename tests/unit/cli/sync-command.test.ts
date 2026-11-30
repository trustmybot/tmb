// `tmb sync` polls every repo's remote now, on recorded answers: it passes the floor, never a live
// claim, prints one line per repo and exits 1 only when a remote could not be read. No network.
import { spawnSync } from "node:child_process";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { SyncCommand, type SyncCommandOptions } from "../../../src/cli/commands/sync.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import type { Ask } from "../../../src/syncer/index.ts";
import { dir, everyList, nothingChanged, recordedAsk, REMOTE, setUpEachTest, withStore } from "../syncer/sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

/** Runs `tmb sync` in the test's project with the given asks; returns its exit code and its lines. */
async function sync(options: SyncCommandOptions, args: string[] = []): Promise<{ code: number; lines: string[] }> {
  let out = "";
  const ports = {
    env: process.env,
    stdin: { isTTY: false },
    stdout: { write: (text: string) => ((out += text), true), isTTY: false },
    stderr: { write: () => true, isTTY: false },
    execPath: process.execPath,
    pid: process.pid,
    ppid: process.ppid,
    platform: process.platform,
    cwd: () => dir,
    main: Bun.main,
    readStdin: async () => "",
    once: () => undefined,
    exit: () => undefined,
  } as unknown as ProcessPorts;
  const code = await new SyncCommand(new Runtime(ports), options).run(args);
  return { code, lines: out.split("\n").filter((line) => line !== "") };
}

describe("tmb sync", () => {
  test("polls now and prints what changed, then passes the floor a second time", async () => {
    const first = recordedAsk(everyList());
    const read = await sync({ askFor: () => first.ask });
    expect(read.code).toBe(0);
    expect(read.lines).toHaveLength(1);
    expect(read.lines[0]).toMatch(new RegExp(`^\\. \\(${REMOTE}\\): changed, [1-9]\\d* created, 0 updated, \\d+ skipped$`));

    // Inside the floor the last poll left: the request still reads the remote.
    const second = recordedAsk(nothingChanged());
    const again = await sync({ askFor: () => second.ask });
    expect(second.asked.length).toBeGreaterThan(0);
    expect(again).toEqual({ code: 0, lines: [`. (${REMOTE}): unchanged, 0 created, 0 updated, 0 skipped`] });
  });

  test("another poll's live claim is reported with its end and left in place, and exits 0", async () => {
    const until = new Date(Date.now() + 60_000).toISOString();
    withStore((store) => store.mirror.claim(REMOTE, ["issues"], "other@host", until, new Date().toISOString(), false));
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([expect.stringContaining(`held until ${until}`)]);
    withStore((store) => expect(store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")).toMatchObject({ claimedBy: "other@host", claimUntil: until }));
  });

  test("issue sync off says why and exits 0", async () => {
    withStore((store) => writeSetting(store, { kind: "human" }, "issue_sync", "off"));
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([".: off: issue sync is off"]);
  });

  test("an origin not on GitHub says there is nothing to sync and exits 0", async () => {
    spawnSync("git", ["-C", dir, "remote", "set-url", "origin", "/srv/git/project.git"]);
    const asked = recordedAsk(everyList());
    const { code, lines } = await sync({ askFor: () => asked.ask });
    expect(code).toBe(0);
    expect(asked.asked).toEqual([]);
    expect(lines).toEqual([".: not_github: origin names no GitHub repository, so there is nothing to sync"]);
  });

  test("a remote that could not be read says why and exits 1", async () => {
    const noNetwork: Ask = async () => ({ sent: false, why: "no_network", said: "could not resolve api.github.com" });
    const { code, lines } = await sync({ askFor: () => noNetwork });
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(new RegExp(`^\\. \\(${REMOTE}\\): no_network: `))]);
  });

  test("takes no arguments", async () => {
    await expect(sync({}, ["extra"])).rejects.toThrow();
  });
});
