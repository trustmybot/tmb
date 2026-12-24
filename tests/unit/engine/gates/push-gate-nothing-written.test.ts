// Which push gate lines say that nothing was written: a hook left alone, or no hook to write (trustmybot/tmb#945).
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addedLine } from "../../../../src/engine/gates/foreign-hooks.ts";
import { hookPath } from "../../../../src/engine/gates/pre-push-hook.ts";
import { openRecord } from "../../../lib/record.ts";
import { installPushGate, installPushGates, PUSH_GATE_NOT_WRITTEN, pushGateNothingWritten, removePushGate } from "../../../../src/engine/gates/push-gate-hooks.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let repo: string;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-nothing-written-")));
  expect(spawnSync("git", ["init", "-q"], { cwd: repo, timeout: 10_000 }).status).toBe(0);
  mkdirSync(path.dirname(hookPath(repo)!), { recursive: true });
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const foreign = (first = "") => writeFileSync(hookPath(repo)!, `#!/bin/sh\n${first}exec lefthook run pre-push\n`);

test("another tool's hook is left alone by install and by remove", () => {
  foreign();
  expect(installPushGate(repo, ["tmb"]).map(pushGateNothingWritten)).toEqual([{ gateOn: false, anotherTools: true }]);
  expect(removePushGate(repo).map(pushGateNothingWritten)).toEqual([{ gateOn: false, anotherTools: true }]);
});

test("another tool's hook that runs the push gate first is left alone with the gate on, and taking tmb's line out is a change", () => {
  foreign(`${addedLine("tmb", repo, repo)}\n`);
  expect(installPushGate(repo, ["tmb"]).map(pushGateNothingWritten)).toEqual([{ gateOn: true, anotherTools: true }]);
  expect(removePushGate(repo).map(pushGateNothingWritten)).toEqual([null]);
});

test("a hook tmb wrote or deleted was not left alone", () => {
  expect(installPushGate(repo, ["tmb"]).map(pushGateNothingWritten)).toEqual([null]);
  expect(removePushGate(repo).map(pushGateNothingWritten)).toEqual([null]);
});

test("the push gate of another tmb project in the repo is left alone, and is not another tool's", () => {
  const other = path.join(repo, "other");
  openRecord({}, other).store.close();
  installPushGate(repo, ["tmb"], other);
  expect(installPushGate(repo, ["tmb"]).map(pushGateNothingWritten)).toEqual([{ gateOn: false, anotherTools: false }]);
});

test("outside a git work tree, and in a workspace with no repo tmb works in, nothing was written", () => {
  rmSync(path.join(repo, ".git"), { recursive: true });
  expect(installPushGate(repo, ["tmb"]).map(pushGateNothingWritten)).toEqual([{ gateOn: false, anotherTools: false }]);
  expect(installPushGates(repo, {}, ["tmb"]).map(pushGateNothingWritten)).toEqual([{ gateOn: false, anotherTools: false }]);
});

test("a hook that could not be written is not a line that says nothing was to write", () => {
  expect(pushGateNothingWritten(PUSH_GATE_NOT_WRITTEN.line(repo, "EACCES"))).toBeNull();
});
