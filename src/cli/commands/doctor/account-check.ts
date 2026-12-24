// Whether the `account` in force for each repo names the login the sync signs in as: when it does not, a sync filter
// and a backfill cover someone else's items. Sends nothing: a poll kept the login.
import { loginsOf, setsItsOwn, type Settings, settingsOf, signedInLogins, type Store, syncerRuns } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import { ACCOUNT_CHECK, type Finding } from "./types.ts";

/**
 * One warning per login the sync signs in as that the `account` of the repos it signs in for does not include, the workspace's
 * and each repo's own apart; none for a repo while either is not known, or its sync is off.
 */
export function accountCheck(projectDir: string, store: Store, settings: Settings): Finding[] {
  const others = signedInLogins(store, projectDir, settings).flatMap(({ repo, remote, login }) => {
    const inForce = settingsOf(settings, repo);
    const logins = loginsOf(inForce.account);
    if (logins === null || !syncerRuns(inForce) || logins.has(login.toLowerCase())) return [];
    return [{ whose: setsItsOwn(settings, repo, "account") ? `the repo ${repo}'s account` : "account", account: [inForce.account!].flat().join(", "), remote, login }];
  });
  return [...Map.groupBy(others, ({ whose, login }) => JSON.stringify([whose, login])).values()].map((group) => {
    const [{ whose, account, login }] = group as [(typeof group)[number]];
    return finding(ACCOUNT_CHECK, {
      status: "warn",
      summary: `${whose} is ${account}, but the sync signs in to ${[...new Set(group.map(({ remote }) => remote))].join(", ")} as ${login}`,
      fix: { say: `if ${login} is the user's too, ask the planner to add it to ${whose}; if gh is on the wrong account, \`gh auth switch\`; if ${login} is an agent's own login, leave it` },
    });
  });
}
