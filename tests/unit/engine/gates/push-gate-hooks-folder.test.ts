// tmb init in a workspace whose repo has no .git/hooks folder, or whose hook cannot be written (trustmybot/tmb#710).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installPushGates, PUSH_GATE_NOT_WRITTEN } from "../../../../src/engine/gates/push-gate-hooks.ts";
import { HOOK_MARK, hookPath } from "../../../../src/engine/gates/pre-push-hook.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REPOS = { a: {}, b: {}, c: {} };

let workspace: string;

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-push-gate-folder-")));
  for (const name of Object.keys(REPOS)) {
    const init = spawnSync("git", ["init", "-q", name], { cwd: workspace, encoding: "utf8" });
    if (init.status !== 0) throw new Error(`git init ${name}: ${init.stderr}`);
  }
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function repo(name: string): string {
  return path.join(workspace, name);
}

function hookOf(name: string): string {
  const file = hookPath(repo(name));
  if (file === null) throw new Error(`git names no hook path in ${name}`);
  return file;
}

/** Leaves the repo with no hooks folder, as an empty template or some clone tools do. */
function dropHooksFolder(name: string): void {
  rmSync(path.join(repo(name), ".git", "hooks"), { recursive: true, force: true });
}

function expectGated(name: string): void {
  const file = hookOf(name);
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(file, "utf8")).toContain(HOOK_MARK);
  expect(statSync(file).mode & 0o777).toBe(0o755);
}

describe("installPushGates in a workspace", () => {
  test("writes the hook of a repo that has no .git/hooks folder", () => {
    dropHooksFolder("b");
    const lines = installPushGates(workspace, REPOS, ["tmb"]);
    for (const name of Object.keys(REPOS)) expectGated(name);
    expect(lines).toContain(`Wrote git's pre-push hook ${hookOf("b")}: every push from this project asks tmb first.`);
  });

  test("a repo whose hook cannot be written gets its line, and the other repos still get their hooks", () => {
    const hooks = path.join(repo("b"), ".git", "hooks");
    rmSync(hooks, { recursive: true, force: true });
    writeFileSync(hooks, "not a folder\n");
    let lines: string[] = [];
    expect(() => {
      lines = installPushGates(workspace, REPOS, ["tmb"]);
    }).not.toThrow();
    expectGated("a");
    expectGated("c");
    const failed = lines.filter((line) => PUSH_GATE_NOT_WRITTEN.parse(line)?.dir === repo("b"));
    expect(failed).toHaveLength(1);
    expect(lines).toHaveLength(3);
  });

  test("a repo that has its hooks folder gets the same hook and lines as before", () => {
    const first = installPushGates(workspace, REPOS, ["tmb"]);
    for (const name of Object.keys(REPOS)) expectGated(name);
    expect(first).toEqual(Object.keys(REPOS).map((name) => `Wrote git's pre-push hook ${hookOf(name)}: every push from this project asks tmb first.`));
    const text = readFileSync(hookOf("a"), "utf8");
    expect(text).toStartWith(`#!/bin/sh\n${HOOK_MARK} tmb init wrote this file and tmb remove deletes it.\nexec `);
    expect(text).toEndWith(` "$@"\n`);
    const again = installPushGates(workspace, REPOS, ["tmb"]);
    expect(again).toEqual(Object.keys(REPOS).map((name) => `git's pre-push hook ${hookOf(name)} already runs the push gate.`));
  });
});

describe("PUSH_GATE_NOT_WRITTEN", () => {
  test("recognises the line it builds, with its folder and reason, and no other push gate line", () => {
    const line = PUSH_GATE_NOT_WRITTEN.line("/work/web", "ENOTDIR: not a directory (open)");
    expect(line).toBe("git's pre-push hook could not be written in /work/web (ENOTDIR: not a directory (open)), so the push gate there is off or still runs an older hook.");
    expect(PUSH_GATE_NOT_WRITTEN.parse(line)).toEqual({ dir: "/work/web", reason: "ENOTDIR: not a directory (open)" });
    expect(PUSH_GATE_NOT_WRITTEN.parse("git's pre-push hook /work/web/.git/hooks/pre-push already runs the push gate.")).toBeNull();
    expect(PUSH_GATE_NOT_WRITTEN.parse("Wrote git's pre-push hook /work/web/.git/hooks/pre-push: every push from this project asks tmb first.")).toBeNull();
  });
});
