// Builds tmb-local from this checkout and installs it where the installers put programs
// (trustmybot/tmb#447): ~/.local/bin, which install.sh and install.ps1 both use.
//   bun scripts/install-local.ts                 build, then install into ~/.local/bin
//   bun scripts/install-local.ts --bin-dir DIR   install into DIR instead
// There is one tmb-local per machine, so it replaces any earlier one. The new file is written
// beside it and renamed over it, so a session running the old build keeps running it. It
// downloads and publishes nothing.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { LOCAL_OUTFILE } from "./build.ts";

const root = path.resolve(import.meta.dir, "..");

/** The folder install.sh and install.ps1 put programs in: ~/.local/bin, under USERPROFILE on Windows. */
export function defaultBinDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.HOME || env.USERPROFILE || homedir(), ".local", "bin");
}

/** Copies a built tmb-local into `binDir`, replacing the one there, and returns the installed file. */
export function installBuilt(built: string, binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, path.basename(built));
  const temp = `${target}.${process.pid}.new`;
  try {
    copyFileSync(built, temp);
    if (process.platform !== "win32") chmodSync(temp, 0o755);
    // Windows cannot replace a running .exe, but it can rename it: the old one moves aside first.
    if (process.platform === "win32" && existsSync(target)) {
      rmSync(`${target}.old`, { force: true });
      renameSync(target, `${target}.old`);
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return target;
}

if (import.meta.main) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { "bin-dir": { type: "string" } }, strict: true });
  const binDir = path.resolve(values["bin-dir"] ?? defaultBinDir());
  const build = spawnSync(process.execPath, [path.join(root, "scripts", "build.ts"), "--local"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) {
    console.error(`install:local: the build failed (exit ${build.status ?? build.signal}); nothing was installed`);
    process.exit(1);
  }
  const installed = installBuilt(path.join(root, LOCAL_OUTFILE), binDir);
  console.log(`installed ${installed}`);
}
