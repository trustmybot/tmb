// The installed program runs doctor's quick checks in a project after an update, in a process of its
// own: once an update replaced that file, only its checks are the ones that count.
import { spawnSync } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";

/** The option of `doctor` that runs only the quick checks. */
export const QUICK_FLAG = "quick";

const QUICK_CHECKS_TIMEOUT_MS = 30_000;

/** What the quick checks of the program at `file` find in `projectDir`, as it prints them; null when they find nothing, or it does not know them, fails or does not end in time. */
export function installedQuickChecks(file: string, projectDir: string, env: NodeJS.ProcessEnv, timeout: number = QUICK_CHECKS_TIMEOUT_MS): string | null {
  const ended = spawnSync(file, ["doctor", `--${QUICK_FLAG}`], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, env: withoutHandOverVariables(env), windowsHide: true });
  return ended.status === 0 ? ended.stdout.trim() || null : null;
}
