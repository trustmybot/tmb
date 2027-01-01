import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { openProjectStore, projectDbPath } from "../../engine/index.ts";
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import { botobStateRoot, startAlone } from "../updates/index.ts";
import { hasBotobEnrollmentResult, isBotobEnrollmentNonce, isBotobEnrollmentSession, type BotobEnrollmentAttempt } from "./botob-enrollment-helper.ts";
import { directEnrollmentAnswers, type EnrollmentAnswer, readDirectChat, recordEnrollmentAnswer } from "./botob-direct-answer.ts";
import { consumeBotobEnrollmentResult } from "./botob-lifecycle.ts";
import { ChatRefusal, type RefusalReason } from "./botob-refusals.ts";

export const BOTOB_COMPLETION_COMMAND = "complete-botob-enrollment";
const RESULT_WINDOW_MS = 15_000;
/** For a result that has arrived: longer than one pass of comment wakes holds the writer lock. */
const STORE_WINDOW_MS = 60_000;
const COMPLETION_POLL_MS = 100;

type Completion = { stateDir: string; projectDir: string; hostSessionId: string; botobHome: string } & BotobEnrollmentAttempt;
type CompletionClock = { now?: () => number; sleep?: (ms: number) => Promise<void> };

export function startBotobCompletion(executable: string | null, request: Completion & { home: string }, start = startAlone): boolean {
  if (executable === null || !path.isAbsolute(executable)) return false;
  const { stateDir, projectDir, hostSessionId, occurredMs, nonce, home, botobHome } = request;
  return start(executable, [BOTOB_COMPLETION_COMMAND, hostSessionId, String(occurredMs), nonce], {
    HOME: home, BTB_HOME: botobHome, TMB_STATE_DIR: stateDir, TMB_NO_UPDATE: "1",
  }, projectDir) !== null;
}

function isCanonicalFile(file: string): boolean {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && realpathSync(file) === file;
}

const hasRecord = (projectDir: string): boolean => isCanonicalFile(projectDbPath(projectDir));

/** Waits for what the shared program writes into its own answer file, records the binding or why there is none, and removes the file. The hook kept the try as one without an answer. */
async function completeDirectEnrollment(answer: EnrollmentAnswer, refusal: ChatRefusal, { projectDir, managedDir, occurredMs }: { projectDir: string; managedDir: string; occurredMs: number }, { now, sleep }: Required<CompletionClock>): Promise<boolean> {
  // BoToB can refuse a prompt of a chat that it registered a moment before, which is no failure of that chat.
  const fail = (reason: RefusalReason) => {
    if (readDirectChat({ projectDir, hostSessionId: answer.hostSessionId }, answer.host.id, managedDir)?.isConfirmed === true) refusal.clear();
    else refusal.explain(occurredMs, reason);
  };
  try {
    for (let attempts = STORE_WINDOW_MS / COMPLETION_POLL_MS; attempts > 0; attempts--) {
      const found = answer.read();
      if (found.state === "refused") {
        fail(found.reason);
        return false;
      }
      const remaining = occurredMs + (found.state === "bound" ? STORE_WINDOW_MS : RESULT_WINDOW_MS) - now();
      if (remaining <= 0) {
        if (found.state === "waiting") fail("no_answer");
        return false;
      }
      if (found.state === "bound") {
        const saved = hasRecord(projectDir) ? recordEnrollmentAnswer(projectDir, answer, found) : "not_recorded";
        if (saved === "saved") refusal.clear();
        else fail(saved === "busy" ? "not_recorded" : saved);
        if (saved !== "busy") return saved === "saved";
      }
      await sleep(Math.min(COMPLETION_POLL_MS, remaining));
    }
    return false;
  } finally {
    answer.remove();
  }
}

export async function completeBotobEnrollment(
  { stateDir, projectDir, hostSessionId, occurredMs, nonce, botobHome }: Completion,
  { now = Date.now, sleep = Bun.sleep }: CompletionClock = {},
): Promise<boolean> {
  if (!path.isAbsolute(botobHome) || !isBotobEnrollmentNonce(nonce) || !isBotobEnrollmentSession(hostSessionId) || !Number.isSafeInteger(occurredMs) || occurredMs > now() ||
      occurredMs + STORE_WINDOW_MS <= now() || !path.isAbsolute(stateDir) || !path.isAbsolute(projectDir)) return false;

  try {
    if (!hasRecord(projectDir)) return false;
    const managedDir = botobStateRoot(stateDir);
    // The hook made the answer file before it started this process, so the file tells which way the chat registers.
    const direct = directEnrollmentAnswers(managedDir, hostSessionId, nonce, HOST_ADAPTERS).find((answer) => answer.exists());
    if (direct !== undefined) return await completeDirectEnrollment(direct, new ChatRefusal(managedDir, direct.host.id, hostSessionId), { projectDir, managedDir, occurredMs }, { now, sleep });
    const address = { managedDir, sessionId: hostSessionId, scope: projectDir, botobHome };
    const attempt = { nonce, occurredMs };
    for (let attempts = STORE_WINDOW_MS / COMPLETION_POLL_MS; attempts > 0; attempts--) {
      const hasArrived = hasBotobEnrollmentResult(address, attempt);
      const remaining = occurredMs + (hasArrived ? STORE_WINDOW_MS : RESULT_WINDOW_MS) - now();
      if (remaining <= 0) return false;
      if (hasArrived) {
        if (!hasRecord(projectDir)) return false;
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
