// The installed program puts its own code-graph command in place, in a process of its own: only that
// file carries the matching version once an update replaced it, and unpacking never holds up a server.
import { spawn, spawnSync } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";
import type { Updater } from "./updater.ts";

/** The command that puts the program's code-graph command in place; install.sh and install.ps1 name it too. */
export const PLACE_CODE_GRAPH = "place-code-graph";

/** Unpacking takes about a second; macOS may first scan a program it has not run before. */
const PLACE_TIMEOUT_MS = 30_000;
/** The exit code of a build from before the command existed, as of any command a tmb does not know. */
const UNKNOWN_COMMAND_EXIT = 2;

/** What putting the code-graph command in place did, in one line; `problem` says why it failed. Both null when there was nothing to do. */
export type PlacedCodeGraph = { readonly done: string | null; readonly problem: string | null };

type Ended = { status: number | null; stdout: string; stderr: string; error?: Error };

function placedBy({ status, stdout, stderr, error }: Ended): PlacedCodeGraph {
  if (status === 0) return { done: stdout.trim() || null, problem: null };
  if (status === UNKNOWN_COMMAND_EXIT) return { done: null, problem: null };
  const late = status === null && (error === undefined || (error as NodeJS.ErrnoException).code === "ETIMEDOUT");
  return { done: null, problem: stderr.trim() || (late ? `it did not end within ${PLACE_TIMEOUT_MS / 1000} seconds` : (error?.message ?? `it exited with code ${status}`)) };
}

type ApplyOptions = NonNullable<Parameters<Updater["apply"]>[0]>;

/** Swaps the kept build in, and has the program just installed put its code-graph command in place. A failure of that never undoes or fails the update. */
export function applyUpdate(updater: Updater, options: ApplyOptions = {}, env: NodeJS.ProcessEnv = process.env): ReturnType<Updater["apply"]> & { codeGraph: PlacedCodeGraph } {
  const applied = updater.apply(options);
  if (applied.outcome !== "applied") return { ...applied, codeGraph: { done: null, problem: null } };
  const ended = spawnSync(updater.options.target!, [PLACE_CODE_GRAPH], { encoding: "utf8", timeout: PLACE_TIMEOUT_MS, env: withoutHandOverVariables(env), windowsHide: true });
  return { ...applied, codeGraph: placedBy({ ...ended, stdout: ended.stdout ?? "", stderr: ended.stderr ?? "" }) };
}

/** Has the program installed at `file` put its code-graph command in place, without waiting: neither the caller nor its exit does. `onProblem` hears why it failed. */
export function startPlacing(file: string, env: NodeJS.ProcessEnv, onProblem: (problem: string) => void): void {
  const child = spawn(file, [PLACE_CODE_GRAPH], { stdio: ["ignore", "ignore", "pipe"], timeout: PLACE_TIMEOUT_MS, env: withoutHandOverVariables(env), windowsHide: true });
  let stderr = "";
  let failed: Error | undefined;
  child.once("error", (error) => {
    failed = error;
    // A program that did not start has no exit to wait for.
    if (child.pid === undefined) onProblem(error.message);
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  child.once("close", (status) => {
    if (child.pid === undefined) return;
    const { problem } = placedBy({ status, stdout: "", stderr, error: failed });
    if (problem !== null) onProblem(problem);
  });
  child.unref();
  (child.stderr as unknown as { unref?: () => void }).unref?.();
}
