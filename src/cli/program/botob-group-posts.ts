// Gives a main chat the unread posts of its BoToB groups at a prompt: after tmb's checks BoToB's shared program, or on Codex tmb's
// native helper that starts it, takes the place of the hook's process, and BoToB writes the host's hook answer itself. Whatever a check leaves open gives nothing and is kept nowhere, as the posts
// stay unread and the next prompt asks again.
import { lstatSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { botobStateRoot } from "../updates/index.ts";
import { readDirectChat } from "./botob-direct-answer.ts";
import { type HandOver, handOverEnvironment, HOOK_LIMIT_MS, homeOfDirectChat, openedProject } from "./botob-direct-chat.ts";
import { botobGroupPostsHandoff, isBotobEnrollmentSession, isEnrollmentApproved, removeFile } from "./botob-enrollment-helper.ts";
import { resolveBotobHome } from "./botob-home.ts";
import { enrollingStateDir, withProvenCodexChat } from "./botob-lifecycle.ts";
import { type BotobRuntime, inspectBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

/** What BoToB makes in its data folder before the first group exists. */
const GROUPS_MARK = "groups-in-use";
export const GROUP_POSTS_CAPABILITY = "group_unread";

/** Whether BoToB's data folder says that there are groups; false when it cannot be read. */
export function hasBotobGroups(botobHome: string): boolean {
  try {
    return lstatSync(path.join(botobHome, GROUPS_MARK)).isFile();
  } catch {
    return false;
  }
}
const canGivePosts = (selected: BotobRuntime): selected is Extract<BotobRuntime, { status: "ready" }> =>
  selected.status === "ready" && selected.capabilities.includes(GROUP_POSTS_CAPABILITY);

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
    if (!hasBotobGroups(botobHome)) return null;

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
    if (!canGivePosts(selected) || now() >= deadline) return null;
    return {
      file: selected.executable,
      args: [selected.executable, "group-unread", "--hook", "--max-bytes", String(botobGroupPosts.maxBytes)],
      env: handOverEnvironment(runtime, { home, botobHome, hostSessionId, projectDir }),
    };
  } catch {
    return null;
  }
}

type CodexPostsPorts = PostsPorts & { trustedParent?: (ppid: number) => boolean; handoff?: typeof botobGroupPostsHandoff };

/**
 * As prepareBotobGroupPosts, for Codex, whose chat BoToB proves by tmb's approved native helper as its parent: that helper takes the place
 * of the hook's process. `stdinText` is the hook's event, and `shared` marks the hook all projects share. Never throws.
 */
export function prepareCodexGroupPosts(
  runtime: Runtime, adapter: HostAdapter, stdinText: string, shared: boolean, startedMs: number,
  { inspect = inspectBotobRuntime, now = Date.now, trustedParent, handoff = botobGroupPostsHandoff }: CodexPostsPorts = {},
): HandOver | null {
  const { botobGroupPosts } = adapter;
  if (botobGroupPosts === undefined) return null;
  // The helper counts its own limit from this time too, so its proofs are within tmb's part.
  const occurredMs = Math.floor(startedMs);
  const deadline = occurredMs + HOOK_LIMIT_MS;
  const mayAct = (botobHome: string) => hasBotobGroups(botobHome) && !(shared && adapter.sharedHookStaysSilent?.(stdinText) === true);
  try {
    return withProvenCodexChat(runtime, adapter, botobGroupPosts.hook, stdinText, ({ stateDir, home, botobHome, hook, helperEnv, isStillProven, projectDir, hostSessionId }) => {
      const managedDir = botobStateRoot(stateDir);
      if (!isEnrollmentApproved(managedDir, projectDir, botobHome) || now() >= deadline) return null;
      const selected = inspect({ enabled: true, home, botobHome }, { deadline });
      if (!canGivePosts(selected) || !isStillProven() || now() >= deadline) return null;
      const next = handoff({
        managedDir, home, executable: selected.executable, scope: projectDir, botobHome,
        sessionId: hostSessionId, occurredMs, rollout: hook.rollout, maxBytes: botobGroupPosts.maxBytes,
      });
      return next && { file: next.helper, args: next.args, env: helperEnv, abandon: () => removeFile(next.file) };
    }, { trustedParent, mayAct, readOnly: true });
  } catch {
    return null;
  }
}
