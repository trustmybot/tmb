// Whether the sign-in lacks the token scope a GitHub Project needs, kept for each remote so that no later
// batched ask pays for a refused request. tmb doctor says how to grant it.
import { emptySyncRow, type Store } from "../engine/index.ts";
import { PROJECT_SCOPE, remoteName } from "./github.ts";
import { type ReadDetailsOptions, readDetails } from "./reader.ts";
import type { DetailsAnswer } from "./types.ts";

/** The sync_state row that remembers the lack: not a list, but the scope lacking, in `resume`, null once it is granted. */
export const PROJECT_SCOPE_ROW = "project_scope";

const rowOf = (store: Store, remote: string) => store.mirror.syncRows(remote).find((row) => row.list === PROJECT_SCOPE_ROW);

/** Whether the last answer that told says the sign-in lacks the scope for this remote's Projects. */
export const lacksProjectScope = (store: Store, remote: string): boolean => (rowOf(store, remote)?.resume ?? null) !== null;

/** `readDetails`, leaving Projects out while the scope is known to be lacking, and keeping what the answer says of it. */
export async function readDetailsInScope(store: Store, options: Omit<ReadDetailsOptions, "lacksProjectScope">): Promise<DetailsAnswer> {
  const remote = remoteName(options.repo);
  const held = lacksProjectScope(store, remote);
  const answer = await readDetails({ ...options, lacksProjectScope: held });
  const lacks = answer.lacksProjectScope ?? held;
  if (lacks !== held) store.mirror.putSyncRow({ ...(rowOf(store, remote) ?? emptySyncRow(remote, PROJECT_SCOPE_ROW)), resume: lacks ? PROJECT_SCOPE : null });
  return answer;
}
