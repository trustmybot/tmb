// Whether the `account` setting names the login the sync signs in as: when it does not, a sync filter
// and a backfill cover someone else's items. Sends nothing: a poll kept the login.
import { loginsOf, type Settings, signedInLogins, type Store, syncerRuns } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { ACCOUNT_CHECK, type Finding } from "./types.ts";

/** One warning per login the sync signs in as that `account` does not include; none while either is not known, or sync is off. */
export function accountCheck(projectDir: string, store: Store, settings: Settings): Finding[] {
  const logins = loginsOf(settings.account);
  if (logins === null || !syncerRuns(settings)) return [];
  const others = Map.groupBy(
    signedInLogins(store, projectDir, settings).filter(({ login }) => !logins.has(login.toLowerCase())),
    ({ login }) => login,
  );
  return [...others].map(([login, on]) =>
    finding(ACCOUNT_CHECK, {
      status: "warn",
      summary: `account is ${[settings.account!].flat().join(", ")}, but the sync signs in to ${on.map(({ remote }) => remote).join(", ")} as ${login}`,
      fix: { say: `if ${login} is the user's too, ask the planner to add it to account; if gh is on the wrong account, \`gh auth switch\`; if ${login} is an agent's own login, leave it` },
    }),
  );
}
