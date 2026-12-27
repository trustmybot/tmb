// What keeps a test file off the developer's own Codex: a user's Codex folder for each test, so no test sees the
// projects another one set up, and a stand-in for its program.
import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { codexNotInstalledFolder } from "./fake-host.ts";

/** Points CODEX_HOME at a new folder before each test of the calling file, and puts the run's own back after it. */
export function isolateCodexHome(): void {
  const saved = process.env.CODEX_HOME;
  let home: string;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-home-")));
    process.env.CODEX_HOME = home;
  });
  afterEach(() => {
    process.env.CODEX_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
}

/** Puts a stand-in codex that fails every call first on PATH for the calling file's tests, so what asks the shipped Codex adapter never starts the real one. */
export function isolateCodexProgram(): void {
  const saved = process.env.PATH;
  let dir: string;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-program-")));
    process.env.PATH = [codexNotInstalledFolder(dir), saved ?? ""].join(path.delimiter);
  });
  afterAll(() => {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  });
}
