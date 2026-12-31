// Whose dashboard this is: the project's remote account, as its settings name it, the machine it runs on, and the user's name in git.
import { ALL_ACCOUNTS } from "../../account-choice.ts";
import { readSettings, runGit, type Settings, type Store } from "../../engine/index.ts";
import type { Identity } from "../answers/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

export { ALL_ACCOUNTS };

/** A host name as the page shows it: without the `.local` a Mac adds on its own network. */
export const machineName = (hostname: string): string => hostname.replace(/\.local$/i, "");

/** Git's `user.name` as git answers it in `folder`, a repo or not; null when it is unset or empty, or git fails. */
export function gitUserName(folder: string): string | null {
  const { ok, stdout } = runGit(folder, ["config", "--get", "user.name"]);
  return ok && stdout !== "" ? stdout : null;
}

/** The logins the `account` setting names, as it spells them; none when it is not set. */
export const accountLogins = (account: Settings["account"]): string[] => (account === null ? [] : [account].flat());

/** Whether `named` chooses every account at once, which it can only where an account is set. */
export const allAccountsChosen = (account: Settings["account"], named: string | null): boolean => account !== null && named === ALL_ACCOUNTS;

/**
 * The one login the dashboard shows and narrows its lists of remote records by: the account's login
 * that `named` is, compared ignoring case and spelled as the setting spells it, else its first;
 * null when no account is set, and when `named` chooses every account.
 */
export function selectedAccount(account: Settings["account"], named: string | null): string | null {
  if (allAccountsChosen(account, named)) return null;
  const logins = accountLogins(account);
  return logins.find((login) => login.toLowerCase() === named?.toLowerCase()) ?? logins[0] ?? null;
}

/** The logins a new issue's assignee choices add: the selected account, or every login of the setting when `named` chooses every account. */
export function chosenAccounts(account: Settings["account"], named: string | null): string[] {
  if (allAccountsChosen(account, named)) return accountLogins(account);
  const selected = selectedAccount(account, named);
  return selected === null ? [] : [selected];
}

/** The names with each of `accounts` that none of them is, compared ignoring case, in the order of the letters. */
export function withAccounts(names: readonly string[], accounts: readonly string[]): string[] {
  const missing = accounts.filter((account) => !names.some((name) => name.toLowerCase() === account.toLowerCase()));
  if (missing.length === 0) return [...names];
  return [...names, ...missing].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** The choice of account in force: the selected login, or `all` when every account is chosen; with every login to choose from. Both are empty when no account is set. `user` is git's name for the user, which no account changes. */
export function projectIdentity(store: Store, { machine, user }: Pick<Identity, "machine" | "user">, named: string | null): Identity {
  const account = inEnginesWords(() => readSettings(store).account);
  return { account: selectedAccount(account, named), all: allAccountsChosen(account, named), logins: accountLogins(account), machine, user };
}
