// The code-graph a tmb program brings, for the tests of src/engine, which import nothing of src/cli themselves.
import path from "node:path";
import { bringCopy } from "../../src/cli/code-graph-command/bring.ts";
import type { CodeGraphReleases } from "./code-graph-release.ts";

/** Brings a code-graph from `releases` into `stateDir` as tmb-dev at `version` does, whose check refuses the code-graph versions of `refuses`. */
export async function bringCheckedCodeGraph(releases: CodeGraphReleases, stateDir: string, version: string, refuses: readonly string[]): Promise<void> {
  const check = async (dir: string) => (refuses.includes(path.basename(dir)) ? "it is broken" : null);
  await bringCopy({ version, target: path.join(stateDir, "tmb-dev"), stateDir }, { env: releases.env(), check }, { newest: true });
}
