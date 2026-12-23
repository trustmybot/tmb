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
import { codeGraphCommandPlugin } from "./code-graph-command-plugin.ts";
import { withoutCompileLeftovers } from "./compile-leftovers.ts";
import { settleDarwinSignature } from "./darwin-signature.ts";
import { typescriptScriptPlugin } from "./typescript-script-plugin.ts";

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"];
/** Each release target's code-graph platform package suffix. */
export const CODE_GRAPH_TARGET: Record<string, string> = {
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

export type CompileSpec = {
  /** Absolute path of the executable. */
  outfile: string;
  /** Reported as TMB_VERSION; the package.json version when omitted. */
  version?: string;
  /** TMB_GIT_SHA. */
  gitSha: string;
  /** A release target (darwin-arm64, linux-x64, ...); this machine when omitted. */
  target?: string;
};

/**
 * What a compiled tmb loads from the folder it starts in: nothing. That folder is whatever repo the user
 * is in, and Bun's standalone runtime would otherwise read its bunfig.toml and .env (both on by default;
 * tsconfig.json and package.json are off by default, and set so here to stay off).
 */
const NO_RUNTIME_CONFIG = { autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false };

/**
 * The Bun.build options for every tmb executable: the CLI entry point, the dashboard's Tailwind styles,
 * the TypeScript compiler's process script, which the compiled tmb has no node_modules to find, and the
 * `code-graph` command it installs.
 * Release builds, the CI chain and the update scenario all compile through these, so none can lack one.
 */
export function compileOptions(spec: CompileSpec): Bun.BuildConfig {
  const define: Record<string, string> = { TMB_GIT_SHA: JSON.stringify(spec.gitSha) };
  const platform = spec.target ? CODE_GRAPH_TARGET[spec.target] : undefined;
  if (spec.version) define.TMB_VERSION = JSON.stringify(spec.version);
  return {
    entrypoints: [path.join(root, "src", "cli", "index.ts")],
    compile: { outfile: spec.outfile, ...NO_RUNTIME_CONFIG, ...(spec.target ? { target: `bun-${spec.target}` as Bun.Build.CompileTarget } : {}) },
    minify: true,
    define,
    ...(spec.target ? { external: codeGraphExternals(spec.target) } : {}),
    plugins: [tailwind, typescriptScriptPlugin(platform), codeGraphCommandPlugin(platform)],
    throw: false,
  };
}

/** Compiles with `compileOptions(spec)`, from the checkout, since Tailwind reads class names from the current folder. */
export async function compileTmb(spec: CompileSpec): Promise<void> {
  const cwd = process.cwd();
  process.chdir(root);
  try {
    // Bun leaves its temp file in the current folder, so that is the folder to clean.
    const result = await withoutCompileLeftovers(root, () => Bun.build(compileOptions(spec)));
    for (const log of result.logs) console.error(log);
    if (!result.success) throw new Error(`build failed for ${spec.target ?? "this machine"}`);
    if (spec.target?.startsWith("darwin-")) settleDarwinSignature(spec.outfile, spec.target);
  } finally {
    process.chdir(cwd);
  }
}

function compile(outfile: string, version: string | undefined, target?: string): Promise<void> {
  return compileTmb({ outfile: path.join(root, outfile), version, gitSha: gitSha(), target });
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
