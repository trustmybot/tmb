import { conflictsIn, keptIn } from '../../api/index.ts';
import { Flash } from '../../ui/index.ts';

/** Why a change was not made; nothing for an edit that is kept, which the issue lists as waiting. */
export function WriteError({ error }: { error: Error | null }) {
  if (!error || keptIn(error).length > 0) return null;
  // The server's words for a conflict it kept nothing of tell a caller of the route how to answer it.
  const isUnwritten = conflictsIn(error).length > 0;
  return <Flash variant="danger">{isUnwritten ? 'Nothing was saved: another text was saved here meanwhile, with changes to the same lines as yours. Save again to choose which one to keep.' : error.message}</Flash>;
}
