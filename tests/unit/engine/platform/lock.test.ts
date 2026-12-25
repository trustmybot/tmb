// Exclusive file locks (src/engine/platform/lock.ts): one holder at a time, also when many find a
// dead one's lock at once, no crash leaves a lock nobody can take, and an optional note is kept
// beside the pid.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isLocked, isProcessRunning, readLock, takeLock } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

let dir: string;
let ended: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-lock-")));
  ended = String(spawnSync(process.execPath, ["--version"]).pid);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lock = () => path.join(dir, "update.lock");

test("processes that find a dead holder's lock at one instant never hold it together, and one of them does", async () => {
  const [processes, rounds, every] = [5, 150, 12];
  for (let round = 0; round < rounds; round++) writeFileSync(path.join(dir, `${round}.lock`), ended);
  const startsAt = Date.now() + 1_500;
  const takers = Array.from({ length: processes }, () => Bun.spawn([process.execPath, path.join(import.meta.dir, "lock-taker.ts"), dir, String(rounds), String(startsAt), String(every)], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
  // None ends before all are done: a holder that ended would leave a dead one's lock to a process still at it.
  const said = await Promise.all(takers.map(async ({ stdout }) => new TextDecoder().decode((await stdout.getReader().read()).value)));
  for (const { stdin } of takers) stdin.end();
  await Promise.all(takers.map(({ exited }) => exited));
  const held = said.flatMap((line) => JSON.parse(line) as number[]);
  expect(held.sort((a, b) => a - b)).toEqual(Array.from({ length: rounds }, (_, round) => round));
});

test.each<[string, string[]]>([
  ["before it removed the dead holder's lock", ["update.lock", "update.lock.takeover"]],
  ["after it did", ["update.lock.takeover"]],
  ["while it took over a crashed takeover", ["update.lock", "update.lock.takeover", "update.lock.takeover.takeover"]],
])("a takeover that crashed %s leaves a lock the next one takes", (_, left) => {
  for (const name of left) writeFileSync(path.join(dir, name), ended);
  // With the lock itself gone, it is free, and what the crash left goes at the next takeover.
  const release = takeLock(lock())!;
  expect(readFileSync(lock(), "utf8")).toBe(String(process.pid));
  if (left.includes("update.lock")) expect(readdirSync(dir)).toEqual(["update.lock"]);
  expect(takeLock(lock())).toBeNull();
  release();
  expect(readdirSync(dir)).not.toContain("update.lock");
});

test("a lock that names no process is held for five seconds, then taken over; so is a takeover's", () => {
  const age = (name: string, seconds: number) => utimesSync(path.join(dir, name), new Date(), new Date(Date.now() - seconds * 1000));
  writeFileSync(lock(), "");
  expect(takeLock(lock())).toBeNull();
  age("update.lock", 6);
  writeFileSync(path.join(dir, "update.lock.takeover"), "");
  expect(takeLock(lock())).toBeNull();
  age("update.lock.takeover", 6);
  takeLock(lock())!();
  expect(readdirSync(dir)).toEqual([]);
});

test("takeLock writes an optional note beside the pid, readLock reads both, and isLocked stays true", () => {
  const file = path.join(dir, "close.lock");
  const startedAt = "2026-12-24T20:32:24.000Z";
  const release = takeLock(file, startedAt)!;
  expect(release).not.toBeNull();
  expect(readFileSync(file, "utf8")).toBe(`${process.pid}\n${startedAt}`);
  expect(readLock(file)).toEqual({ pid: process.pid, detail: startedAt });
  expect(isLocked(file)).toBe(true);
  expect(takeLock(file, startedAt)).toBeNull();
  release();
  expect(readLock(file)).toBeNull();
  expect(isLocked(file)).toBe(false);
});

test("readLock handles a bare pid, missing file and invalid content; non-positive pids are never running", () => {
  const file = path.join(dir, "bare.lock");
  expect(readLock(file)).toBeNull();
  writeFileSync(file, String(process.pid));
  expect(readLock(file)).toEqual({ pid: process.pid, detail: null });

  writeFileSync(file, "0\n2026-01-01T00:00:00.000Z");
  expect(readLock(file)).toBeNull();
  expect(isProcessRunning(0)).toBe(false);
  expect(isProcessRunning(-1)).toBe(false);
  expect(isProcessRunning(Number.NaN)).toBe(false);
});
