// Whether the project's account belongs to the repos tmb works in, as an owner, a member or a
// collaborator: from the record alone, never from the remote.
import type { Store } from "../record/index.ts";
import { keptListsOf, listRepos, loginsOf, type Settings, settingsOf } from "../workspace/index.ts";
import { postRow } from "./post-author.ts";

/** For one repo, by any login of the account: its role on the accounts the record holds, else what the last read of the lists said of the sign-in. Null when neither says. */
function belongsTo(store: Store, projectDir: string, settings: Settings, repo: string | null, logins: ReadonlySet<string>): boolean | null {
  const viewer = keptListsOf(store, projectDir, settings, repo)?.lists.viewer;
  const repoId = store.findRepo(repo);
  const known = [...logins].flatMap((login) => {
    const role = repoId === null ? null : store.accounts.roleOf(repoId, login);
    if (role !== null) return [postRow(login, role, null, null) !== 4];
    return viewer?.login.toLowerCase() === login ? [viewer.belongs] : [];
  });
  return known.length === 0 ? null : known.includes(true);
}

/** Whether the account in force for each repo belongs to it, wherever that is known; null when it is known of none, or no repo has an account. */
export function accountBelongs(store: Store, projectDir: string, settings: Settings): boolean | null {
  const known = listRepos(settings).flatMap((repo) => {
    const logins = loginsOf(settingsOf(settings, repo).account);
    return (logins === null ? null : belongsTo(store, projectDir, settings, repo, logins)) ?? [];
  });
  return known.length === 0 ? null : !known.includes(false);
}
