// Changes to mirrored issues that GitHub did not take and nobody settled since, and posts that never got there. Reads the record only.
import { changeLabel, DAY_MS, listPending, listPosts, type PendingItem, type Settings, type Store } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { type DoctorEnv, type Finding, PENDING_CHANGES_CHECK, PENDING_POSTS_CHECK } from "./types.ts";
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
