// Whether the sync could read which teams the project's account is in, which `review-requested` and `team-mentioned`
// count. Sends nothing: the sync's own read learnt it.
import { type Settings, type Store, syncerRuns, unreadTeamsFound } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { ACCOUNT_TEAMS_CHECK, type Finding } from "./types.ts";

/** One warning per host and reason; none while sync is off, or no filter counts teams. */
export function accountTeamsCheck(projectDir: string, store: Store, settings: Settings): Finding[] {
  if (!syncerRuns(settings)) return [];
  return unreadTeamsFound(store, projectDir, settings).map(({ summary, fix }) => finding(ACCOUNT_TEAMS_CHECK, { status: "warn", summary, fix: { say: fix } }));
}
