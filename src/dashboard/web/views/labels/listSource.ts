import type { ListSource } from '../../api/index.ts';

/** Which repos of a workspace have their own list, or nothing when none has. */
export function ownListsText({ own_repos: own = [] }: ListSource): string {
  return own.length === 0 ? '' : `${own.join(', ')} ${own.length === 1 ? 'has its own list' : 'have their own lists'}: choose a repo to see one.`;
}

/** Why the page does not edit the list, or null when it does. */
export function readOnlyReason({ remote, of_repo: repo }: ListSource): string | null {
  if (remote === undefined && repo === undefined) return null;
  const whose = repo === undefined ? 'This list follows the remote' : remote === undefined ? `This is ${repo}'s own list, written in config.toml for that repo` : `${repo}'s list follows the remote`;
  return `${whose}, so it is read only here.`;
}
