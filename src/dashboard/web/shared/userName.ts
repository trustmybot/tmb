// The name the pages give the user: git's `user.name`, which the server reads. It is held outside
// React, as plain functions name authors too; App draws a page only once it is known.
import { useSelectedAccount } from './account.ts';

/** The user as the record stores them, as an author and as a role. */
export const USER = 'human';

let nameInGit: string | null = null;

/** Git's `user.name`, or null when it has none. */
export const userName = (): string | null => nameInGit;

export function setUserName(name: string | null): void {
  nameInGit = name;
}

/** Whether a login on the remote is the user's: git's `user.name` is the same, as logins ignore case. */
export const isUserLogin = (login: string): boolean => nameInGit !== null && login.toLowerCase() === nameInGit.toLowerCase();

/** The one value that stands for an author in lists and filters: USER for the user's own login too, any other author as stored. */
export const personOf = (author: string): string => (isUserLogin(author) ? USER : author);

/** Reads the user's name; false until the read has ended, with a name, with none or by failing. */
export function useUserNameRead(): boolean {
  const { data, isPending } = useSelectedAccount();
  // Set while drawing, so that the pages drawn below in the same pass already have it.
  if (data !== undefined) setUserName(data.user);
  return !isPending;
}
