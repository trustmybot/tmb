// A fake host program for the processes these tests start: setup looks for an installed
// host on PATH, and a test machine need not have one.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Makes `<dir>/fake-host/claude` (and `claude.cmd` on Windows), which answers --version as Claude Code
 * does, and `mcp add` and `mcp remove` through fake-claude.ts; returns its folder.
 */
export function fakeClaudeFolder(dir: string, platform: NodeJS.Platform = process.platform): string {
  const folder = path.join(dir, "fake-host");
  mkdirSync(folder, { recursive: true });
  const program = path.join(folder, "claude");
  const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
  const servers = path.join(import.meta.dir, "fake-claude.ts");
  writeFileSync(program, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '2.1.37 (Claude Code)'; exit 0; fi\n[ "$1" = "mcp" ] || exit 9\nexec ${quoted(process.execPath)} ${quoted(servers)} "$@"\n`);
  chmodSync(program, 0o755);
  if (platform === "win32") {
    const lines = ["@echo off", 'if "%~1"=="--version" (', "  echo 2.1.37 ^(Claude Code^)", "  exit /b 0", ")", 'if not "%~1"=="mcp" exit /b 9', `"${process.execPath}" "${servers}" %*`];
    writeFileSync(`${program}.cmd`, `${lines.join("\r\n")}\r\n`);
  }
  return folder;
}

/** The user's .claude.json, in the config folder the tests give Claude Code. */
export function userConfigFile(configDir = process.env.CLAUDE_CONFIG_DIR!): string {
  return path.join(configDir, ".claude.json");
}

/** tmb's private tool server entry for the repo whose main checkout is `repo`, as the user's .claude.json holds it. */
export function privateTmbEntry(repo: string, configDir?: string): { command: string; args: string[] } | undefined {
  const file = userConfigFile(configDir);
  if (!existsSync(file)) return undefined;
  // git, whose path names the repo there, writes it with forward slashes on every platform.
  const folder = realpathSync.native(repo).replaceAll("\\", "/");
  return JSON.parse(readFileSync(file, "utf8")).projects?.[folder]?.mcpServers?.tmb;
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
