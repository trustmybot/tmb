// The selected account: one login of the project's `account` setting, held in the address under
// ACCOUNT_PARAM as the Repo filter's repo is, so a link or a reload keeps it. The server chooses it
// from what the address names, the setting's first login when that is none of them, and the reads
// that follow the account name it the same way.
import { type Identity, useApi } from '../api/index.ts';
import { ACCOUNT_PARAM, hrefWith, readNaming, useHashParam } from './route.ts';

/** A page's read of `path` for the selected account. */
export function useAccountRead<T>(path: string, opts: { keepPrevious?: boolean; enabled?: boolean } = {}) {
  return useApi<T>(readNaming(path, { [ACCOUNT_PARAM]: useHashParam(ACCOUNT_PARAM) }), opts);
}

/** GET /api/identity for the account the address names; the last answer stays while another selection loads. */
export const useSelectedAccount = () => useAccountRead<Identity>('identity', { keepPrevious: true });

/** Whether the header offers a menu of accounts: only when the setting names more than one login. */
export const showsAccountMenu = (logins: readonly string[]) => logins.length > 1;

/** The address once `login` is selected; the setting's first login, which an address that names none selects, is left out of it. */
export const hrefSelecting = (login: string, logins: readonly string[]): string => hrefWith({ [ACCOUNT_PARAM]: login === logins[0] ? null : login });

/** The selected account's login as `logins` spell it, since logins ignore case; the account's own spelling when none of them is it. */
export const loginAsSpelled = (logins: readonly string[], account: string): string => logins.find((login) => login.toLowerCase() === account.toLowerCase()) ?? account;
