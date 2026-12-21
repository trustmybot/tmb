// Loads code-graph at run time from its one copy in tmb's state folder, checking first that the copy's
// version is in the range this tmb works with. With no usable copy, tmb keeps working without the
// graph: the answer is a reason, which graph tools and graph reads give back in place of an answer.
//
// The copy: `<programStateDir(runningName())>/code-graph`, or the folder TMB_CODE_GRAPH_DIR names (a
// dev build pointed at another copy). It holds code-graph's main release tarball unpacked, with this
// platform's tarball's files beside it:
//
//   package.json                     the main package's, whose `version` the range is checked against
//   dist/index.js                    code-graph's TS layer
//   dist/mcp/index.js                its MCP layer (GraphSession, TOOLS)
//   code-graph.<target>.node         the native addon, such as code-graph.darwin-arm64.node or
//                                    code-graph.linux-x64-gnu.node (codeGraphAddonFile names it)
//   typescript-process.js            the TypeScript reader the addon starts beside itself
//   sql-tables-*.wasm                the SQL reader
//
// Uninstalling tmb removes the copy with the state folder. Placing and replacing it, at install and at
// `tmb update`, is planned with the installer; until then nothing writes it, and builtInCodeGraph loads
// the code-graph tmb is built with.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type * as CodeGraphMain from "@trustmybot/code-graph";
import type * as CodeGraphMcp from "@trustmybot/code-graph/mcp";
import { keepFromChildren, programStateDir, runningName, version as tmbVersion } from "../platform/index.ts";
import { provideTypescriptScript, type TypescriptScriptOptions } from "./typescript-script.ts";

/** The code-graph versions this tmb works with, checked against the copy's package.json with Bun.semver. */
export const CODE_GRAPH_RANGE = ">=0.1.0-dev.20.gh64 <0.2.0";

/** Names a code-graph copy to load in place of the one in tmb's state folder. */
export const CODE_GRAPH_DIR_ENV = "TMB_CODE_GRAPH_DIR";

/** code-graph's ADDON_ENV: the addon file its TS layer loads. A literal, since reading the package's own would load it. */
export const CODE_GRAPH_ADDON_ENV = "CODE_GRAPH_ADDON";

/** The code AddonMissingError carries: code-graph's addon is not there or did not load. */
const ADDON_MISSING = "CODE_GRAPH_ADDON_MISSING";

export type CodeGraphModules = {
  main: typeof CodeGraphMain;
  mcp: typeof CodeGraphMcp;
  /** The copy's folder, or null for the code-graph tmb is built with. */
  from: string | null;
};

/** Why the graph is unavailable: CODE_GRAPH_ADDON_MISSING is AddonMissingError's code. */
export type CodeGraphUnavailableCode = "CODE_GRAPH_NOT_INSTALLED" | "CODE_GRAPH_OUT_OF_RANGE" | typeof ADDON_MISSING | "CODE_GRAPH_DID_NOT_LOAD";

/** A failed load: `message` is `reason`, why it failed, then `fix`, the one step that makes code-graph load. */
export type CodeGraphLoad = { ok: true; modules: CodeGraphModules } | { ok: false; code: CodeGraphUnavailableCode; message: string; reason: string; fix: string };

const unavailable = (code: CodeGraphUnavailableCode, reason: string, fix: string): CodeGraphLoad => ({ ok: false, code, message: `${reason}; ${fix}`, reason, fix });

/** The code-graph tmb is built with (in a compiled binary, the embedded one). Temporary: the installer task removes it. */
export type CodeGraphFallback = () => Promise<Omit<CodeGraphModules, "from">>;

/** The fallback until an installer puts a copy in tmb's state folder. */
export const builtInCodeGraph: CodeGraphFallback = async () => ({ main: await import("@trustmybot/code-graph"), mcp: await import("@trustmybot/code-graph/mcp") });

/** Where the copy lives: TMB_CODE_GRAPH_DIR when set, else `code-graph` in the running program's state folder. */
export function codeGraphHome(env: NodeJS.ProcessEnv = process.env): string {
  return env[CODE_GRAPH_DIR_ENV] || path.join(programStateDir(runningName(), env), "code-graph");
}

/**
 * Whether this Linux host's C library is musl rather than glibc, detected as code-graph detects it: the
 * process report's glibc version, else Alpine's release file, else ldd naming musl.
 */
export function isMusl(): boolean {
  const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined;
  if (report?.header !== undefined) return report.header.glibcVersionRuntime === undefined;
  if (existsSync("/etc/alpine-release")) return true;
  try {
    return readFileSync("/usr/bin/ldd", "utf8").includes("musl");
  } catch {
    return false;
  }
}

/**
 * The addon file a code-graph copy holds for this machine's target, named as code-graph's platform
 * packages name it: `code-graph.<platform>-<arch>[-<abi>].node`, the abi gnu or musl on Linux by the
 * running C library and msvc on Windows. A glibc host never gets the musl addon, nor a musl host the gnu one.
 */
