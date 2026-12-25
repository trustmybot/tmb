import type { LiveWork } from '../../api/index.ts';
import { Loading, useRepoFilter, useRepoRead } from '../../shared/index.ts';
import { Live } from './Live.tsx';

export function LiveView() {
  const q = useRepoRead<LiveWork>('live');
  const { repos } = useRepoFilter();
  return <Loading q={{ data: q.data, error: q.error }}>{(work) => <Live work={work} inWorkspace={repos.length > 0} />}</Loading>;
}
