// The JavaScript runtime that runs code-graph's TypeScript compiler. code-graph takes the first
// `node`, then `bun`, on the search path a build is given. A compiled tmb acts as Bun when
// BUN_BE_BUN=1 is set, so tmb writes a `bun` script of its own into its state folder and names that
// folder last on the search path: a machine with neither runtime still gets type-based edges.
// Only the search path handed to code-graph holds the folder; tmb's own PATH, which the programs
// it starts inherit, never does.
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CopyPlaces } from "@trustmybot/code-graph";
import { isCompiledEntry, version as tmbVersion } from "../platform/index.ts";

export type RuntimeOptions = {
  /** Whether tmb runs as a compiled binary; defaults to Bun's entry point being embedded. */
  compiled?: boolean;
  platform?: NodeJS.Platform;
  /** The compiled tmb the script runs. */
  execPath?: string;
};

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * `places` with the folder of tmb's own `bun` last on the search path, writing that script first
 * when the running binary's path changed. Unchanged when there is none to give: tmb runs from
 * source, on Windows (code-graph looks for `bun.exe`, which no script can be), or the script cannot
 * be written, in which case the layer's note and doctor say that nothing ran the compiler.
 */
export function withBuiltinRuntime(places: CopyPlaces, options: RuntimeOptions = {}): CopyPlaces {
  if (!(options.compiled ?? isCompiledEntry(Bun.main)) || (options.platform ?? process.platform) === "win32") return places;
  try {
    const dir = path.resolve(places.stateDir, "typescript-process", tmbVersion, "runtime");
    const file = path.join(dir, "bun");
    // Run from its own folder: Bun loads the bunfig.toml and .env of the folder it starts in, and
    // the caller's folder is a repo whose files must not run or configure anything.
    const script = `#!/bin/sh\ncd ${quoted(dir)} && BUN_BE_BUN=1 exec ${quoted(options.execPath ?? process.execPath)} "$@"\n`;
    if (!runnable(file) || readFileSync(file, "utf8") !== script) {
      mkdirSync(dir, { recursive: true });
      // Written beside, then renamed, so a build running at once never starts a half-written script.
      const partial = `${file}.${process.pid}.tmp`;
      writeFileSync(partial, script);
      chmodSync(partial, 0o755);
      renameSync(partial, file);
    }
    return { ...places, searchPath: places.searchPath === "" ? dir : `${places.searchPath}${path.delimiter}${dir}` };
  } catch {
    return places;
  }
}

/** Whether a build at `places` finds a runtime for the TypeScript compiler: the user's, or tmb's own. Looks as code-graph does and starts nothing. */
export function hasJsRuntime(places: CopyPlaces, options: RuntimeOptions = {}): boolean {
  const suffix = (options.platform ?? process.platform) === "win32" ? ".exe" : "";
  return withBuiltinRuntime(places, options)
    .searchPath.split(path.delimiter)
    .some((folder) => folder !== "" && ["node", "bun"].some((name) => runnable(path.join(folder, `${name}${suffix}`))));
}

function runnable(file: string): boolean {
  try {
    const info = statSync(file);
    return info.isFile() && (process.platform === "win32" || (info.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}
