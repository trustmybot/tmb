// A user's Codex folder of its own for each test of a file, so no test sees the projects another one set up.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
