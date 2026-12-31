import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { botobOn, configFilePath, openProjectStore, projectDbPath, readProjectSettings } from "../../engine/index.ts";
import { botobStateRoot, startAlone } from "../updates/index.ts";
import { hasBotobEnrollmentResult, isBotobEnrollmentNonce, isBotobEnrollmentSession, type BotobEnrollmentAttempt } from "./botob-enrollment-helper.ts";
import { consumeBotobEnrollmentResult } from "./botob-lifecycle.ts";

export const BOTOB_COMPLETION_COMMAND = "complete-botob-enrollment";
const COMPLETION_WINDOW_MS = 15_000;
const COMPLETION_POLL_MS = 100;

type Completion = { stateDir: string; projectDir: string; hostSessionId: string; botobHome: string } & BotobEnrollmentAttempt;
type CompletionClock = { now?: () => number; sleep?: (ms: number) => Promise<void> };

export function startBotobCompletion(executable: string | null, request: Completion & { home: string }, start = startAlone): void {
  if (executable === null || !path.isAbsolute(executable)) return;
  const { stateDir, projectDir, hostSessionId, occurredMs, nonce, home, botobHome } = request;
  start(executable, [BOTOB_COMPLETION_COMMAND, hostSessionId, String(occurredMs), nonce], {
    HOME: home, BTB_HOME: botobHome, TMB_STATE_DIR: stateDir, TMB_NO_UPDATE: "1",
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
  { stateDir, projectDir, hostSessionId, occurredMs, nonce, botobHome }: Completion,
  { now = Date.now, sleep = Bun.sleep }: CompletionClock = {},
): Promise<boolean> {
  const deadline = occurredMs + COMPLETION_WINDOW_MS;
  if (!path.isAbsolute(botobHome) || !isBotobEnrollmentNonce(nonce) || !isBotobEnrollmentSession(hostSessionId) || !Number.isSafeInteger(occurredMs) || occurredMs > now() ||
      deadline <= now() || !path.isAbsolute(stateDir) || !path.isAbsolute(projectDir)) return false;

  try {
    if (!enabledProject(projectDir)) return false;
    const managedDir = botobStateRoot(stateDir);
    const address = { managedDir, sessionId: hostSessionId, scope: projectDir, botobHome };
    const attempt = { nonce, occurredMs };
    for (let attempts = COMPLETION_WINDOW_MS / COMPLETION_POLL_MS; attempts > 0; attempts--) {
      const remaining = deadline - now();
      if (remaining <= 0) return false;
      if (hasBotobEnrollmentResult(address, attempt)) {
        if (!enabledProject(projectDir)) return false;
        const opened = openProjectStore(projectDir, { create: false });
        if (!opened.ok) return false;
        try {
          if (consumeBotobEnrollmentResult(opened.store, { managedDir, projectDir, hostSessionId, botobHome }, attempt)) return true;
        } finally {
          opened.store.close();
        }
        if (!hasBotobEnrollmentResult(address, attempt)) return false;
      }
      await sleep(Math.min(COMPLETION_POLL_MS, remaining));
    }
  } catch {
    return false;
  }
  return false;
}
