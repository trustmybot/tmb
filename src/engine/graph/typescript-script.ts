// The TypeScript compiler's process script for a compiled tmb. code-graph runs the compiler through an
// on-disk script, typescript-process.js, which a binary made by `bun build --compile` has nowhere (docs/RUST_MIGRATION.md
// in code-graph, "A host compiled into one binary"). scripts/build.ts embeds the platform package's script and the
// files it loads beside it as the virtual module `typescript-files.ts`; here they are extracted once to
// a folder keyed by tmb's version, and CODE_GRAPH_TYPESCRIPT_SCRIPT names the script.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import embedded from "./typescript-files.ts";
import { isCompiledEntry, keepFromChildren, programStateDir, runningName, version as tmbVersion } from "../platform/index.ts";

/** code-graph's TYPESCRIPT_SCRIPT_ENV: the file that runs the TypeScript compiler. A literal, since reading the package's own would load it. */
export const CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV = "CODE_GRAPH_TYPESCRIPT_SCRIPT";

/** The script's file name, which code-graph looks for. */
export const TYPESCRIPT_SCRIPT_FILE = "typescript-process.js";

/** The embedded files by the name each must have on disk (the script and the *.wasm files it loads beside itself), each valued by a path Bun can read. */
export type EmbeddedFiles = Record<string, string>;

/** The files scripts/build.ts embedded; none in a build that embedded none. */
export async function embeddedTypescriptFiles(): Promise<EmbeddedFiles> {
  return embedded;
}

export type TypescriptScriptOptions = {
  env?: NodeJS.ProcessEnv;
  /** Whether tmb runs as a compiled binary; defaults to Bun's entry point being embedded. */
  compiled?: boolean;
  embedded?: () => Promise<EmbeddedFiles>;
  /** Where the files are extracted; defaults to tmb's state folder, keyed by tmb's version. */
  dir?: string;
};

/**
 * Sets CODE_GRAPH_TYPESCRIPT_SCRIPT to an extracted typescript-process.js, for a compiled tmb, before
 * code-graph is imported. Does nothing when the variable is set already (the Human's value wins) or when
 * tmb is not compiled (a checkout finds the script in node_modules). The value is kept from the programs
 * tmb starts, as CODE_GRAPH_ADDON is. Returns the script's path, or null when none was set. When the
 * files cannot be embedded or written, TypeScript keeps its name-based edges and doctor says so, so
 * this does not throw.
 */
export async function provideTypescriptScript(options: TypescriptScriptOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  if (env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV]) return null;
  if (!(options.compiled ?? isCompiledEntry(Bun.main))) return null;
  try {
    const files = await (options.embedded ?? embeddedTypescriptFiles)();
    if (!(TYPESCRIPT_SCRIPT_FILE in files)) return null;
    const dir = options.dir ?? path.join(programStateDir(runningName(), env), "typescript-process", tmbVersion);
    mkdirSync(dir, { recursive: true });
    for (const [name, source] of Object.entries(files)) {
      const target = path.join(dir, name);
      const bytes = await Bun.file(source).bytes();
      // Compared by content, not size: a dirty local build keeps its version while its script changes.
      if (existsSync(target) && Buffer.compare(readFileSync(target), bytes) === 0) continue;
      // Written beside, then renamed, so a second tmb starting at once never runs a half-written script.
      const partial = `${target}.${process.pid}.tmp`;
      writeFileSync(partial, bytes);
      renameSync(partial, target);
    }
    const script = path.join(dir, TYPESCRIPT_SCRIPT_FILE);
    env[CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV] = script;
    keepFromChildren(CODE_GRAPH_TYPESCRIPT_SCRIPT_ENV, script);
    return script;
  } catch {
    return null;
  }
}
