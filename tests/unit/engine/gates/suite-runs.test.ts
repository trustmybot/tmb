// Whose run a waiting call waits for (src/engine/gates/suite-runs.ts): a live process id that another program has now, or a
// run long past its limit, holds nobody up. pr-tests.test.ts covers the sharing itself.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runOnce } from "../../../../src/engine/gates/suite-runs.ts";
import { processStartedAt } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-suite-runs-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const MINUTE = 60_000;
const file = () => path.join(folder, "outcomes.json");
/** Leaves the lock of a run that `pid` began `ago` ms ago, with `limitMs` for its suite. */
const lockBy = (pid: number, ago: number, limitMs: number) => writeFileSync(`${file()}.lock`, `${pid}\n${JSON.stringify({ id: "theirs", at: Date.now() - ago, limitMs })}`);
const run = (limitMs = 30 * MINUTE) => runOnce<{ ran: true }>(file(), limitMs, false, () => null, async () => ({ ran: true }));

describe("a lock whose process id is alive", () => {
  test("is taken over when this process has the id of an ended one, and leaves no lock behind", async () => {
    lockBy(process.pid, Date.now() - performance.timeOrigin + MINUTE, 600 * MINUTE);
    expect(await run()).toEqual({ ran: true });
    expect(readdirSync(folder)).toEqual(["outcomes.json.last"]);
  });

  test("is taken over when another program has the id, by when that one started", async () => {
    const other = Bun.spawn([process.execPath, "-e", "await Bun.sleep(20_000)"]);
    try {
      // A sandbox can refuse `ps`; the run's limit then bounds the wait.
      if (processStartedAt(other.pid) === null) return;
      expect(Math.abs(processStartedAt(other.pid)! - Date.now())).toBeLessThan(10_000);
      lockBy(other.pid, MINUTE, 30 * MINUTE);
      expect(await run()).toEqual({ ran: true });
    } finally {
      other.kill("SIGKILL");
      await other.exited;
    }
  });

  test("ends the wait at the run's limit, and is taken over once the run is long past it", async () => {
    lockBy(process.pid, 1_000, 1_100);
    expect(await run()).toEqual({ problem: expect.stringContaining(`in process ${process.pid}, past their time limit of 1 s`) });
    lockBy(process.pid, 3 * MINUTE, MINUTE);
    expect(await run()).toEqual({ ran: true });
  });
});
