// Which push gate lines say a pre-push hook was left alone with nothing written (trustmybot/tmb#945).
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addedLine, hookLeftAlone } from "../../../../src/engine/gates/foreign-hooks.ts";
import { hookPath } from "../../../../src/engine/gates/pre-push-hook.ts";
import { installPushGate, removePushGate } from "../../../../src/engine/gates/push-gate-hooks.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let repo: string;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-hook-left-alone-")));
  expect(spawnSync("git", ["init", "-q"], { cwd: repo, timeout: 10_000 }).status).toBe(0);
  mkdirSync(path.dirname(hookPath(repo)!), { recursive: true });
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const foreign = (first = "") => writeFileSync(hookPath(repo)!, `#!/bin/sh\n${first}exec lefthook run pre-push\n`);

test("another tool's hook is left alone by install and by remove", () => {
  foreign();
  expect(installPushGate(repo, ["tmb"]).map(hookLeftAlone)).toEqual([{ gateOn: false }]);
  expect(removePushGate(repo).map(hookLeftAlone)).toEqual([{ gateOn: false }]);
});

test("another tool's hook that runs the push gate first is left alone with the gate on, and taking tmb's line out is a change", () => {
  foreign(`${addedLine("tmb", repo, repo)}\n`);
  expect(installPushGate(repo, ["tmb"]).map(hookLeftAlone)).toEqual([{ gateOn: true }]);
  expect(removePushGate(repo).map(hookLeftAlone)).toEqual([null]);
});

test("a hook tmb wrote or deleted was not left alone", () => {
  expect(installPushGate(repo, ["tmb"]).map(hookLeftAlone)).toEqual([null]);
  expect(removePushGate(repo).map(hookLeftAlone)).toEqual([null]);
});
