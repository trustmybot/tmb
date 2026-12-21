// Compiles the tmb executable with Bun.
//   bun scripts/build.ts            every release target into dist/tmb-<os>-<arch>[.exe]
//   bun scripts/build.ts --local    this machine only, into dist/tmb-local[.exe], at X.Y.Z-local.<sha>[.dirty]
//   bun scripts/build.ts linux-x64  only the named targets
// With TMB_VERSION set, a release target reports that version instead of package.json's.
// A --local build is tmb-local (trustmybot/tmb#447): a program of its own that follows no channel.
// It builds through Bun.build rather than `bun build`, so the dashboard's styles go through Tailwind.
import tailwind from "bun-plugin-tailwind";
import { spawnSync } from "node:child_process";
import path from "node:path";
import pkg from "../package.json" with { type: "json" };
import { withoutCompileLeftovers } from "./compile-leftovers.ts";
import { typescriptScriptPlugin } from "./typescript-script-plugin.ts";

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"];
/** Each release target's code-graph platform package suffix. */
const CODE_GRAPH_TARGET: Record<string, string> = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-x64": "linux-x64-gnu",
  "linux-arm64": "linux-arm64-gnu",
  "windows-x64": "win32-x64-msvc",
};
/** Every code-graph platform build; linux-x64-musl is no release target's, so always external. */
const CODE_GRAPH_PLATFORMS = [...Object.values(CODE_GRAPH_TARGET), "linux-x64-musl"];

/**
 * The code-graph platform packages a release target's compile marks external, so its binary
 * embeds only its own addon: every one but the target's own.
 */
export function codeGraphExternals(target: string): string[] {
  const own = CODE_GRAPH_TARGET[target];
  if (!own) throw new Error(`unknown target: ${target}; known: ${TARGETS.join(", ")}`);
  return CODE_GRAPH_PLATFORMS.filter((platform) => platform !== own).map((platform) => `@trustmybot/code-graph-${platform}`);
}
const root = path.resolve(import.meta.dir, "..");

function gitSha(): string {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", timeout: 10_000 });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

/**
 * A local build's version: `<packageVersion>-local.<short sha>`, with `.dirty` when `git status
 * --porcelain` in `dir` shows uncommitted changes. Throws when `dir` is not a git checkout.
 */
export function localVersion(packageVersion: string, dir: string): string {
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", timeout: 10_000 });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${(result.stderr ?? "").trim() || "no output"}; a local build needs a git checkout`);
    return result.stdout.trim();
  };
  const sha = git("rev-parse", "--short", "HEAD");
  return `${packageVersion}-local.${sha}${git("status", "--porcelain") === "" ? "" : ".dirty"}`;
}

/** The file `--local` writes, relative to the checkout. */
export const LOCAL_OUTFILE = path.join("dist", process.platform === "win32" ? "tmb-local.exe" : "tmb-local");

async function compile(outfile: string, version: string | undefined, target?: string): Promise<void> {
  const define: Record<string, string> = { TMB_GIT_SHA: JSON.stringify(gitSha()) };
  if (version) define.TMB_VERSION = JSON.stringify(version);
  // Bun leaves its temp file in the current folder, so that is the folder to clean.
  const result = await withoutCompileLeftovers(process.cwd(), () =>
    Bun.build({
      entrypoints: [path.join(root, "src", "cli", "index.ts")],
      compile: { outfile: path.join(root, outfile), ...(target ? { target: `bun-${target}` as Bun.Build.CompileTarget } : {}) },
      minify: true,
      define,
      ...(target ? { external: codeGraphExternals(target) } : {}),
      // The compiled tmb has no node_modules, so it carries the TypeScript compiler's process script itself.
      plugins: [tailwind, typescriptScriptPlugin(target ? CODE_GRAPH_TARGET[target] : undefined)],
      throw: false,
    }),
  );
  for (const log of result.logs) console.error(log);
  if (!result.success) throw new Error(`build failed for ${target ?? "this machine"}`);
}

if (import.meta.main) {
  // Set by CI to the dev version from scripts/dev-version.ts; unset builds keep the package.json version.
  const tmbVersion = process.env.TMB_VERSION?.trim();
  const args = process.argv.slice(2);

  if (args.includes("--local")) {
    const version = localVersion(pkg.version, root);
    await compile(LOCAL_OUTFILE, version);
    console.log(`built ${LOCAL_OUTFILE} at ${version}`);
  } else {
    const unknown = args.filter((t) => !TARGETS.includes(t));
    if (unknown.length > 0) throw new Error(`unknown targets: ${unknown.join(", ")}; known: ${TARGETS.join(", ")}`);
    for (const target of args.length > 0 ? args : TARGETS) {
      await compile(path.join("dist", `tmb-${target}${target.startsWith("windows") ? ".exe" : ""}`), tmbVersion, target);
    }
  }
}
