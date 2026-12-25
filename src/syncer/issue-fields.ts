// The issue fields of the open issues the record mirrors, its Priority among them, read by each whole poll: GitHub does not move an
// issue's `updated_at` when only a field changes (measured 2026-12-24), so no list shows such a change.
import { emptySyncRow, keptRemoteLists, type Store } from "../engine/index.ts";
import type { Folder } from "./fold.ts";
import { type Repo } from "./github.ts";
import { readDetails } from "./reader.ts";
import type { Ask } from "./transport.ts";

/** The sync_state row of this ask: not a list, but its last error and wait, and in `resume` that the remote's server knows no issue fields. */
export const ISSUE_FIELDS_ROW = "issue_fields";
const UNKNOWN_THERE = "unknown to the server";

/**
 * Asks for them, one ask for each 100 issues, and folds what differs. Asks nothing where the remote's lists say it has no issue fields, nor
 * where the record holds no open issue of it. A server that knows none is remembered, and asked again only by a `fullPass`. A failed ask
 * changes nothing and is made again by the next poll.
 */
export async function followIssueFields({ store, remote, repo, ask, folder, clock, fullPass }: { store: Store; remote: string; repo: Repo; ask: Ask; folder: Folder; clock: () => Date; fullPass: boolean }): Promise<void> {
  if (keptRemoteLists(store, remote)?.lists.fields?.length === 0) return;
  const row = store.mirror.syncRows(remote).find(({ list }) => list === ISSUE_FIELDS_ROW);
  if (row?.resume === UNKNOWN_THERE && !fullPass) return;
  const before = new Map(store.mirror.openIssueFields(remote).map(({ remoteId, fields }) => [remoteId, fields]));
  if (before.size === 0) return;
  const { found, failure, lacksIssueFields } = await readDetails({ repo, ask, ids: [...before.keys()], now: clock(), issueFields: true });
  folder.foldIssueFields(found, before);
  if (row === undefined && failure === null) return;
  const failed = failure === null || lacksIssueFields === true ? null : failure;
  store.mirror.putSyncRow({
    ...(row ?? emptySyncRow(remote, ISSUE_FIELDS_ROW)),
    resume: lacksIssueFields === true ? UNKNOWN_THERE : null,
    waitUntil: failed?.waitUntil ?? null,
    lastError: failed === null ? null : `${failed.cannot}: ${failed.why}`,
  });
}
