// Changes to mirrored issues that GitHub did not take and nobody settled since, edits by somebody else that wait for the Human's answer, and posts that never got there. Reads the record only.
import { changeLabel, DAY_MS, editedBy, listPending, listPosts, openEdits, type PendingItem, placeOfEdit, type RemoteEdit, type Settings, type Store } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { type DoctorEnv, type Finding, OPEN_EDITS_CHECK, PENDING_CHANGES_CHECK, PENDING_POSTS_CHECK } from "./types.ts";
import { plural } from "./use.ts";

const issueNamed = ({ textWithheld, title, url }: PendingItem["issue"]): string => `${textWithheld === undefined ? JSON.stringify(title) : "an issue whose title is withheld"}${url === null ? "" : ` (${url})`}`;

/** One warning for the changes older than a day and those whose issue is gone; nothing when there is none. */
export function pendingChangesCheck(env: DoctorEnv, store: Store, settings: Settings): Finding[] {
  const now = env.now().getTime();
  // Doctor's lines reach agents too, so a stranger's title is left out.
  const stuck = listPending(store, { withhold: true, settings }).flatMap(({ issue, change }) => {
    if (!issue.gone && now - Date.parse(change.askedAt) <= DAY_MS) return [];
    const waits = issue.gone ? "its issue is gone from GitHub" : change.state === "conflict" ? "waits for your answer" : "waits for GitHub";
    return [`${changeLabel(change)} of ${issueNamed(issue)}, since ${change.askedAt}: ${waits}`];
  });
  if (stuck.length === 0) return [];
  return [
    finding(PENDING_CHANGES_CHECK, {
      status: "warn",
      summary: `${plural(stuck.length, "change")} to GitHub's issues waited more than a day, or lost ${stuck.length === 1 ? "its" : "their"} issue`,
      details: stuck,
      fix: { say: `\`${env.program.name} sync pending\` on a terminal answers or takes back each one` },
    }),
  ];
}

/** An edited text by its issue or pull request, without a title, which may be a stranger's. */
function editNamed(store: Store, edit: RemoteEdit, showRecordTitles?: boolean): string {
  const place = placeOfEdit(store, edit);
  const [on, url] = "issueId" in place ? [showRecordTitles ? "the issue" : `issue ${place.issueId}`, store.getIssue(place.issueId)!.remoteUrl] : [showRecordTitles ? "the pull request" : `pull request ${place.pullRequestId}`, store.getPullRequest(place.pullRequestId)!.url];
  const text = edit.commentId === null ? `${edit.field} of` : `text of a ${store.mirror.rowOf("comment", edit.commentId)!.kind} on`;
  return `${text} ${on}${url === null ? "" : ` (${url})`}`;
}

/** One warning for the edits that waited more than a day for the Human's answer; nothing when there is none. One that a change of theirs meets is that change's. */
export function openEditsCheck(env: DoctorEnv, store: Store): Finding[] {
  const now = env.now().getTime();
  const stuck = openEdits(store).flatMap((edit) => {
    const openedAt = store.history(edit.id).findLast(({ data }) => data.state === "open")!.at;
    return now - Date.parse(openedAt) <= DAY_MS ? [] : [`${editNamed(store, edit, env.showRecordTitles)}, edited by ${editedBy([edit])}, since ${openedAt}: waits for your answer`];
  });
  if (stuck.length === 0) return [];
  return [
    finding(OPEN_EDITS_CHECK, {
      status: "warn",
      summary: `${plural(stuck.length, "edit")} by somebody else of your texts on GitHub waited more than a day for your answer`,
      details: stuck,
      fix: { say: `\`${env.program.name} sync pending\` on a terminal shows both texts and asks which stays` },
    }),
  ];
}

/** One warning for the posts that were refused and those that waited more than a day; nothing when there is none. */
export function pendingPostsCheck(env: DoctorEnv, store: Store, settings: Settings): Finding[] {
  const now = env.now().getTime();
  const stuck = listPosts(store, { withhold: true, settings }).filter(({ post }) => post.state === "refused" || now - Date.parse(post.askedAt) > DAY_MS);
  if (stuck.length === 0) return [];
  return [
    finding(PENDING_POSTS_CHECK, {
      status: "warn",
      summary: `${plural(stuck.length, "post")} to GitHub ${stuck.length === 1 ? "was" : "were"} refused, or waited more than a day`,
      details: stuck.map(({ issue, post }) => `${post.kind === "issue" ? "issue" : `${post.kind} on`} ${issueNamed(issue)}, since ${post.askedAt}: ${post.state === "refused" ? "refused" : "waits"}: ${post.why ?? "the next sync posts it"}`),
      fix: { say: `\`${env.program.name} sync pending\` lists each one; \`${env.program.name} sync\` tries those that wait again, and an edit of a refused issue sends it again` },
    }),
  ];
}
