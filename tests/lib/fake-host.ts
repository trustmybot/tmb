// A fake host program for the processes these tests start: setup looks for an installed
// host on PATH, and a test machine need not have one.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Makes `<dir>/fake-host/claude`, which answers --version as Claude Code does; returns its folder. */
export function fakeClaudeFolder(dir: string): string {
  const folder = path.join(dir, "fake-host");
  mkdirSync(folder, { recursive: true });
  const program = path.join(folder, "claude");
  writeFileSync(program, `#!/bin/sh\n[ "$1" = "--version" ] || exit 9\necho '2.1.37 (Claude Code)'\n`);
  chmodSync(program, 0o755);
  return folder;
}

/** Makes `<dir>/<folderName>/<program>` (and `<program>.cmd` on Windows), which fails --version; returns its folder. */
function notInstalledFolder(dir: string, folderName: string, program: string, platform: NodeJS.Platform): string {
  const folder = path.join(dir, folderName);
  mkdirSync(folder, { recursive: true });
  const script = path.join(folder, program);
  writeFileSync(script, `#!/bin/sh\nexit 127\n`);
  chmodSync(script, 0o755);
  // On Windows, Bun.which finds `<program>.cmd` through PATHEXT; this one, first on PATH, fails
  // --version before an npm-installed one later on PATH is reached.
  if (platform === "win32") writeFileSync(path.join(folder, `${program}.cmd`), "@exit /b 127\r\n");
  return folder;
}

/**
 * Makes `<dir>/no-codex/codex` (and `codex.cmd` on Windows), which fails --version, so init finds Codex not installed; returns its folder.
 * First on PATH, it hides a real Codex on the test machine, which tmb would otherwise detect and run.
 */
export function codexNotInstalledFolder(dir: string, platform: NodeJS.Platform = process.platform): string {
  return notInstalledFolder(dir, "no-codex", "codex", platform);
}

/**
 * Makes `<dir>/no-antigravity/agy` (and `agy.cmd` on Windows), which fails --version, so init finds Antigravity not installed; returns its folder.
 * First on PATH, it hides a real Antigravity on the test machine, which tmb would otherwise detect and set up.
 */
export function antigravityNotInstalledFolder(dir: string, platform: NodeJS.Platform = process.platform): string {
  return notInstalledFolder(dir, "no-antigravity", "agy", platform);
}

/** PATH with the fake Claude Code's folder first, and Codex and Antigravity not installed: Claude Code is the one host found. */
export function pathWithFakeClaude(dir: string): string {
  return [fakeClaudeFolder(dir), codexNotInstalledFolder(dir), antigravityNotInstalledFolder(dir), process.env.PATH ?? ""].join(path.delimiter);
}
