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

/** Reads the user's name; false until the read has ended, with a name, with none or by failing. */
export function useUserNameRead(): boolean {
  const { data, isPending } = useSelectedAccount();
  // Set while drawing, so that the pages drawn below in the same pass already have it.
  if (data !== undefined) setUserName(data.user);
  return !isPending;
}
