// The installed program puts its code-graph in place, in a process of its own: once an update replaced
// that file, only it knows which code-graph it takes, and a download never holds up a server.
import { spawn, spawnSync } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { DOWNLOAD_TIMEOUT_MS } from "./release-channel.ts";
import { SHARED_BOTOB_LIMIT_MS } from "./shared-botob.ts";
import type { LookOutcome, Updater } from "./updater.ts";

/** The command that puts the program's code-graph in place; install.sh and install.ps1 name it too. */
export const PLACE_CODE_GRAPH = "place-code-graph";
/** Set to 1, it has that command install or update the shared BoToB too. */
export const PLACE_BOTOB_VARIABLE = "TMB_PLACE_BOTOB";

/** The download is about 22 MB, and another tmb may be at it already; this is what a tmb's own download is given too. */
export const PLACE_TIMEOUT_MS = DOWNLOAD_TIMEOUT_MS;
/** For a placing that also brings BoToB, which may wait for running sends. */
const PLACE_BOTH_TIMEOUT_MS = PLACE_TIMEOUT_MS + SHARED_BOTOB_LIMIT_MS;
/** The exit code of a build from before the command existed, as of any command a tmb does not know. */
const UNKNOWN_COMMAND_EXIT = 2;

/** What putting the code-graph in place did, in one line; `problem` says what failed. Both null when there was nothing to do. */
export type PlacedCodeGraph = { readonly done: string | null; readonly problem: string | null };

type Ended = { status: number | null; stdout: string; stderr: string; error?: Error };

function placedBy({ status, stdout, stderr, error }: Ended, limitMs = PLACE_TIMEOUT_MS): PlacedCodeGraph {
  // With an exit of 0, stderr says why no newer code-graph is in use.
  if (status === 0) return { done: [stdout, stderr].map((text) => text.trim()).filter(Boolean).join("\n") || null, problem: null };
  if (status === UNKNOWN_COMMAND_EXIT) return { done: null, problem: null };
  const late = status === null && (error === undefined || (error as NodeJS.ErrnoException).code === "ETIMEDOUT");
  return { done: null, problem: stderr.trim() || (late ? `it did not end within ${limitMs / 1000} seconds` : (error?.message ?? `it exited with code ${status}`)) };
}

type ApplyOptions = NonNullable<Parameters<Updater["apply"]>[0]>;

/** Swaps the kept build in, and has the program just installed bring the newest code-graph it takes. A failure of that never undoes or fails the update. */
export function applyUpdate(updater: Updater, options: ApplyOptions = {}, env: NodeJS.ProcessEnv = process.env): ReturnType<Updater["apply"]> & { codeGraph: PlacedCodeGraph; byAnother: boolean } {
  const applied = updater.apply(options);
  if (applied.outcome !== "applied") {
    // The other's install also drops the kept build, so there may be none left to wait with.
    const byAnother = applied.outcome === "waiting" || (applied.outcome === "none" && updater.installedByAnother);
    return { ...applied, codeGraph: { done: null, problem: null }, byAnother };
  }
  const ended = spawnSync(updater.options.target!, [PLACE_CODE_GRAPH, "--newest"], { encoding: "utf8", timeout: PLACE_BOTH_TIMEOUT_MS, env: { ...withoutHandOverVariables(env), [PLACE_BOTOB_VARIABLE]: "1" }, windowsHide: true });
  return { ...applied, codeGraph: placedBy({ ...ended, stdout: ended.stdout ?? "", stderr: ended.stderr ?? "" }, PLACE_BOTH_TIMEOUT_MS), byAnother: false };
}

/** Places code-graph in a detached process. After a self-update, also installs or updates the shared BoToB. */
export function startPlacingAlone(file: string, env: NodeJS.ProcessEnv, options: { newest: boolean }): void {
  startAlone(file, [PLACE_CODE_GRAPH, ...(options.newest ? ["--newest"] : [])],
    { ...env, [PLACE_BOTOB_VARIABLE]: options.newest ? "1" : undefined });
}

/** Runs the program at `file` with `args`, in `cwd` or this one's folder, in a process that outlives this one, writes nowhere and that nobody waits for. Returns its process id, or null when it did not start. */
export function startAlone(file: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd?: string): number | null {
  try {
    const child = spawn(file, args, { cwd, stdio: "ignore", detached: true, env: withoutHandOverVariables(env), windowsHide: true });
    child.once("error", () => {});
    child.unref();
    return child.pid ?? null;
  } catch {
    // Bun throws some of the errors Node emits. Either way, what did not start is tried again: a code-graph by the next call that needs one, a look at the next interval.
    return null;
  }
}

/**
 * Has the program installed at `file` put its code-graph in place; `onEnd` hears why it failed, or null.
 * The process has a group of its own: a host that gives up on this one, and ends its whole group, does
 * not cut the download short. This process may end before it, unless it `waits`.
 */
export function startPlacing(file: string, env: NodeJS.ProcessEnv, onEnd: (problem: string | null) => void, options: { waits?: boolean } = {}): void {
  const child = spawn(file, [PLACE_CODE_GRAPH], { stdio: ["ignore", "ignore", "pipe"], detached: true, timeout: PLACE_TIMEOUT_MS, env: withoutHandOverVariables(env), windowsHide: true });
  let stderr = "";
  let failed: Error | undefined;
  child.once("error", (error) => {
    failed = error;
    // A program that did not start has no exit to wait for.
    if (child.pid === undefined) onEnd(error.message);
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  child.once("close", (status) => {
    if (child.pid !== undefined) onEnd(placedBy({ status, stdout: "", stderr, error: failed }).problem);
  });
  if (options.waits === true) return;
  child.unref();
  (child.stderr as unknown as { unref?: () => void }).unref?.();
}

/** What a look for an update came to once `applyUpdate` ran; null when another tmb installs a build, or did meanwhile, and so keeps its own outcome. */
export function installOutcome({ outcome, version, reason, codeGraph, byAnother }: ReturnType<typeof applyUpdate>): LookOutcome | null {
  if (byAnother) return null;
  if (outcome === "applied") return { outcome: "installed", version, ...codeGraphError(codeGraph.problem) };
  return { outcome: "failed", version, error: `${version ?? "the newer build"} was not installed: ${reason ?? "it is no longer kept"}` };
}

export function codeGraphError(problem: string | null): Pick<LookOutcome, "codeGraphError"> {
  return problem === null ? {} : { codeGraphError: problem };
}
