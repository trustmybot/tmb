// The header's Repo filter: the Repo menu over the address's repo. A repo the workspace does not
// have is taken out of the address, so the address and every page read every repo.
import { useEffect } from 'react';
import { RepoMenu } from '../ui/index.ts';
import { dropUnknownRepo, hrefChoosing, REPO_PARAM, showsRepoMenu, useRepoFilter } from './repo.ts';
import { useHashParam } from './route.ts';

export function RepoFilter() {
  const { repos, chosen, ready } = useRepoFilter();
  const named = useHashParam(REPO_PARAM);
  useEffect(() => {
    if (ready && named !== null && chosen === null) dropUnknownRepo();
  }, [ready, named, chosen]);
  if (!showsRepoMenu(repos)) return null;
  return <RepoMenu repos={repos} chosen={chosen} onChoose={(repo) => (window.location.hash = hrefChoosing(repo))} />;
}
