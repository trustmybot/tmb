// Bun leaves a `.<hex>-00000000.bun-build` temp file in the current folder after each compile
// (trustmybot/tmb#422); compiles through withoutCompileLeftovers must not.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUN_BUILD_LEFTOVER, withoutCompileLeftovers } from "../../../scripts/compile-leftovers.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// A real compile can take longer than the default on a busy machine.
const COMPILE_TIMEOUT = 60_000;

let folder: string;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-compile-leftovers-")));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const bunBuildFiles = () => readdirSync(folder).filter((name) => name.endsWith(".bun-build"));

/** Compiles a one-line entry in `dir`, with `dir` as the process's current folder, as Bun puts its temp file there. */
async function compileIn(dir: string): Promise<{ outfile: string; success: boolean }> {
  const entry = path.join(dir, "entry.ts");
  writeFileSync(entry, 'console.log("hi");\n');
  const outfile = path.join(dir, process.platform === "win32" ? "out.exe" : "out");
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const result = await withoutCompileLeftovers(dir, () => Bun.build({ entrypoints: [entry], compile: { outfile }, throw: false }));
    return { outfile, success: result.success };
  } finally {
    process.chdir(cwd);
  }
}

describe("withoutCompileLeftovers", () => {
  test("a compile leaves no .bun-build file behind, and the outfile exists", async () => {
    const { outfile, success } = await compileIn(folder);
    expect(success).toBe(true);
    expect(existsSync(outfile)).toBe(true);
    expect(bunBuildFiles()).toEqual([]);
  }, COMPILE_TIMEOUT);

  test("a later compile in the same process, whose file Bun numbers past 00000000, leaves none behind", async () => {
    await compileIn(folder);
    const { outfile } = await compileIn(folder);
    expect(existsSync(outfile)).toBe(true);
    expect(bunBuildFiles()).toEqual([]);
  }, COMPILE_TIMEOUT);

  test("a .bun-build file already in the folder is left alone", async () => {
    const existing = ".0123456789abcdef-00000000.bun-build";
    expect(BUN_BUILD_LEFTOVER.test(existing)).toBe(true);
    writeFileSync(path.join(folder, existing), "");
    await compileIn(folder);
    expect(bunBuildFiles()).toEqual([existing]);
  }, COMPILE_TIMEOUT);

  test("the file is removed when the compile throws", async () => {
    const leftover = ".fedcba9876543210-00000000.bun-build";
    const failing = withoutCompileLeftovers(folder, async () => {
      writeFileSync(path.join(folder, leftover), "");
      throw new Error("compile failed");
    });
    await expect(failing).rejects.toThrow("compile failed");
    expect(bunBuildFiles()).toEqual([]);
  });

  test("the file is removed when a synchronous compile throws", () => {
    const leftover = ".fedcba9876543210-00000000.bun-build";
    expect(() =>
      withoutCompileLeftovers(folder, () => {
        writeFileSync(path.join(folder, leftover), "");
        throw new Error("compile failed");
      }),
    ).toThrow("compile failed");
    expect(bunBuildFiles()).toEqual([]);
  });

  test("returns the compile's result", async () => {
    expect(withoutCompileLeftovers(folder, () => 42)).toBe(42);
    expect(await withoutCompileLeftovers(folder, async () => "done")).toBe("done");
  });
});
