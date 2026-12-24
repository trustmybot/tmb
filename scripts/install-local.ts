// Builds tmb-local from this checkout and installs it where the installers put programs
// (trustmybot/tmb#447): ~/.local/bin, which install.sh and install.ps1 both use.
//   bun scripts/install-local.ts                 build, then install into ~/.local/bin
//   bun scripts/install-local.ts --bin-dir DIR   install into DIR instead
//   bun scripts/install-local.ts --ref REF       build a branch or commit in a temporary worktree and
//                                                install that, so its prompts and MCP server come from one commit
// With --ref, run `tmb-local init` in the project afterwards: it refreshes the host's skills and agents
// from the installed build. This script does not run it.
// There is one tmb-local per machine, so it replaces any earlier one. The new file is written
// beside it and renamed over it, so a session running the old build keeps running it. The
// installed tmb-local then brings the code-graph it needs; this script publishes nothing.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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

/** Has the installed program bring its code-graph; returns what to tell, or null for nothing. A build of an older ref that has no such command exits 2, and carries its own. */
export function bringCodeGraph(installed: string): string | null {
  const placed = spawnSync(installed, ["place-code-graph"], { encoding: "utf8" });
  if (placed.status === 2) return null;
  const said = `${placed.stdout ?? ""}${placed.stderr ?? ""}`.trim() || (placed.error?.message ?? "");
  if (placed.status === 0) return said || null;
  return `the install is not complete: code-graph, which tmb-local needs, was not installed: ${said || `exit ${placed.status ?? placed.signal}`}. Run \`tmb-local update\` to complete it.`;
}

/** Tells what became of the installed program's code-graph. */
function tellCodeGraph(installed: string): void {
  const line = bringCodeGraph(installed);
  if (line !== null) console.log(line);
}

/** The git and build steps of an install from a ref; tests replace them. */
export interface RefSteps {
  /** The full commit sha `ref` names in this repo, or undefined when it names none. */
  resolve(ref: string): string | undefined;
  /** Checks `sha` out into `dir`, a new detached worktree. */
  addWorktree(dir: string, sha: string): void;
  removeWorktree(dir: string): void;
  /** Builds tmb-local inside `dir` and returns the built file, or throws. */
  build(dir: string): string;
}

export const gitRefSteps: RefSteps = {
  resolve(ref) {
    const result = spawnSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: root, encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : undefined;
  },
  addWorktree(dir, sha) {
    const result = spawnSync("git", ["worktree", "add", "--detach", dir, sha], { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git worktree add failed: ${result.stderr.trim()}`);
    // The build needs the dependencies; this checkout's are linked, never installed again.
    const modules = path.join(root, "node_modules");
    if (existsSync(modules)) symlinkSync(modules, path.join(dir, "node_modules"), "junction");
  },
  removeWorktree(dir) {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: root, encoding: "utf8" });
    rmSync(dir, { recursive: true, force: true });
    spawnSync("git", ["worktree", "prune"], { cwd: root, encoding: "utf8" });
  },
  build(dir) {
    const build = spawnSync(process.execPath, [path.join(dir, "scripts", "build.ts"), "--local"], { cwd: dir, stdio: "inherit" });
    if (build.status !== 0) throw new Error(`the build failed (exit ${build.status ?? build.signal})`);
    return path.join(dir, LOCAL_OUTFILE);
  },
};

/**
 * Builds tmb-local from `ref` in a temporary detached worktree and installs it, so the prompts bundled
 * into the build and the MCP server come from that one commit. An unknown ref is refused before any
 * worktree or build; the worktree is removed whether the build succeeds or fails.
 */
export function installFromRef(ref: string, binDir: string, steps: RefSteps = gitRefSteps): { installed: string; sha: string } {
  const sha = steps.resolve(ref);
  if (!sha) throw new Error(`install:local: --ref "${ref}" names no branch or commit in this repo; nothing was built`);
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "tmb-install-ref-")), "tree");
  try {
    steps.addWorktree(dir, sha);
    return { installed: installBuilt(steps.build(dir), binDir), sha };
  } finally {
    steps.removeWorktree(dir);
    rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { "bin-dir": { type: "string" }, ref: { type: "string" } }, strict: true });
  const binDir = path.resolve(values["bin-dir"] ?? defaultBinDir());
  if (values.ref !== undefined) {
    try {
      const { installed, sha } = installFromRef(values.ref, binDir);
      console.log(`installed ${installed} from ${values.ref} (${sha.slice(0, 7)})`);
      tellCodeGraph(installed);
      console.log("next: run `tmb-local init` in the project to refresh its skills and agents from this build");
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    process.exit(0);
  }
  const build = spawnSync(process.execPath, [path.join(root, "scripts", "build.ts"), "--local"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) {
    console.error(`install:local: the build failed (exit ${build.status ?? build.signal}); nothing was installed`);
    process.exit(1);
  }
  const installed = installBuilt(path.join(root, LOCAL_OUTFILE), binDir);
  console.log(`installed ${installed}`);
  tellCodeGraph(installed);
}
