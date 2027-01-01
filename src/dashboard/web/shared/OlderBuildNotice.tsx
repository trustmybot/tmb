import type { ServingBuild } from '../api/index.ts';
import { Flash } from '../ui/index.ts';

/** Tells the reader that the dashboard will not move to the installed build by itself, why, and what to do. */
export function OlderBuildNotice({ serving }: { serving: ServingBuild | undefined }) {
  if (!serving?.stays) return null;
  const { installed, reason, program } = serving.stays;
  return (
    <div role="status" data-older-build="">
      <Flash variant="warning">
        <p className="font-semibold">This dashboard runs an older tmb</p>
        <p>
          It runs {serving.build}, and {installed ?? 'another version'} is installed. It did not move by itself: {reason}.
        </p>
        <p>
          Press Ctrl+C where it runs, then start it again with <code>{program} dashboard</code>.
        </p>
      </Flash>
    </div>
  );
}
