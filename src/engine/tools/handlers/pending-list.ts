// Every change of the Human's that waits for its remote or for the Human's answer, across issues: what `tmb sync pending` lists and asks about.
import { type PendingChange, pendingGroups, type Store } from "../../record/index.ts";
import type { Settings } from "../../workspace/index.ts";
import type { ShownPendingChange } from "../errors.ts";
import { shownChange } from "./pending-changes.ts";
import { TextWithholder } from "./withhold.ts";

/** A change with `held`, the field's value as the record last read it from the remote; left out with a stranger's words. */
export type ListedPendingChange = ShownPendingChange & { held?: PendingChange["value"] };

/** The issue a change is to. `gone` says it is deleted or out of reach on the remote; a stranger's has an empty title and names its writer when its words are withheld. */
export type PendingIssue = { id: string; title: string; url: string | null; repo: string | null; gone: boolean; remoteAuthor?: string | null; authorAssociation?: string; textWithheld?: string };

/** One change to answer: a field's, or a state's with its status, which are answered as one. `conflict` waits for the Human, `waiting` for the remote. */
export type PendingItem = { issue: PendingIssue; state: "waiting" | "conflict"; changes: ListedPendingChange[] };

/** All of them, a repo's after another's. `withhold` leaves out a stranger's words, as for any reader but the Human at a terminal; `settings` are the ones in force, read from the store when left out. */
export function listPending(store: Store, { withhold, settings }: { withhold: boolean; settings?: Settings }): PendingItem[] {
  const withholder = new TextWithholder(store, settings);
  return pendingGroups(store.pendingChanges.allLive()).map((group) => {
    const { issueId } = group[0]!;
    const issue = store.getIssue(issueId)!;
    const named: PendingIssue & { title: string } = { id: issueId, title: issue.title, url: issue.remoteUrl, repo: store.repoNameById(issue.repoId), gone: store.mirror.rowOf("issue", issueId)!.remote_gone_at !== null };
    const changes = group.map((change): ListedPendingChange => ({ ...shownChange(store, change), held: issue[change.field as "title"] }));
    return {
      issue: withhold ? withholder.named(named) : named,
      state: group.some(({ state }) => state === "conflict") ? "conflict" : "waiting",
      changes: withhold ? withholder.pending(issueId, changes) : changes,
    };
  });
}
