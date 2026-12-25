// Changes to mirrored issues that GitHub did not take and nobody settled since. Reads the record only.
import { changeLabel, DAY_MS, listPending, type Settings, type Store } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { type DoctorEnv, type Finding, PENDING_CHANGES_CHECK } from "./types.ts";
import { plural } from "./use.ts";

/** One warning for the changes older than a day and those whose issue is gone; nothing when there is none. */
export function pendingChangesCheck(env: DoctorEnv, store: Store, settings: Settings): Finding[] {
  const now = env.now().getTime();
  // Doctor's lines reach agents too, so a stranger's title is left out.
  const stuck = listPending(store, { withhold: true, settings }).flatMap(({ issue, change }) => {
    if (!issue.gone && now - Date.parse(change.askedAt) <= DAY_MS) return [];
    const waits = issue.gone ? "its issue is gone from GitHub" : change.state === "conflict" ? "waits for your answer" : "waits for GitHub";
    return [`${changeLabel(change)} of ${issue.textWithheld === undefined ? JSON.stringify(issue.title) : "an issue whose title is withheld"}${issue.url === null ? "" : ` (${issue.url})`}, since ${change.askedAt}: ${waits}`];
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
