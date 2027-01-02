// Run the queue and after-merge selections against a disposable merge of the current commit.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const interrupts = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
let interrupted: NodeJS.Signals | undefined;
let childPid: number | undefined;

function stop(signal: NodeJS.Signals): void {
  interrupted ??= signal;
  if (childPid === undefined) return;
  try {
    // End the whole command, including test runners launched by Bun.
    process.kill(-childPid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function checkInterrupted(): void {
  if (interrupted) throw new Error(`interrupted by ${interrupted}`);
}

type CommandResult = { code: number | null; signal: string | null; stdout: string; stderr: string };

async function run(
  command: string, args: string[], cwd: string, env = process.env, capture = false,
): Promise<CommandResult> {
  checkInterrupted();
  const child = spawn(command, args, { cwd, env, detached: true, stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"] });
  childPid = child.pid;
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  try {
    const result = await new Promise<CommandResult>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
    checkInterrupted();
    return result;
  } finally {
    childPid = undefined;
  }
}

function requireSuccess(result: CommandResult, action: string): string {
  if (result.code === 0) return result.stdout.trim();
  const detail = result.stderr.trim() || `exit ${result.code ?? result.signal}`;
  throw new Error(`${action} failed: ${detail}`);
}

async function git(cwd: string, action: string, ...args: string[]): Promise<string> {
  return requireSuccess(await run("git", args, cwd, process.env, true), action);
}

async function pinnedBun(version: string, cwd: string): Promise<string> {
  if (Bun.version === version) return process.execPath;
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "linux") throw new Error("test:queue requires macOS or Linux");

  let arch = process.arch;
  if (platform === "darwin" && arch === "x64") {
    const result = await run("sysctl", ["-n", "hw.optional.arm64"], cwd, process.env, true);
    if (result.stdout.trim() === "1") arch = "arm64";
  }
  if (arch !== "arm64" && arch !== "x64") throw new Error(`no pinned Bun package for ${platform}/${arch}`);
  const libc = platform === "linux" ? await run("ldd", ["--version"], cwd, process.env, true) : undefined;
  const musl = libc && /musl/i.test(libc.stdout + libc.stderr) ? "-musl" : "";
  const cpu = arch === "arm64" ? "aarch64" : "x64";
  const build = `${platform}-${cpu}${musl}${arch === "x64" ? "-baseline" : ""}`;
  const packageName = `@oven/bun-${build}`;
  const cache = path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "tmb", "queue-bun", version, build);
  const binary = path.join(cache, "bun");
  if (existsSync(binary)) return binary;

  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(path.join(cache, "install-"));
  try {
    writeFileSync(path.join(staging, "package.json"), JSON.stringify({ private: true, dependencies: { [packageName]: version } }));
    console.log(`test:queue: installing Bun ${version} (${build}) in ${cache}`);
    requireSuccess(await run(process.execPath, ["install", "--ignore-scripts", "--no-progress", `--cpu=${arch}`], staging), "installing pinned Bun");
    const downloaded = path.join(staging, "node_modules", packageName, "bin", "bun");
    const installed = requireSuccess(await run(downloaded, ["--version"], staging, process.env, true), "checking pinned Bun");
    if (installed !== version) throw new Error(`expected Bun ${version}, got ${installed}`);
    // Publish a complete binary atomically if two runs have populated the same cache.
    renameSync(downloaded, binary);
    return binary;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function queueCheck(): Promise<void> {
  const started = performance.now();
  const times: string[] = [];
  const timed = async <T>(label: string, action: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    try {
      return await action();
    } finally {
      times.push(`${label} ${((performance.now() - start) / 1000).toFixed(1)}s`);
    }
  };

  let root = process.cwd();
  let scratch: string | undefined;
  let worktree: string | undefined;
  let head = "";
  let base = "";
  let merged = "";
  let version = "";
  for (const signal of interrupts) process.on(signal, stop);
  try {
    root = await git(root, "locating repository", "rev-parse", "--show-toplevel");
    const dirty = await git(root, "checking tracked files", "status", "--porcelain", "--untracked-files=no");
    if (dirty) throw new Error(`commit or stash changes to tracked files before testing HEAD:\n${dirty}`);
    head = await git(root, "resolving HEAD", "rev-parse", "--verify", "HEAD^{commit}");
    await timed("fetch", () => git(root, "fetching origin/dev", "fetch", "--no-tags", "origin", "refs/heads/dev"));
    base = await git(root, "resolving fetched origin/dev", "rev-parse", "--verify", "FETCH_HEAD^{commit}");

    scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "tmb-queue-"));
    worktree = path.join(scratch, "tree");
    const tree = worktree;
    await timed("checkout and merge", async () => {
      await git(root, "creating temporary worktree", "worktree", "add", "--detach", tree, head);
      const merge = await run("git", ["-c", "user.name=tmb queue check", "-c", "user.email=queue-check@localhost",
        "merge", "--ff", "--no-edit", "--no-gpg-sign", base], tree, process.env, true);
      if (merge.code !== 0) {
        const conflicts = await git(tree, "listing merge conflicts", "diff", "--name-only", "--diff-filter=U");
        if (conflicts) throw new Error(`merge of origin/dev has conflicts:\n${conflicts}`);
        requireSuccess(merge, "merging origin/dev");
      }
      merged = await git(tree, "resolving merged commit", "rev-parse", "--verify", "HEAD^{commit}");
    });

    version = readFileSync(path.join(tree, ".bun-version"), "utf8").trim();
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(".bun-version must contain an exact Bun version");
    const bun = await timed("Bun setup", () => pinnedBun(version, tree));
    const env = { ...process.env, PATH: [path.dirname(bun), process.env.PATH].filter(Boolean).join(path.delimiter) };
    await timed("install", async () => requireSuccess(await run(bun, ["install", "--frozen-lockfile"], tree, env), "frozen install"));
    const selectionEnv = { ...env, TMB_QUEUE_CHECK_SCRATCH: scratch };
    await timed("merge queue", async () => requireSuccess(await run(bun, ["run", "test:changed", base, "--cli"], tree, selectionEnv), "merge queue selection"));
    await timed("after merge", async () => requireSuccess(await run(bun, ["run", "test:changed", base, merged, "--deep", "--after-merge"], tree, selectionEnv), "after-merge selection"));
  } finally {
    try {
      if (worktree) {
        // A failed or interrupted add can still have registered the worktree.
        const listed = spawnSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: root, encoding: "utf8" });
        if (listed.status !== 0) throw new Error(`could not list worktrees for cleanup: ${listed.stderr || listed.error?.message}`);
        if (listed.stdout.split("\0").includes(`worktree ${worktree}`)) {
          const removed = spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: root, encoding: "utf8" });
          if (removed.status !== 0) throw new Error(`could not remove ${worktree}: ${removed.stderr || removed.error?.message}`);
        }
      }
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      for (const signal of interrupts) process.off(signal, stop);
      console.log(`test:queue: HEAD ${head || "unresolved"}, origin/dev ${base || "unresolved"}, merged ${merged || "none"}, Bun ${version || "unresolved"}`);
      console.log(`test:queue: ${[...times, `total ${((performance.now() - started) / 1000).toFixed(1)}s`].join(", ")}`);
    }
  }
}

if (import.meta.main) {
  try {
    await queueCheck();
  } catch (error) {
    console.error(`test:queue: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