export function codeGraphAddonFile(platform: string = process.platform, arch: string = process.arch, musl: () => boolean = isMusl): string {
  const abi = platform === "linux" ? (musl() ? "-musl" : "-gnu") : platform === "win32" ? "-msvc" : "";
  return `code-graph.${platform}-${arch}${abi}.node`;
}

/** The copy's addon for this machine's target, or null when it holds none; another target's addon is never chosen, so a copy holding both gnu and musl gives the running C library's. */
function addonIn(dir: string): string | null {
  const own = path.join(dir, codeGraphAddonFile());
  return existsSync(own) ? own : null;
}

function versionOf(dir: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

/** An error code-graph threw while it loaded, as a reason: its addon missing, or anything else. */
function reasonOf(error: unknown, fix: string): CodeGraphLoad {
  const message = error instanceof Error ? error.message : String(error);
  if ((error as { code?: unknown } | null)?.code === ADDON_MISSING) return unavailable(ADDON_MISSING, message, fix);
  return unavailable("CODE_GRAPH_DID_NOT_LOAD", `code-graph did not load (${message})`, fix);
}

/**
 * Loads code-graph from the copy codeGraphHome names. The copy wins when TMB_CODE_GRAPH_DIR is set or
 * the state folder holds one; else `fallback`, the code-graph tmb is built with, when given. A copy
 * outside CODE_GRAPH_RANGE is refused before its import. CODE_GRAPH_ADDON is set to the copy's addon
 * before the import, unless `env` sets it already (the built-in code-graph of a compiled tmb gets its TypeScript script too, see typescript-script.ts): code-graph's MCP layer loads its addon when it is
 * evaluated. The value set is kept from the programs tmb starts (keepFromChildren), so a close check,
 * a hook or a tmb a check runs loads its own copy. A failed import stays failed for the process, so a caller loads at most once.
 *
 * Bun.semver follows npm's ranges: a prerelease satisfies the range only when the range names one with
 * the same major, minor and patch (0.1.0-dev.18 does, 0.1.1-dev.1 does not).
 */
export async function loadCodeGraph(options: { env?: NodeJS.ProcessEnv; fallback?: CodeGraphFallback | null; range?: string; typescriptScript?: TypescriptScriptOptions } = {}): Promise<CodeGraphLoad> {
  const env = options.env ?? process.env;
  const range = options.range ?? CODE_GRAPH_RANGE;
  const fallback = options.fallback === undefined ? builtInCodeGraph : options.fallback;
  const program = runningName();
  const dir = codeGraphHome(env);
  const named = Boolean(env[CODE_GRAPH_DIR_ENV]);
  const update = `run \`${program} update\` to reinstall code-graph`;
  const fix = named ? `point ${CODE_GRAPH_DIR_ENV} at a code-graph copy, or unset it and ${update}` : update;
  if (!existsSync(path.join(dir, "package.json"))) {
    if (!named && fallback !== null) {
      try {
        // The built-in code-graph has no platform package folder to find the script in when compiled.
        await provideTypescriptScript({ env, ...options.typescriptScript });
        return { ok: true, modules: { ...(await fallback()), from: null } };
      } catch (error) {
        return reasonOf(error, update);
      }
    }
    const where = named ? `${dir}, which ${CODE_GRAPH_DIR_ENV} names,` : dir;
    return unavailable("CODE_GRAPH_NOT_INSTALLED", `code-graph is not installed: ${where} holds no copy (no package.json)`, fix);
  }
  const found = versionOf(dir);
  if (found === null || !Bun.semver.satisfies(found, range)) {
    const shown = found ?? "no version";
    return unavailable("CODE_GRAPH_OUT_OF_RANGE", `code-graph ${shown} at ${dir} is outside the range ${range} that ${program} ${tmbVersion} works with`, fix.replace("to reinstall code-graph", "to install a code-graph in range"));
  }
  if (!env[CODE_GRAPH_ADDON_ENV]) {
    const addon = addonIn(dir);
    if (addon === null) return unavailable(ADDON_MISSING, `code-graph's native addon is not there: ${dir} holds no ${codeGraphAddonFile()} for this machine`, fix);
    env[CODE_GRAPH_ADDON_ENV] = addon;
    // code-graph reads it for the life of the process (its addon's environment, the TypeScript reader
    // beside the addon at each build), so it stays set here and no program tmb starts inherits it.
    keepFromChildren(CODE_GRAPH_ADDON_ENV, addon);
  }
  try {
    const main = (await import(path.join(dir, "dist", "index.js"))) as typeof CodeGraphMain;
    const mcp = (await import(path.join(dir, "dist", "mcp", "index.js"))) as typeof CodeGraphMcp;
    return { ok: true, modules: { main, mcp, from: dir } };
  } catch (error) {
    return reasonOf(error, fix);
  }
}
