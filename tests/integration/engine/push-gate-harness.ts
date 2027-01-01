// What the push gate tests share: tmb run as separate processes in a scratch folder, a push typed
// by hand through git's pre-push hook, and the push decisions the record holds. Each test file
// makes its own with pushGateProcesses and calls cleanup after its tests.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/index.ts";
import { tmbProcesses } from "../../lib/tmb-processes.ts";
import { allowedGateCallsOf, gateDecisionsOf } from "../../lib/record-rows.ts";

/** tmb's processes in a scratch folder named by `prefix`, with the push helpers that use them. */
export function pushGateProcesses(prefix: string) {
  const processes = tmbProcesses(prefix);
  const { env } = processes;

  /** A push typed by hand: git runs the pre-push hook; returns its exit status and what it said. */
  function push(project: string, ...args: string[]) {
    const result = spawnSync("git", ["push", ...args], { cwd: project, env, encoding: "utf8", timeout: 60_000 });
    return { status: result.status, stderr: result.stderr };
  }

  function hookFile(project: string): string {
    return path.join(project, ".git", "hooks", "pre-push");
  }

  /** The pushes the gate refused, and the newest it allowed of each pusher. */
  function pushDecisions(project: string) {
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      return {
        refused: gateDecisionsOf(opened.store).filter((decision) => JSON.parse(decision.event).type === "before-push"),
        allowedOf: allowedGateCallsOf(opened.store).filter((call) => call.type === "before-push").map((call) => call.role),
      };
    } finally {
      opened.store.close();
    }
  }

  return { ...processes, push, hookFile, pushDecisions };
}
