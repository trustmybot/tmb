// Whether a host skips a hook of tmb's that the user has not trusted or has turned off, told only where that can keep the unread posts of
// BoToB groups from a chat. It is apart from the other checks, as the host itself is asked, which takes a moment: only `tmb doctor` waits for it.
import path from "node:path";
import type { HostAdapter } from "../../../adapters/index.ts";
import { projectRootOf } from "../../../engine/index.ts";
import { comesWithBotob, hasBotobGroups, resolveBotobHome } from "../../program/index.ts";
import { finding, holdsRecord } from "./record-check.ts";
import { BOTOB_POSTS_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type SkippedHooks = Awaited<ReturnType<NonNullable<HostAdapter["skippedHooks"]>>>[number];

/** Whether BoToB's data folder says that there are groups; false when it cannot be told. */
function hasGroups({ codeGraph, stateDir }: DoctorEnv): boolean {
  const variables = codeGraph?.env;
  if (variables === undefined) return false;
  const folder = resolveBotobHome(variables, stateDir);
  return !("reason" in folder) && hasBotobGroups(folder.botobHome);
}

const summaryOf = (host: string, { why, events }: SkippedHooks): string => why === "untrusted"
  ? `${host} says that these hooks of tmb's are not trusted, so it does not run them: ${events.join(", ")}. A chat there gets the unread posts of its BoToB groups only from a trusted hook`
  : `${host} says that tmb's hook for the posts of BoToB groups is turned off, so a chat there gets no unread posts of its groups: ${events.join(", ")}`;

/** Names the hooks of tmb's that a host skips, and what the user does. Without groups no host is asked. */
export async function groupPostsCheck(env: DoctorEnv): Promise<Finding[]> {
  if (!comesWithBotob(env) || env.platform !== "darwin") return [];
  const projectDir = projectRootOf(path.resolve(env.cwd));
  if (!holdsRecord(projectDir) || !hasGroups(env)) return [];
  const found = await Promise.all(env.adapters.map(async (adapter) => ({ host: adapter.name, skipped: (await adapter.skippedHooks?.(projectDir)) ?? [] })));
  return found.flatMap(({ host, skipped }) => skipped.map((hooks) => finding(BOTOB_POSTS_CHECK, { status: "warn", summary: summaryOf(host, hooks), fix: { say: hooks.fix } })));
}
