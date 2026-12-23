// The machine's check of the `code-graph` command that comes with tmb: whether it is in place, whose
// the one there is, and which one the PATH finds first. Only a missing, damaged or unusable one of
// tmb's own is put back; another program's or the user's is named and left alone.
import { codeGraphState, type CodeGraphState, placeCodeGraph, whereItLeads } from "../../code-graph-command/index.ts";
import { finding, real, whichOn } from "./program-checks.ts";
import { CODE_GRAPH_COMMAND_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type Installed = Exclude<CodeGraphState, { state: "not-installed-by-this-tmb" }>;

export function codeGraphCommandCheck(env: DoctorEnv): Finding {
  const install = { version: env.version, target: env.installed, stateDir: env.stateDir, program: env.program };
  const found = codeGraphState(install, env.codeGraph);
  if (found.state === "not-installed-by-this-tmb") return finding(CODE_GRAPH_COMMAND_CHECK, { status: "ok", summary: found.reason });
  const other = otherOnPath(env, found);
  const details = other === null ? {} : { details: [other] };
  if (found.state === "whole" || found.state === "another-tmbs" || found.state === "users") return finding(CODE_GRAPH_COMMAND_CHECK, { status: "ok", summary: inPlace(found), ...details });
  return finding(CODE_GRAPH_COMMAND_CHECK, {
    status: "warn",
    summary: `${found.version === null ? "code-graph" : `code-graph ${found.version}`}, which comes with ${env.program.name}, is ${found.state}: ${found.detail}`,
    ...details,
    fix: {
      say: `put it back with \`${env.program.name} doctor --fix\``,
      // It deletes nothing of the user's, so doctor does not ask.
      confirm: false,
      apply: async () => (await placeCodeGraph(install, env.codeGraph)).done ?? "The code-graph command is in place already.",
    },
  });
}

function inPlace(found: Exclude<Installed, { state: "missing" | "damaged" | "unusable" }>): string {
  if (found.state === "whole") return `code-graph ${found.version} is in place at ${found.link}`;
  if (found.state === "another-tmbs") return `${found.link} runs code-graph ${found.version || "(version unknown)"} of ${found.program ?? "another tmb program"}, no older than this program's own`;
  const leadsTo = found.leadsTo === found.link ? "" : `, which leads to ${found.leadsTo},`;
  return `${found.link}${leadsTo} is a code-graph you installed${versionNote(found.version)}; tmb leaves it alone and did not link its own ${found.inUse}`;
}

function versionNote(version: string | null): string {
  return version === null ? "" : `, version ${version}`;
}

/** The line for a `code-graph` the PATH finds before the one at tmb's link; null when it is that one, or none is found. */
function otherOnPath(env: DoctorEnv, found: Installed): string | null {
  const first = whichOn("code-graph", env.path, env.platform, [".exe", ".cmd"]);
  if (first === null || found.link === null || real(first) === real(found.link)) return null;
  const tmbs = (found.state === "users" ? found.inUse : found.version) ?? "missing";
  return `the code-graph on the PATH is another one, ${first}${versionNote(whereItLeads(first).version)}; tmb's is ${tmbs}. tmb leaves it alone`;
}
