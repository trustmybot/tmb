// `tmb tools install [language]` (trustmybot/tmb#393, #395): tmb installs a language's tool, never a
// language, and an install whose bytes fail the pin's check installs nothing. The tools and their pins
// come from the @trustmybot/code-graph package; these tests hold tmb's command to them.
// No test downloads anything: every fetch is one the test gives.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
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
const options = (more: Partial<InstallOptions> = {}): InstallOptions => ({ places: places(), ...more });
/** Every entry the tools folder holds: an install that failed leaves none. */
const toolsHeld = (): string[] => {
  const folder = path.join(state, "tools");
  return existsSync(folder) ? readdirSync(folder) : [];
};

function output() {
  const lines = { out: [] as string[], err: [] as string[] };
  return { lines, sink: { out: (line: string) => lines.out.push(line), err: (line: string) => lines.err.push(line) } };
}

/** A fetch that answers every download with bytes no pin's checksum matches, counting the downloads. */
function wrongBytes() {
  const counter = { fetched: 0 };
  const fetch = async () => {
    counter.fetched++;
    return new Response(gzipSync(new TextEncoder().encode("#!/bin/sh\nexit 1\n")));
  };
  return { counter, fetch };
}

describe("tmb tools install", () => {
  test("a language's toolchain is refused, and nothing is downloaded", async () => {
    const { counter, fetch } = wrongBytes();
    for (const language of ["go", "java"]) {
      const { lines, sink } = output();
      expect(await runToolsCommand(["install", language], scratch, sink, options({ fetch }))).toBe(1);
      expect(lines.err.join("\n")).toContain("never a language");
    }
    expect(counter.fetched).toBe(0);
  });

  // rust-analyzer and clangd are tools tmb installs: the command takes them to the download, whose
  // bytes here fail the real pin's checksum, so nothing is installed.
  for (const language of ["rust", "c", "cpp"]) {
    test(`${language}: the tool is accepted and downloaded; bytes that do not match the pin's checksum install nothing`, async () => {
      setEnv("CARGO_HOME", path.join(scratch, "cargo"));
      const { counter, fetch } = wrongBytes();
      const { lines, sink } = output();
      expect(await runToolsCommand(["install", language], scratch, sink, options({ fetch }))).toBe(1);
      const err = lines.err.join("\n");
      expect(err).not.toContain("never a language");
      expect(err).toContain("checksum");
      expect(counter.fetched).toBeGreaterThan(0);
      expect(toolsHeld()).toEqual([]);
    });
  }

  test("typescript: bytes that do not match the pin's digest install nothing", async () => {
    const { fetch } = wrongBytes();
    const { lines, sink } = output();
    expect(await runToolsCommand(["install", "typescript"], scratch, sink, options({ fetch }))).toBe(1);
    expect(lines.err.join("\n")).toContain("checksum");
    expect(toolsHeld()).toEqual([]);
  });

  test("a language that is not one tmb reads is a usage error", async () => {
    const { sink } = output();
    expect(await runToolsCommand(["install", "cobol"], scratch, sink, options())).toBe(2);
  });
});
