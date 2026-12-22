import type { Milestone } from '../../api/index.ts';
import { statusLook, toneClass } from '../../shared/index.ts';
import { ProgressBar } from '../../ui/index.ts';

const DONE_FILL = `${toneClass(statusLook('done').tone)} bg-(--tone)`;

/** The closed share in whole percent, rounded down, so 100% means every issue is closed. */
export const percentComplete = (closed: number, total: number) => (total === 0 ? 0 : Math.floor((closed / total) * 100));

export function MilestoneProgress({ milestone }: { milestone: Milestone }) {
  const { open_issues: open, closed_issues: closed } = milestone;
  const total = open + closed;
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted tabular-nums">
        {total === 0 ? (
          <span>No issues</span>
        ) : (
          <>
            <span className="font-semibold text-fg">{percentComplete(closed, total)}% complete</span>
            <span>{open} open</span>
            <span>{closed} closed</span>
          </>
        )}
      </p>
      <ProgressBar value={closed} max={total} label={total === 0 ? 'No issues' : `${closed} of ${total} issues closed`} fill={DONE_FILL} />
    </div>
  );
}
