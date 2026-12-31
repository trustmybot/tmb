import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { botobOn, configFilePath, openProjectStore, projectDbPath, readProjectSettings } from "../../engine/index.ts";
import { botobStateRoot, startAlone } from "../updates/index.ts";
import { hasBotobEnrollmentResult, isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
import { consumeBotobEnrollmentResult } from "./botob-lifecycle.ts";

export const BOTOB_COMPLETION_COMMAND = "complete-botob-enrollment";
const COMPLETION_WINDOW_MS = 15_000;
const COMPLETION_POLL_MS = 100;

type Completion = { stateDir: string; projectDir: string; hostSessionId: string; occurredMs: number };
type CompletionClock = { now?: () => number; sleep?: (ms: number) => Promise<void> };

export function startBotobCompletion(executable: string | null, request: Completion & { home: string }, start = startAlone): void {
  if (executable === null || !path.isAbsolute(executable)) return;
  const { stateDir, projectDir, hostSessionId, occurredMs, home } = request;
  start(executable, [BOTOB_COMPLETION_COMMAND, hostSessionId, String(occurredMs)], {
    HOME: home, TMB_STATE_DIR: stateDir, TMB_NO_UPDATE: "1",
  }, projectDir);
}

function isCanonicalFile(file: string): boolean {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && realpathSync(file) === file;
}

function enabledProject(projectDir: string): boolean {
  const record = projectDbPath(projectDir);
  return isCanonicalFile(record) && isCanonicalFile(configFilePath(path.dirname(record))) &&
    botobOn(readProjectSettings(projectDir));
}

export async function completeBotobEnrollment(
  { stateDir, projectDir, hostSessionId, occurredMs }: Completion,
  { now = Date.now, sleep = Bun.sleep }: CompletionClock = {},
): Promise<boolean> {
  const deadline = occurredMs + COMPLETION_WINDOW_MS;
  if (!isBotobEnrollmentSession(hostSessionId) || !Number.isSafeInteger(occurredMs) || occurredMs > now() ||
      deadline <= now() || !path.isAbsolute(stateDir) || !path.isAbsolute(projectDir)) return false;

  try {
    if (!enabledProject(projectDir)) return false;
    const managedDir = botobStateRoot(stateDir);
    for (let attempts = COMPLETION_WINDOW_MS / COMPLETION_POLL_MS; attempts > 0; attempts--) {
      const remaining = deadline - now();
      if (remaining <= 0) return false;
      if (hasBotobEnrollmentResult({ managedDir, sessionId: hostSessionId, scope: projectDir })) {
        if (!enabledProject(projectDir)) return false;
        const opened = openProjectStore(projectDir, { create: false });
        if (!opened.ok) return false;
        try {
          return consumeBotobEnrollmentResult(opened.store, { managedDir, projectDir, hostSessionId });
        } finally {
          opened.store.close();
        }
      }
      await sleep(Math.min(COMPLETION_POLL_MS, remaining));
    }
  } catch {
    return false;
  }
  return false;
}
