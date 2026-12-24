// Whose dashboard this is: the project's remote account, as its settings name it, and the machine it runs on.
import { readSettings, type Settings, type Store } from "../../engine/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

/** A host name as the page shows it: without the `.local` a Mac adds on its own network. */
export const machineName = (hostname: string): string => hostname.replace(/\.local$/i, "");

/** The logins the `account` setting names, as it spells them; none when it is not set. */
export const accountLogins = (account: Settings["account"]): string[] => (account === null ? [] : [account].flat());

/** The names with each of the account's logins none of them is, logins compared ignoring case, in the order of the letters. */
export function withAccountLogins(names: readonly string[], account: Settings["account"]): string[] {
  const named = new Set(names.map((name) => name.toLowerCase()));
  const missing = accountLogins(account).filter((login) => !named.has(login.toLowerCase()));
  return missing.length === 0 ? [...names] : [...names, ...missing].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** The account as the header shows it, its logins joined by ", " and null when none is set, with the logins one by one for a comparison. */
export function projectIdentity(store: Store, machine: string) {
  const logins = accountLogins(inEnginesWords(() => readSettings(store).account));
  return { account: logins.length === 0 ? null : logins.join(", "), logins, machine };
}
