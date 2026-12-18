// trustmybot/tmb#572: `install-local --ref` builds a commit in a temporary worktree, with the git and
// build steps injected here so no real build runs.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFromRef, type RefSteps } from "../../../scripts/install-local.ts";

setDefaultTimeout(30_000);

const scratch = mkdtempSync(path.join(tmpdir(), "tmb-install-ref-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeSteps(over: Partial<RefSteps> = {}) {
  const calls: string[] = [];
  const steps: RefSteps = {
    resolve: (ref) => (calls.push(`resolve ${ref}`), ref === "good" ? "abc1234567890" : undefined),
    addWorktree: (dir, sha) => calls.push(`add ${sha}`),
    removeWorktree: (dir) => calls.push("remove"),
    build: (dir) => {
      calls.push("build");
      const file = path.join(scratch, "built-tmb-local");
      writeFileSync(file, "binary");
      return file;
    },
    ...over,
  };
  return { steps, calls };
}

describe("install-local --ref", () => {
  test("builds the resolved commit, installs it and removes the worktree", () => {
    const { steps, calls } = fakeSteps();
    const binDir = path.join(scratch, "bin1");
    const result = installFromRef("good", binDir, steps);
    expect(result.sha).toBe("abc1234567890");
    expect(readFileSync(result.installed, "utf8")).toBe("binary");
    expect(calls).toEqual(["resolve good", "add abc1234567890", "build", "remove"]);
  });

  test("refuses an unknown ref before any worktree or build", () => {
    const { steps, calls } = fakeSteps();
    const binDir = path.join(scratch, "bin2");
    expect(() => installFromRef("nope", binDir, steps)).toThrow('--ref "nope" names no branch or commit');
    expect(calls).toEqual(["resolve nope"]);
    expect(existsSync(binDir)).toBe(false);
  });

  test("removes the worktree when the build fails, and installs nothing", () => {
    const { steps, calls } = fakeSteps({
      build: () => {
        throw new Error("the build failed (exit 1)");
      },
    });
    const binDir = path.join(scratch, "bin3");
    expect(() => installFromRef("good", binDir, steps)).toThrow("the build failed");
    expect(calls).toContain("remove");
    expect(existsSync(binDir)).toBe(false);
  });
});

describe("install-local without --ref", () => {
  test("the script still builds the working tree and has no ref path", () => {
    const source = readFileSync(path.join(import.meta.dir, "../../../scripts/install-local.ts"), "utf8");
    expect(source).toContain('path.join(root, "scripts", "build.ts"), "--local"], { cwd: root');
    expect(source).toContain("installBuilt(path.join(root, LOCAL_OUTFILE), binDir)");
  });
});
