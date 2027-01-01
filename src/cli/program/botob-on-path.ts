// Which `btb` a shell runs. A `btb` starts its server from its own file, so another copy that the PATH finds
// first also decides the version of the servers. tmb names that copy, and neither runs nor changes it.
import path from "node:path";
import { sharedBotobProgram } from "../updates/index.ts";
import { botobFileProblem } from "./botob-runtime.ts";
import { real, whichOn } from "./path-lookup.ts";

export type BotobOnPath = { state: "shared" } | { state: "none" } | { state: "another"; summary: string; remedy: string };

/** The first `btb` on `searchPath` against the shared program below `home`; null while that one is missing. */
export function botobOnPath(home: string, searchPath: string, platform: NodeJS.Platform): BotobOnPath | null {
  if (botobFileProblem(home)?.code === "program_missing") return null;
  const first = whichOn("btb", searchPath, platform);
  if (first === null) return { state: "none" };
  if (real(first) === real(sharedBotobProgram(home))) return { state: "shared" };
  return {
    state: "another",
    summary: `the first \`btb\` on the PATH is another file, \`${first}\`: commands typed as \`btb\`, and the servers they start, use that one and not tmb's \`~/.local/bin/btb\``,
    remedy: `put \`~/.local/bin\` before \`${path.dirname(first)}\` on the PATH, or remove \`${first}\` if you no longer need it`,
  };
}
