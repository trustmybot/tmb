// Whose dashboard this is: the project's remote account, as its settings name it, and the machine it runs on.
import { readSettings, type Settings, type Store } from "../../engine/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

/** A host name as the page shows it: without the `.local` a Mac adds on its own network. */
export const machineName = (hostname: string): string => hostname.replace(/\.local$/i, "");

/** The logins the `account` setting names, as it spells them; none when it is not set. */
export const accountLogins = (account: Settings["account"]): string[] => (account === null ? [] : [account].flat());

/**
 * The one login the dashboard shows and narrows its lists of remote records by: the account's login
 * that `named` is, compared ignoring case and spelled as the setting spells it, else its first;
 * null when no account is set.
 */
export function selectedAccount(account: Settings["account"], named: string | null): string | null {
  const logins = accountLogins(account);
  return logins.find((login) => login.toLowerCase() === named?.toLowerCase()) ?? logins[0] ?? null;
}

/** The names with the selected account when none of them is it, compared ignoring case, in the order of the letters. */
export function withSelectedAccount(names: readonly string[], selected: string | null): string[] {
  if (selected === null || names.some((name) => name.toLowerCase() === selected.toLowerCase())) return [...names];
  return [...names, selected].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** The selected account, the one of the setting's logins that `named` is and null when none is set, with every login to choose from. */
export function projectIdentity(store: Store, machine: string, named: string | null) {
  const account = inEnginesWords(() => readSettings(store).account);
  return { account: selectedAccount(account, named), logins: accountLogins(account), machine };
}
