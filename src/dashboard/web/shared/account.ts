// The selected account: one login of the project's `account` setting, held in the address under
// ACCOUNT_PARAM as the Repo filter's repo is, so a link or a reload keeps it. The server chooses it
// from what the address names, the setting's first login when that is none of them, and the reads
// that follow the account name it the same way. ALL_ACCOUNTS in its place chooses every account, and
// then no login is selected.
import { type Identity, useApi, useApis } from '../api/index.ts';
import { ACCOUNT_PARAM, hrefWith, readNaming, useHashParam } from './route.ts';

/** A page's read of `path` for the selected account. */
export function useAccountRead<T>(path: string, opts: { keepPrevious?: boolean; enabled?: boolean } = {}) {
  return useApi<T>(readNaming(path, { [ACCOUNT_PARAM]: useHashParam(ACCOUNT_PARAM) }), opts);
}

/** Several reads for the selected account at once, as many as `paths`. */
export function useAccountReads<T>(paths: readonly string[]) {
  const named = useHashParam(ACCOUNT_PARAM);
  return useApis<T>(paths.map((path) => readNaming(path, { [ACCOUNT_PARAM]: named })));
}

/** GET /api/identity for the account the address names; the last answer stays while another selection loads. */
export const useSelectedAccount = () => useAccountRead<Identity>('identity', { keepPrevious: true });

/** The address once `choice` is made, a login or ALL_ACCOUNTS; the setting's first login, which an address that names none selects, is left out of it. */
export const hrefSelecting = (choice: string, logins: readonly string[]): string => hrefWith({ [ACCOUNT_PARAM]: choice === logins[0] ? null : choice });

/** The selected account's login as `logins` spell it, since logins ignore case; the account's own spelling when none of them is it. */
export const loginAsSpelled = (logins: readonly string[], account: string): string => logins.find((login) => login.toLowerCase() === account.toLowerCase()) ?? account;
