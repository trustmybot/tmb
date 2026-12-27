// Detecting a host program on the PATH in force, and one that is a .cmd batch file on Windows (trustmybot/tmb#903).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectProgram } from "../../../../src/adapters/common/index.ts";

setDefaultTimeout(30_000);

describe("detectProgram with no search path", () => {
  const startPath = process.env.PATH;
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(path.join(tmpdir(), "tmb-detect-path-"));
  });

  afterEach(() => {
    if (startPath === undefined) delete process.env.PATH;
    else process.env.PATH = startPath;
    rmSync(bin, { recursive: true, force: true });
  });

  test("finds a program on the PATH as it is now, and not once its folder is off it", () => {
    if (process.platform === "win32") writeFileSync(path.join(bin, "tmb-fake-host.cmd"), "@echo off\r\necho 1.2.3\r\n");
    else writeFileSync(path.join(bin, "tmb-fake-host"), "#!/bin/sh\necho 1.2.3\n", { mode: 0o755 });

    process.env.PATH = `${bin}${path.delimiter}${startPath ?? ""}`;
    expect(detectProgram("tmb-fake-host")).toEqual({ installed: true, version: "1.2.3" });

    process.env.PATH = startPath ?? "";
    expect(detectProgram("tmb-fake-host")).toEqual({ installed: false });
  });
});

describe.if(process.platform === "win32")("detectProgram on a Windows .cmd", () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(path.join(tmpdir(), "tmb-detect-cmd-"));
  });

  afterEach(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  test("returns the version a .cmd host prints", () => {
    writeFileSync(path.join(bin, "fake-host.cmd"), "@echo off\r\nif not \"%~1\"==\"--version\" exit /b 9\r\necho 2.1.37 (Claude Code)\r\n");
    expect(detectProgram("fake-host", bin)).toEqual({ installed: true, version: "2.1.37" });
  });

  test("reports not installed when a .cmd host exits non-zero", () => {
    writeFileSync(path.join(bin, "fake-host.cmd"), "@echo off\r\necho broken\r\nexit /b 1\r\n");
    expect(detectProgram("fake-host", bin)).toEqual({ installed: false });
  });
});
