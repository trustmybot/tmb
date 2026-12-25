import type { ReactNode } from 'react';
import { Loading } from './Loading.tsx';
import { useRepoFilter } from './repo.ts';

/** Draws a form that saves into a repo only once the page knows the repos and the chosen one: drawn sooner, it would save without the repo or not ask for it. */
export function OnceReposRead({ children }: { children: ReactNode }) {
  const { ready, error } = useRepoFilter();
  return <Loading q={{ data: ready || undefined, error }}>{() => children}</Loading>;
}
