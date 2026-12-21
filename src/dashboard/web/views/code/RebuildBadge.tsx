// A rebuild of a repo's graph under way: the running badge, and the time since it began ticking each second.
import { Badge } from '../../shared/index.ts';
import { Elapsed } from '../../ui/index.ts';

export function RebuildBadge({ since }: { since: string | null }) {
  return (
    <span data-rebuild-badge="" className="inline-flex items-center gap-2 text-sm text-fg">
      <Badge value="running" />
      {since !== null && <Elapsed since={since} />}
    </span>
  );
}
