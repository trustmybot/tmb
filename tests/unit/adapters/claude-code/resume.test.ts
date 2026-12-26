// How Claude Code goes on with a role's session that ended to wait for an answer.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../../src/adapters/index.ts";
import { transcriptOf } from "../../../../src/adapters/claude-code/activity.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import type { RoleRun } from "../../../../src/engine/index.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";

setDefaultTimeout(30_000);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-resume-"));
  gitRepo(dir, { "README.md": "x\n" }, "main", OWN_IDENTITY);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const WORKER: RoleRun = { name: "worker", model: "claude-haiku-5-5", effort: "low" };

describe("the resume command", () => {
  test.each([
    ["on the subscription", WORKER],
    ["on the user's API key", { ...WORKER, billing: "api", maxUsd: 2 }],
  ] as [string, RoleRun][])("%s is the role's own command with the answer as its prompt and the session it goes on with", (_, role) => {
    const { argv, ...rest } = adapter.roleCommand(role, "the answer", dir, dir);
    const resumed = adapter.resume.command(role, "s1", "the answer", dir, dir);
    expect(resumed).toEqual({ argv: [...argv.slice(0, 3), "--resume", "s1", ...argv.slice(3)], ...rest });
  });

  test("on a local server leaves out the instruction the session's first prompt gave", () => {
    const role = { ...WORKER, server: "http://127.0.0.1:9" };
    const { argv, env } = adapter.resume.command(role, "s1", "the answer", dir, dir);
    expect(argv.slice(0, 5)).toEqual(["claude", "-p", "the answer", "--resume", "s1"]);
    const first = adapter.roleCommand(role, "the answer", dir, dir);
    expect(argv.slice(5)).toEqual(first.argv.slice(3));
    expect(env).toEqual(first.env);
  });

  test("is Claude Code's and Codex's alone for now", () => {
    expect(HOST_ADAPTERS.filter(({ resume }) => resume !== undefined).map(({ id }) => id)).toEqual(["claude-code", "codex"]);
  });
});

test("a session is held while its own transcript is there, and not by its subagents' folder alone", () => {
  const env = { CLAUDE_CONFIG_DIR: dir };
  const project = path.join(dir, "projects", "-one");
  mkdirSync(path.join(project, "s2"), { recursive: true });
  writeFileSync(path.join(project, "s1.jsonl"), "{}\n");
  expect(["s1", "s2", "s3", "../s1"].map((id) => transcriptOf(id, env) !== undefined)).toEqual([true, false, false, false]);
});
