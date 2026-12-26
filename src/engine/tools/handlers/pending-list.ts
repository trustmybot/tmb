// Every change of the Human's that waits for its remote or for the Human's answer, across issues: what `tmb sync pending` lists and asks about;
// and every local issue, note and decision queued for the remote, which it only lists.
import type { Issue, PendingChange, PendingPostState, Store } from "../../record/index.ts";
import type { Settings } from "../../workspace/index.ts";
import type { ShownPendingChange } from "../errors.ts";
import { shownChange } from "./pending-changes.ts";
import { postSubject } from "./pending-posts.ts";
import { TextWithholder } from "./withhold.ts";

/** A change with `held`, the field's value as the record last read it from the remote; left out with a stranger's words. */
export type ListedPendingChange = ShownPendingChange & { held?: PendingChange["value"] };

/** The issue a change is to. `gone` says it is deleted or out of reach on the remote; a stranger's has an empty title and names its writer when its words are withheld. */
export type PendingIssue = { id: string; title: string; url: string | null; repo: string | null; gone: boolean; remoteAuthor?: string | null; authorAssociation?: string; textWithheld?: string };

/** One change to answer. */
export type PendingItem = { issue: PendingIssue; change: ListedPendingChange };

/** One local issue, note or decision that is not on the remote yet, or that was refused, on the issue it is or is on. */
export type PendingPostItem = { issue: PendingIssue; post: { kind: "issue" | "note" | "decision"; state: PendingPostState; why?: string; askedAt: string } };

const pendingIssue = (store: Store, { id, title, remoteUrl, repoId }: Issue): PendingIssue => ({ id, title, url: remoteUrl, repo: store.repoNameById(repoId), gone: store.mirror.rowOf("issue", id)!.remote_gone_at !== null });

/** All that are queued for the remote, the refused first, each the oldest first. `withhold` and `settings` as for `listPending`. */
export function listPosts(store: Store, { withhold, settings }: { withhold: boolean; settings?: Settings }): PendingPostItem[] {
  const posts = store.pendingPosts.live();
  if (posts.length === 0) return [];
  const withholder = new TextWithholder(store, settings);
  const refusedFirst = [...posts.filter(({ state }) => state === "refused"), ...posts.filter(({ state }) => state !== "refused")];
  return refusedFirst.map((post) => {
    const { kind, issue } = postSubject(store, post);
    const named = pendingIssue(store, issue);
    return { issue: withhold ? withholder.named(named) : named, post: { kind, state: post.state, ...(post.why === null ? {} : { why: post.why }), askedAt: post.askedAt } };
  });
}

/** All of them, a repo's after another's. `withhold` leaves out a stranger's words, as for any reader but the Human at a terminal; `settings` are the ones in force, read from the store when left out. */
export function listPending(store: Store, { withhold, settings }: { withhold: boolean; settings?: Settings }): PendingItem[] {
  const withholder = new TextWithholder(store, settings);
  return store.pendingChanges.outstanding(null).map((pending) => {
    const { issueId, field } = pending;
    const issue = store.getIssue(issueId)!;
    const named = pendingIssue(store, issue);
    const held = field === "state" ? { state: issue.state, status: issue.status } : issue[field as "title"];
    const change: ListedPendingChange = { ...shownChange(store, pending), held };
    return withhold ? { issue: withholder.named(named), change: withholder.pending(issueId, [change])[0]! } : { issue: named, change };
  });
}
