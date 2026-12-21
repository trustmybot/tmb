// A rebuild of a repo's graph under way: the running badge, and the hours and minutes since it began.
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
