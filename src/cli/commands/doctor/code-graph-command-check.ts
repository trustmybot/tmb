// The machine's check of the `code-graph` command that comes with tmb: whether it is in place, whose
// the one there is, which one the PATH finds first, whether the one in use was chosen by name, what this program refused and which sessions could
// not move to the one in use. Only a missing, damaged or unusable one of
// tmb's own is put back; another program's or the user's is named and left alone.
import { type CodeGraphStanding, codeGraphStanding, codeGraphState, type CodeGraphState, placeCodeGraph, whereItLeads } from "../../code-graph-command/index.ts";
import { real, whichOn } from "../../program/index.ts";
import { sessionEntries } from "../../updates/index.ts";
import { finding } from "./program-checks.ts";
import { CODE_GRAPH_COMMAND_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type Installed = Exclude<CodeGraphState, { state: "not-installed-by-this-tmb" }>;

const installOf = (env: DoctorEnv) => ({ version: env.version, target: env.installed, stateDir: env.stateDir, program: env.program });

/** The line for the newest code-graph this tmb refused that is newer than the one in use; null when there is none. */
export function refusedCodeGraphLine(env: DoctorEnv): string | null {
  return codeGraphStanding(installOf(env), env.codeGraph).refused[0] ?? null;
}

const refusedFix = (env: DoctorEnv) => ({ say: `a newer tmb or code-graph; \`${env.program.name} update\` brings both` });

/** That refusal as a finding, for the quick checks, which leave the check of the command out. */
export function refusedCodeGraphFinding(env: DoctorEnv): Finding[] {
  const line = refusedCodeGraphLine(env);
  return line === null ? [] : [finding(CODE_GRAPH_COMMAND_CHECK, { status: "warn", summary: line, fix: refusedFix(env) })];
}

export function codeGraphCommandCheck(env: DoctorEnv): Finding {
  const install = installOf(env);
  const found = codeGraphState(install, env.codeGraph);
  const standing = codeGraphStanding(install, env.codeGraph);
  const lines = [...(standing.chosen === null ? [] : [standing.chosen]), ...standing.refused, ...stuckSessions(env, standing)];
  if (found.state !== "not-installed-by-this-tmb") lines.unshift(...otherOnPath(env, found));
  const details = lines.length === 0 ? {} : { details: lines };
  if (found.state === "not-installed-by-this-tmb" || found.state === "whole" || found.state === "another-tmbs" || found.state === "users") {
    const summary = found.state === "not-installed-by-this-tmb" ? found.reason : inPlace(found);
    if (standing.refused.length === 0) return finding(CODE_GRAPH_COMMAND_CHECK, { status: "ok", summary, ...details });
    return finding(CODE_GRAPH_COMMAND_CHECK, { status: "warn", summary, ...details, fix: refusedFix(env) });
  }
  return finding(CODE_GRAPH_COMMAND_CHECK, {
    status: "warn",
    summary: `${found.version === null ? "code-graph" : `code-graph ${found.version}`}, which comes with ${env.program.name}, is ${found.state}: ${found.detail}`,
    ...details,
    fix: {
      say: `put it back with \`${env.program.name} doctor --fix\``,
      // It deletes nothing of the user's, so doctor does not ask.
      confirm: false,
      about: "missing",
      label: "The code-graph command",
      detail: "Put the code-graph command that comes with tmb back",
      where: found.link ?? env.stateDir,
      touches: [found.state, found.version ?? ""],
      apply: async () => {
        try {
          return (await placeCodeGraph(install, env.codeGraph)).done ?? "The code-graph command is in place already.";
        } catch (error) {
          throw new Error(`${error instanceof Error ? error.message : String(error)}. Run \`${env.program.name} update\` to try again.`);
        }
      },
    },
  });
}

/** A line for each running session of this build that could not move to the code-graph in use. */
function stuckSessions(env: DoctorEnv, { inUse }: CodeGraphStanding): string[] {
  if (inUse === null) return [];
  const stuck = sessionEntries(env.stateDir).filter((entry) => entry.build === env.version && entry.moveError !== null && entry.codeGraph !== null && entry.codeGraph !== inUse && env.isRunning(entry.pid));
  return stuck.map((entry) => `the session in ${entry.project} (process ${entry.pid}) stays on code-graph ${entry.codeGraph}: it could not move to ${inUse}: ${entry.moveError}`);
}

function inPlace(found: Exclude<Installed, { state: "missing" | "damaged" | "unusable" }>): string {
  if (found.state === "whole") return `code-graph ${found.version} is in place at ${found.link}`;
  if (found.state === "another-tmbs") return `${found.link} runs code-graph ${found.version || "(version unknown)"} of ${found.program ?? "another tmb program"}, no older than ${found.inUse}, which this program uses`;
  const leadsTo = found.leadsTo === found.link ? "" : `, which leads to ${found.leadsTo},`;
  return `${found.link}${leadsTo} is a code-graph you installed${versionNote(found.version)}; tmb leaves it alone and did not link its own ${found.inUse}`;
}

/** For an install: the lines that say the `code-graph` command is not this program's own, but the user's or another tmb program's. */
export function otherCommandLines(env: Pick<DoctorEnv, "path" | "platform">, found: CodeGraphState): string[] {
  if (found.state === "not-installed-by-this-tmb") return [];
  return [...(found.state === "users" || found.state === "another-tmbs" ? [inPlace(found)] : []), ...otherOnPath(env, found)];
}

function versionNote(version: string | null): string {
  return version === null ? "" : `, version ${version}`;
}

/** The line for a `code-graph` the PATH finds before the one at tmb's link; none when it is that one, or none is found. */
function otherOnPath(env: Pick<DoctorEnv, "path" | "platform">, found: Installed): string[] {
  const first = whichOn("code-graph", env.path, env.platform, [".exe", ".cmd"]);
  if (first === null || found.link === null || real(first) === real(found.link)) return [];
  const tmbs = (found.state === "users" ? found.inUse : found.version) ?? "missing";
  return [`the code-graph on the PATH is another one, ${first}${versionNote(whereItLeads(first).version)}; tmb's is ${tmbs}. tmb leaves it alone`];
}
