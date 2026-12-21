// `tmb tools install [language]` (trustmybot/tmb#393, #395): tmb installs a language's tool, never a
// language, and an install whose bytes fail the pin's check installs nothing. The tools and their pins
// come from the @trustmybot/code-graph package; these tests hold tmb's command to them.
// No test downloads anything: each install either never reaches code-graph's installer or runs with installs off.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runToolsCommand } from "../../../src/cli/commands/tools.ts";
import type { CopyPlaces, InstallOptions } from "../../../src/engine/graph/index.ts";
import { restoreEnv, setEnv } from "../../lib/env.ts";

setDefaultTimeout(30_000);

let scratch: string;
let userBin: string;
let state: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tools-install-")));
  userBin = path.join(scratch, "user-bin");
  state = path.join(scratch, "state");
  mkdirSync(userBin, { recursive: true });
  mkdirSync(state, { recursive: true });
});

afterEach(() => {
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

const places = (): CopyPlaces => ({ searchPath: userBin, stateDir: state, program: "tmb" });
const options = (): InstallOptions => ({ places: places() });
/** Every entry the tools folder holds: an install that failed leaves none. */
const toolsHeld = (): string[] => {
  const folder = path.join(state, "tools");
  return existsSync(folder) ? readdirSync(folder) : [];
};

function output() {
  const lines = { out: [] as string[], err: [] as string[] };
  return { lines, sink: { out: (line: string) => lines.out.push(line), err: (line: string) => lines.err.push(line) } };
}

describe("tmb tools install", () => {
  test("a language's toolchain is refused, and nothing is installed", async () => {
    for (const language of ["go", "java"]) {
      const { lines, sink } = output();
      expect(await runToolsCommand(["install", language], scratch, sink, options())).toBe(1);
      expect(lines.err.join("\n")).toContain("never a language");
    }
    expect(toolsHeld()).toEqual([]);
  });

  // rust-analyzer, clangd and the TypeScript compiler are tools tmb installs: the command takes each
  // to code-graph's installer. With installs turned off on the machine, the installer downloads nothing
  // and says so; code-graph checks a download's checksum itself, so no test here feeds it bytes.
  // clangd has no release for linux-arm64 (LLVM ships its Linux build for x64 alone), so there code-graph
  // answers that it has none, before it looks at the installs setting; nothing is installed either way.
  const clangdHasNoRelease = (language: string) => (language === "c" || language === "cpp") && process.platform === "linux" && process.arch === "arm64";
  for (const language of ["rust", "c", "cpp", "typescript"]) {
    test(`${language}: the tool is accepted; with installs off, the note says so and nothing is installed`, async () => {
      setEnv("CARGO_HOME", path.join(scratch, "cargo"));
      writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
      const { lines, sink } = output();
      expect(await runToolsCommand(["install", language], scratch, sink, options())).toBe(1);
      const said = [...lines.out, ...lines.err].join("\n");
      expect(said).not.toContain("never a language");
      expect(said).toContain(clangdHasNoRelease(language) ? "has no release of" : "installs are off");
      expect(toolsHeld()).toEqual([]);
    });
  }

  test("a language that is not one tmb reads is a usage error", async () => {
    const { sink } = output();
    expect(await runToolsCommand(["install", "cobol"], scratch, sink, options())).toBe(2);
  });
});
