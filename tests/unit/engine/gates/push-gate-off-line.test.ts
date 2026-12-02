// The line a session start says while the push gate is off because git's pre-push hook is another tool's (trustmybot/tmb#71).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore } from "../../../../src/engine/index.ts";
import { ADDED_MARK, addedLine, pushGateOffLine } from "../../../../src/engine/gates/foreign-hooks.ts";
import { HOOK_MARK, hookPath } from "../../../../src/engine/gates/pre-push-hook.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const FOREIGN = '#!/bin/sh\nnpx lint-staged\n';

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-push-gate-off-")));
  const init = spawnSync("git", ["init", "-q"], { cwd: project, encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Writes git's pre-push hook where git looks for it in `dir`. */
function writeHook(text: string, dir = project): string {
  const file = hookPath(dir);
  if (file === null) throw new Error(`git names no hook path in ${dir}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o755 });
  return file;
}

describe("pushGateOffLine", () => {
  test("returns its line when the pre-push hook is another tool's and does not call tmb", () => {
    const file = writeHook(FOREIGN);
    const line = pushGateOffLine(project);
    expect(line).toStartWith(`The push gate is off in ${project} (its hook ${file} is another tool's): a push from there reaches the remote without tmb's review.`);
    expect(line).toContain("init --add-push-gate");
    expect(line).not.toContain("onboard");
  });

  test("returns its line when tmb's added line comes after a command that could read git's ref lines", () => {
    writeHook(`#!/bin/sh\nnpx lint-staged\n${addedLine("tmb", project, project)}\n`);
    expect(pushGateOffLine(project)).toContain(`The push gate is off in ${project}`);
  });

  test("returns its line for an older added line without the hand-over of git's ref lines", () => {
    writeHook(`#!/bin/sh\ntmb pre-push --project . "$@" || exit 1 ${ADDED_MARK}\nnpx lint-staged\n`);
    expect(pushGateOffLine(project)).toContain(`The push gate is off in ${project}`);
  });

  test("returns null when the hook is tmb's own", () => {
    writeHook(`#!/bin/sh\n${HOOK_MARK}\nexec tmb pre-push --project . "$@"\n`);
    expect(pushGateOffLine(project)).toBeNull();
  });

  test("returns null when the foreign hook runs tmb's added line first", () => {
    writeHook(`#!/bin/sh\n${addedLine("tmb", project, project)}\nnpx lint-staged\n`);
    expect(pushGateOffLine(project)).toBeNull();
  });

  test("returns null when there is no hook", () => {
    expect(pushGateOffLine(project)).toBeNull();
  });

  test("returns null when the project has no record", () => {
    const bare = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-push-gate-off-none-")));
    try {
      spawnSync("git", ["init", "-q"], { cwd: bare });
      writeHook(FOREIGN, bare);
      expect(pushGateOffLine(bare)).toBeNull();
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});
