// Whether a process the record names still runs (src/engine/platform/process-mark.ts).
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { isProcessGone, processMarkOf, processStateOf } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

test("a process runs while its id is its own, and is gone once the id is free or belongs to a later one", () => {
  const own = processMarkOf(process.pid);
  expect(processStateOf(own)).toBe("running");
  expect(processStateOf({ ...own, startedAt: own.startedAt! - 60_000 })).toBe("gone");
  const ended = spawnSync(process.execPath, ["--version"]).pid;
  expect(isProcessGone({ pid: ended, startedAt: null })).toBe(true);
});

test("a process whose start the OS does not say is not taken for gone while its id is in use", () => {
  const mark = { pid: process.pid, startedAt: null };
  expect(processStateOf(mark)).toBe("unknown");
  expect(isProcessGone(mark)).toBe(false);
});
