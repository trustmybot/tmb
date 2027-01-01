// A git command the engine starts runs without the variables that mark a handed-over call, so a
// hook it runs, such as the pre-push hook, hands over to the project's pinned build like any other
// call instead of running the installed build on the record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HAND_OVER_VARIABLES, runGit, withoutHandOverVariables } from "../../../../src/engine/platform/git.ts";

setDefaultTimeout(30_000);

const SET = { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/opt/tmb/installed", TMB_MOVED_FROM: "1.0.0", TMB_TEST_KEPT: "kept" };
let saved: Record<string, string | undefined>;
let repo: string;

beforeEach(() => {
  saved = Object.fromEntries(Object.keys(SET).map((name) => [name, process.env[name]]));
  Object.assign(process.env, SET);
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-git-env-")));
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(repo, { recursive: true, force: true });
});

/** The environment git gives a program it starts, read through a shell alias that prints it. */
function envGitGives(extra?: Record<string, string>): Record<string, string> {
  const result = runGit(repo, ["-c", "alias.printenv=!env", "printenv"], extra);
  expect(result.ok).toBe(true);
  return Object.fromEntries(result.stdout.split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

describe("the env runGit gives git", () => {
  test("names the three hand-over variables", () => {
    expect([...HAND_OVER_VARIABLES].sort()).toEqual(["TMB_HANDED_OVER", "TMB_INSTALLED_FILE", "TMB_MOVED_FROM"]);
  });

  test("drops the hand-over variables when the call adds none", () => {
    const env = envGitGives();
    expect(env.TMB_HANDED_OVER).toBeUndefined();
    expect(env.TMB_INSTALLED_FILE).toBeUndefined();
    expect(env.TMB_MOVED_FROM).toBeUndefined();
    expect(env.TMB_TEST_KEPT).toBe("kept");
    // git puts its own exec path first; the rest is the engine's PATH.
    expect(env.PATH).toEndWith(process.env.PATH!);
  });

  test("drops them when the call adds variables, and keeps the added ones", () => {
    const env = envGitGives({ GIT_COMMITTER_NAME: "tmb pusher" });
    expect(env.TMB_HANDED_OVER).toBeUndefined();
    expect(env.TMB_INSTALLED_FILE).toBeUndefined();
    expect(env.TMB_MOVED_FROM).toBeUndefined();
    expect(env.GIT_COMMITTER_NAME).toBe("tmb pusher");
    expect(env.TMB_TEST_KEPT).toBe("kept");
  });

  test("withoutHandOverVariables keeps every other variable and leaves its input as it was", () => {
    const input = { ...SET, HOME: "/home/a" };
    expect(withoutHandOverVariables(input)).toEqual({ TMB_TEST_KEPT: "kept", HOME: "/home/a" });
    expect(input.TMB_HANDED_OVER).toBe("1");
  });

  test("withoutHandOverVariables matches a name whatever its case on Windows only", () => {
    const input = { tmb_handed_over: "1", Tmb_Installed_File: "x", OTHER: "y" };
    expect(withoutHandOverVariables(input, "win32")).toEqual({ OTHER: "y" });
    expect(withoutHandOverVariables(input, "linux")).toEqual(input);
  });
});
