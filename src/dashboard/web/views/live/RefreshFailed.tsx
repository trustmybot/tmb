import { Flash } from '../../ui/index.ts';

type Refreshed<T> = { data: T | undefined; error: Error | null };

/** A read whose last answer stays in place when a refresh fails: only a read with no answer at all has an error. */
export const keepingAnswer = <T,>({ data, error }: Refreshed<T>): Refreshed<T> => ({ data, error: data === undefined ? error : null });

/** Says that a refresh failed while an earlier answer stays in view; nothing when none did. */
export function RefreshFailed({ reads }: { reads: readonly Refreshed<unknown>[] }) {
  const failed = reads.find(({ data, error }) => data !== undefined && error !== null);
  if (!failed) return null;
  return (
    <div data-refresh-failed="" role="status">
      <Flash variant="warning">{`The last refresh failed, so what is shown may be old: ${failed.error!.message}`}</Flash>
    </div>
  );
}
