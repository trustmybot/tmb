// The stub that hides Codex from `tmb init` writes the files each platform's PATH lookup finds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { antigravityNotInstalledFolder, codexNotInstalledFolder } from "../../lib/fake-host.ts";

setDefaultTimeout(30_000);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-test-fake-host-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("codexNotInstalledFolder", () => {
  test("on Windows it writes codex.cmd, which exits 127, beside the POSIX script", () => {
    const folder = codexNotInstalledFolder(dir, "win32");
    expect(existsSync(path.join(folder, "codex"))).toBe(true);
    expect(readFileSync(path.join(folder, "codex.cmd"), "utf8")).toContain("@exit /b 127");
  });

  test("on other platforms it writes only the POSIX script", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const folder = codexNotInstalledFolder(path.join(dir, platform), platform);
      expect(existsSync(path.join(folder, "codex"))).toBe(true);
      expect(existsSync(path.join(folder, "codex.cmd"))).toBe(false);
    }
  });
});

describe("antigravityNotInstalledFolder", () => {
  test("writes agy, and agy.cmd only on Windows", () => {
    const windows = antigravityNotInstalledFolder(path.join(dir, "win32"), "win32");
    expect(existsSync(path.join(windows, "agy"))).toBe(true);
    expect(readFileSync(path.join(windows, "agy.cmd"), "utf8")).toContain("@exit /b 127");
    const posix = antigravityNotInstalledFolder(path.join(dir, "linux"), "linux");
    expect(existsSync(path.join(posix, "agy"))).toBe(true);
    expect(existsSync(path.join(posix, "agy.cmd"))).toBe(false);
  });
});
