// What a change to several issues came to, in words.
import type { BatchChange, BatchResult } from '../../api/index.ts';

const issuesInWords = (count: number) => `${count} ${count === 1 ? 'issue' : 'issues'}`;

export const doneWord = (change: BatchChange): string => (change.kind !== 'pin' ? 'Changed' : change.pin ? 'Pinned' : 'Unpinned');

/** The result's parts in the order they are said, such as "Changed 11 issues" and "2 wait for GitHub"; the count of those that failed is the last. */
export function resultWords({ change, changed, waiting, failed }: BatchResult): string[] {
  if (changed + waiting + failed.length === 0) return ['Nothing to change: every selected issue already has it'];
  return [
    `${doneWord(change)} ${issuesInWords(changed)}`,
    ...(waiting === 0 ? [] : [`${waiting} ${waiting === 1 ? 'waits' : 'wait'} for GitHub`]),
    ...(failed.length === 0 ? [] : [`${failed.length} not ${doneWord(change).toLowerCase()}`]),
  ];
}
