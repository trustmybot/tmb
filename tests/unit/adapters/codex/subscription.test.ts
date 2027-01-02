import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_PROGRAM } from "../../../../src/adapters/codex/program.ts";
import { readServerQuota } from "../../../../src/adapters/codex/subscription.ts";

setDefaultTimeout(30_000);

test("a desktop copy outside PATH cannot qualify a bare codex launch", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "desktop-"));
  try {
    const file = path.join(home, "Applications", APP_PROGRAM);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "", { mode: 0o700 });
    await expect(readServerQuota({ HOME: home, PATH: home }, async () => {
      throw new Error("Probed a desktop binary");
    })).resolves.toMatchObject({ reason: expect.stringContaining("absolute path in PATH") });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
