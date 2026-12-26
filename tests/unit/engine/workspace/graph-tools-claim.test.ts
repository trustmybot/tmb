// Two processes that read the same stale claim on the language-tool install: only one takes it over.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { processStartedAt } from "../../../../src/engine/platform/index.ts";
import { type Claim, claim } from "../../../../src/engine/workspace/graph-tools-state.ts";

setDefaultTimeout(30_000);

/** No process has this id. */
const GONE = 999_999_999;

let folder: string;
const claimFile = () => path.join(folder, "graph-tools.claim");
const turnFile = () => `${claimFile()}.takeover`;
const writeStale = () => writeFileSync(claimFile(), JSON.stringify({ pid: GONE, at: new Date().toISOString() }));

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tmb-claim-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("a claim whose process id another process has now", () => {
  const writtenAt = (pid: number, at: number, extra = {}) => writeFileSync(claimFile(), JSON.stringify({ pid, at: new Date(at).toISOString(), ...extra }));

  test("is taken over, with nothing of its queue, when that process started after it was written", () => {
    writtenAt(process.pid, performance.timeOrigin - 60_000, { queued: ["old"], handed: true });
    const mine = claim(folder, Date.now);
    expect(mine).not.toBeNull();
    expect(readFileSync(claimFile(), "utf8")).not.toContain("old");
    mine!.release();
  });

  test("holds when the process started before it was written, or within the second the system rounds away", () => {
    for (const at of [Date.now(), performance.timeOrigin - 500]) {
      writtenAt(process.pid, at);
      expect(claim(folder, Date.now)).toBeNull();
    }
  });

  // The system tells when another process started through ps, which a sandbox may refuse.
  test.skipIf(processStartedAt(process.ppid) === null)("is taken over from another running process", () => {
    writtenAt(process.ppid, processStartedAt(process.ppid)! - 60_000);
    const mine = claim(folder, Date.now);
    expect(mine).not.toBeNull();
    mine!.release();
  });
});

describe("the takeover of a stale claim", () => {
  test("has one winner when the other takes it over between this one's read and its takeover", () => {
    writeStale();
    const real = process.kill.bind(process);
    let other: Claim | null | undefined;
    // The first look at the gone process is after this claim has read the stale file.
    const kill = spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === GONE && other === undefined) {
        other = null;
        other = claim(folder, Date.now);
      }
      return real(pid, signal);
    });
    let mine: Claim | null;
    try {
      mine = claim(folder, () => Date.now() + 1);
    } finally {
      kill.mockRestore();
    }
    expect(other).not.toBeNull();
    expect(mine).toBeNull();
    other!.release();
    expect(existsSync(claimFile())).toBe(false);
  });

  test("waits while another takeover is under way, and clears one that a crash left", () => {
    writeStale();
    const stale = readFileSync(claimFile(), "utf8");
    writeFileSync(turnFile(), "");
    expect(claim(folder, Date.now)).toBeNull();
    expect(readFileSync(claimFile(), "utf8")).toBe(stale);

    const old = new Date(Date.now() - 120_000);
    utimesSync(turnFile(), old, old);
    expect(claim(folder, Date.now)).toBeNull();
    expect(claim(folder, Date.now)).not.toBeNull();
    expect(existsSync(turnFile())).toBe(false);
  });
});
