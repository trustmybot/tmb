// The Repo filter: one repo of the workspace, or every repo, held in the address under REPO_PARAM so a
// link or a reload keeps it and every page reads the same value. The pages' reads name it, and the
// server narrows them by the record's repo foreign key.
import { useApi } from '../api/index.ts';
import { hashPath, hrefWith, REPO_PARAM, useHashParam } from './route.ts';

export { REPO_PARAM };

/** GET /api/graph/repos: the workspace's working repos, none in a project of one repo. */
export type RepoList = { repos: string[] };

/** The filter as a page reads it: the repos to choose from, the chosen one (null for every repo), and whether the list has come. */
export type RepoChoice = { repos: string[]; chosen: string | null; ready: boolean };

/** The repo the address names, when the workspace has it; anything else reads as every repo. */
export const chosenRepo = (named: string | null, repos: readonly string[]): string | null => (named !== null && repos.includes(named) ? named : null);

/** Whether the header shows the Repo menu: only in a workspace of more than one repo. */
export const showsRepoMenu = (repos: readonly string[]) => repos.length > 1;

export function useRepoFilter(): RepoChoice {
  const named = useHashParam(REPO_PARAM);
  const list = useApi<RepoList>('graph/repos');
  const ready = list.data !== undefined || list.isError;
  const repos = list.data?.repos ?? [];
  return { repos, chosen: ready ? chosenRepo(named, repos) : null, ready };
}

/** A page's read of `path` for the chosen repo, made once the repo list says which repo that is. */
export function useRepoRead<T>(path: string, opts: { keepPrevious?: boolean } = {}) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(repoRead(path, chosen), { ...opts, enabled: ready });
}

/**
 * The chosen repo's name, null for every repo, for a page's text: the address's own, since every
 * read waits for the repo list, and by then an unknown repo has left the address.
 */
export const useChosenRepo = () => useHashParam(REPO_PARAM);

/** A page's read of `path`, narrowed to `chosen` when it names a repo. */
export function repoRead(path: string, chosen: string | null): string {
  if (chosen === null) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams({ [REPO_PARAM]: chosen })}`;
}

/**
 * The address once `repo` is chosen, null for every repo. The Code Graph opens afresh on that repo's
 * graph, since a folder or file of one repo is not in another; every other page keeps what it shows.
 */
export function hrefChoosing(repo: string | null, path: string = hashPath()): string {
  const [page = ''] = path.split('/');
  if (page === 'code') return `#/${path}${repo === null ? '' : `?${new URLSearchParams({ [REPO_PARAM]: repo })}`}`;
  return hrefWith({ [REPO_PARAM]: repo }, path);
}

/** The address without a repo the workspace does not have, put in place of the current one. */
export function dropUnknownRepo(): void {
  window.location.replace(hrefWith({ [REPO_PARAM]: null }));
}

/** A page's empty-state text, naming the chosen repo when one is chosen. */
export const inRepo = (text: string, chosen: string | null) => (chosen === null ? text : `${text} in ${chosen}`);
