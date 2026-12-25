import { keptIn } from '../../api/index.ts';
import { Flash } from '../../ui/index.ts';

/** Why a change was not made; nothing for an edit that is kept, which the issue lists as waiting. */
export function WriteError({ error }: { error: Error | null }) {
  if (!error || keptIn(error).length > 0) return null;
  return <Flash variant="danger">{error.message}</Flash>;
}
