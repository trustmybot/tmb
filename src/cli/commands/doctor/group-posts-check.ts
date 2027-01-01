// What keeps the unread posts of BoToB groups from a chat, told only once there are groups: a hook of tmb's that the user has not trusted
// or has turned off, one that is not wired, and a chat opened elsewhere. The first is apart from the other checks, as the host itself is
// asked, which takes a moment: only `tmb doctor` waits for it. A BoToB that is too old is told where that program is asked already.
import path from "node:path";
import type { HostAdapter } from "../../../adapters/index.ts";
import { heldAddress, projectRootOf } from "../../../engine/index.ts";
import { comesWithBotob } from "../../program/index.ts";
import { hasGroups, openMainChats } from "./botob-checks.ts";
import { finding, fromRecord, holdsRecord } from "./record-check.ts";
import { BOTOB_POSTS_CHECK, type DoctorEnv, type Finding } from "./types.ts";

type SkippedHooks = Awaited<ReturnType<NonNullable<HostAdapter["skippedHooks"]>>>[number];

const mayBringPosts = (env: DoctorEnv): boolean => comesWithBotob(env) && env.platform === "darwin" && hasGroups(env);

const summaryOf = (host: string, { why, events }: SkippedHooks): string => why === "untrusted"
  ? `${host} says that these hooks of tmb's are not trusted, so it does not run them: ${events.join(", ")}. A chat there gets the unread posts of its BoToB groups only from a trusted hook`
  : `${host} says that tmb's hook for the posts of BoToB groups is turned off, so a chat there gets no unread posts of its groups: ${events.join(", ")}`;

/** A host's wiring gaps, in which the one that keeps group posts from its chats says so, once there are groups. */
export function withGroupPostsGap(env: DoctorEnv, adapter: HostAdapter, projectDir: string, gaps: readonly string[]): string[] {
  const gap = mayBringPosts(env) ? adapter.groupPostsGap?.(projectDir) ?? null : null;
  return gap === null ? [...gaps] : [...gaps.filter((other) => other !== gap), `${gap}, so no ${adapter.name} chat of this project gets the unread posts of its BoToB groups`];
}

/** Names the open main chats opened elsewhere than in the project's own folder, which every host whose chats can get posts then refuses by the launch folder in the record. */
function chatsElsewhere(env: DoctorEnv, projectDir: string): Finding[] {
  const hosts = new Set(env.adapters.filter(({ botobGroupPosts }) => botobGroupPosts !== undefined).map(({ id }) => id));
  if (hosts.size === 0) return [];
  const chats = fromRecord(projectDir, [], (store) => openMainChats(env, projectDir, store)
    .filter(({ host, launchFolder }) => hosts.has(host) && launchFolder !== null && launchFolder !== ".")
    .map(({ id }) => heldAddress(store, id)));
  if (chats.length === 0) return [];
  const [these, they, were, resumed] = chats.length === 1 ? ["this open main chat", "it", "was", "this one"] : ["these open main chats", "they", "were", "these"];
  return [finding(BOTOB_POSTS_CHECK, {
    status: "warn",
    summary: `${these} ${were} opened in another folder than the project's own, so ${they} ${chats.length === 1 ? "gets" : "get"} no unread posts of BoToB groups, also after joining BoToB by hand: ${chats.join(", ")}`,
    fix: { say: `open a new chat in the project's own folder, \`${projectDir}\`; resuming ${resumed} there does not help, as tmb keeps the folder in which it first saw a chat opened` },
  })];
}

/** Names the chats and the skipped hooks of tmb's that get or bring no group posts, and what the user does. Without groups no host is asked. */
export async function groupPostsCheck(env: DoctorEnv): Promise<Finding[]> {
  const projectDir = projectRootOf(path.resolve(env.cwd));
  if (!mayBringPosts(env) || !holdsRecord(projectDir)) return [];
  const found = await Promise.all(env.adapters.map(async (adapter) => ({ host: adapter.name, skipped: (await adapter.skippedHooks?.(projectDir)) ?? [] })));
  return [
    ...chatsElsewhere(env, projectDir),
    ...found.flatMap(({ host, skipped }) => skipped.map((hooks) => finding(BOTOB_POSTS_CHECK, { status: "warn", summary: summaryOf(host, hooks), fix: { say: hooks.fix } }))),
  ];
}
