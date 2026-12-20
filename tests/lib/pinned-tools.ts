// The test setup's install of the tools type-based resolution loads from tmb's tools folder (the
// @trustmybot/code-graph package's docs/CODE_GRAPH.md, "Where a language's tool comes from"): the
// TypeScript compiler and pyright, each at the package's pin. code-graph's Rust core downloads each
// one itself, checked against the digest its build carries, into the tools folder of the state
// folder it is given; it takes no fetch from the caller. So the setup installs into a cache state
// folder kept in the test machine's temporary files, and copies the cache's tools folder into the
// state folder the tests run with (isolate-state.ts sets it), the one the find order reads. The first
// run downloads; a later run finds the tools in the cache and downloads nothing. The tests that build
// a type-based graph call it first; nothing else downloads.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installTool, languageNamed, machinePlaces, toolRows } from "../../src/engine/graph/index.ts";

/** The languages whose tool tmb installs for type-based resolution to load from its tools folder. */
const PINNED = ["typescript", "python"] as const;

/** The tools folder inside a state folder (code-graph's TOOLS_FOLDER, which its entry file does not export). */
const toolsFolder = (stateDir: string): string => path.join(stateDir, "tools");

/** The cache state folder kept between runs: TMB_TOOL_CACHE, else a folder of the temporary files. */
const cacheStateDir = (): string => process.env.TMB_TOOL_CACHE ?? path.join(tmpdir(), "tmb-test-tool-cache");

let installing: Promise<void> | undefined;

/** Installs each pinned tool the find order does not find yet, from the cache when it holds it; throws when one cannot be installed. */
export function installPinnedTools(): Promise<void> {
  installing ??= (async () => {
    const places = machinePlaces();
    const cache = { ...places, stateDir: cacheStateDir() };
    const copyCache = () => cpSync(toolsFolder(cache.stateDir), toolsFolder(places.stateDir), { recursive: true, verbatimSymlinks: true });
    const missing = (language: string) => toolRows([language], places)[0]?.whose === "missing";
    if (PINNED.some(missing) && existsSync(toolsFolder(cache.stateDir))) copyCache();
    for (const language of PINNED.filter(missing)) {
      const copy = languageNamed(language)?.tool?.copy;
      if (copy === undefined) throw new Error(`the code graph has no tool for ${language}`);
      mkdirSync(cache.stateDir, { recursive: true });
      const result = await installTool(copy, { places: cache });
      if ("failed" in result) throw new Error(`the test setup could not install ${"library" in copy ? copy.library : copy.what}: ${result.failed}`);
      copyCache();
      if (missing(language)) throw new Error(`the test setup installed ${language}'s tool into ${cache.stateDir}, but the find order does not find the copy in ${places.stateDir}`);
    }
  })();
  return installing;
}
