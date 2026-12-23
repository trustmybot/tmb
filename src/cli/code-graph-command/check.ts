// Runs the check of a downloaded code-graph (src/engine/graph/check-copy.ts) in a process of its own:
// this tmb, started again with `place-code-graph --check`, so a crash or a hang in the addon ends there.
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeCodeGraphSample, withoutHandOverVariables } from "../../engine/index.ts";
import { PLACE_CODE_GRAPH } from "../updates/index.ts";
import { discard } from "./link.ts";

/** place-code-graph's hidden flag: check the code-graph in the folder it names, on the sample repo the argument after it names. */
export const CHECK_FLAG = "check";

/** The check takes about a second; macOS may first scan files it has not run before. */
const CHECK_TIMEOUT_MS = 60_000;

/** What code-graph reads to find its files, which the check must take from the folder alone, and git its repo. */
const HIDDEN_FROM_THE_CHECK = ["CODE_GRAPH_ADDON", "CODE_GRAPH_TYPESCRIPT_SCRIPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"];

/**
 * Why the code-graph in `copy` cannot be used by the tmb that `command` runs; null when it passed.
 * Throws when it could not be checked, which says nothing of the copy.
 */
export async function checkInOwnProcess(command: readonly string[], copy: string, timeoutMs: number = CHECK_TIMEOUT_MS): Promise<string | null> {
  const scratch = mkdtempSync(path.join(tmpdir(), "tmb-code-graph-check-"));
  try {
    const sample = path.join(scratch, "sample");
    makeCodeGraphSample(sample);
    const env: NodeJS.ProcessEnv = { ...withoutHandOverVariables(process.env), TMB_STATE_DIR: path.join(scratch, "state") };
    for (const name of HIDDEN_FROM_THE_CHECK) delete env[name];
    // A file, not a pipe: a program the addon started could hold a pipe open past the check's end.
    const said = path.join(scratch, "said");
    const output = openSync(said, "w");
    let ended: { status: number | null; signal: NodeJS.Signals | null };
    try {
      ended = await new Promise((resolve, reject) => {
        const child = spawn(command[0]!, [...command.slice(1), PLACE_CODE_GRAPH, `--${CHECK_FLAG}`, copy, sample], { cwd: scratch, env, stdio: ["ignore", "ignore", output], timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true });
        child.once("error", reject);
        child.once("exit", (status, signal) => resolve({ status, signal }));
      });
    } finally {
      closeSync(output);
    }
    if (ended.status === 0) return null;
    // A crash may print a long report; what went wrong comes last.
    const reason = readFileSync(said, "utf8").replace(/\s+/g, " ").trim().slice(-500);
    return reason || (ended.signal === "SIGKILL" ? `its check did not end within ${timeoutMs / 1000} seconds` : `its check ended with ${ended.signal ?? `exit code ${ended.status}`}`);
  } finally {
    discard(scratch);
  }
}
