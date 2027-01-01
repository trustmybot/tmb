// Gives a main chat the unread posts of its BoToB groups at a prompt: after tmb's checks BoToB's shared program takes the place of the
// hook's process and writes the host's hook answer itself. Whatever a check leaves open gives nothing and is kept nowhere, as the posts
// stay unread and the next prompt asks again.
import { lstatSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { botobStateRoot } from "../updates/index.ts";
import { readDirectChat } from "./botob-direct-answer.ts";
import { type HandOver, handOverEnvironment, HOOK_LIMIT_MS, homeOfDirectChat, openedProject } from "./botob-direct-chat.ts";
import { isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
import { resolveBotobHome } from "./botob-home.ts";
import { enrollingStateDir } from "./botob-lifecycle.ts";
import { inspectBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

/** What BoToB makes in its data folder before the first group exists. */
const GROUPS_MARK = "groups-in-use";
const CAPABILITY = "group_unread";

type PostsPorts = { inspect?: typeof inspectBotobRuntime; now?: () => number };

/**
 * What takes the place of the hook's process to give its chat the unread posts, or null to do nothing. It reads no standard input,
 * writes no file and never looks at BoToB's writer lock, which a registration may hold at the same prompt. Without groups it starts no
 * process. `startedMs` is when the hook's process started. Never throws.
 */
export function prepareBotobGroupPosts(
  runtime: Runtime, adapter: HostAdapter, startedMs: number,
  { inspect = inspectBotobRuntime, now = Date.now }: PostsPorts = {},
): HandOver | null {
  const { botobEnrollment, botobGroupPosts, sessionIdVariable } = adapter;
  const { env } = runtime;
  const deadline = Math.floor(startedMs) + HOOK_LIMIT_MS;
  try {
    if (botobEnrollment === undefined || botobGroupPosts === undefined || sessionIdVariable === undefined) return null;
    const stateDir = enrollingStateDir(runtime, adapter);
    const hostSessionId = env[sessionIdVariable];
    if (stateDir === null || hostSessionId === undefined || !isBotobEnrollmentSession(hostSessionId)) return null;
    const home = homeOfDirectChat(runtime);
    if (home === null) return null;
    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder) return null;
    const { botobHome } = folder;
    if (lstatSync(path.join(botobHome, GROUPS_MARK), { throwIfNoEntry: false })?.isFile() !== true) return null;

    const opened = openedProject(runtime, adapter);
    if (opened === null) return null;
    const { projectDir, isOwnFolder } = opened;
    const recorded = readDirectChat({ projectDir, hostSessionId }, adapter.id, botobStateRoot(stateDir));
    if (recorded === null) return null;
    if (!recorded.isConfirmed) {
      const left = deadline - now();
      if (!isOwnFolder || left <= 0 || !botobEnrollment.isUserChat({ hostSessionId, projectDir, env, parentPid: runtime.ports.ppid }, left)) return null;
    }

    if (now() >= deadline) return null;
    const selected = inspect({ enabled: true, home, botobHome }, { deadline });
    if (selected.status !== "ready" || !selected.capabilities.includes(CAPABILITY) || now() >= deadline) return null;
    return {
      file: selected.executable,
      args: [selected.executable, "group-unread", "--hook", "--max-bytes", String(botobGroupPosts.maxBytes)],
      env: handOverEnvironment(runtime, { home, botobHome, hostSessionId, projectDir }),
    };
  } catch {
    return null;
  }
}
