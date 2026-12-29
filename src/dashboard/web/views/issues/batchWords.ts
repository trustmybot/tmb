// How many issues are selected and to be saved, and what the changes to them came to, in words.
import type { BatchResult } from '../../api/index.ts';

const issuesInWords = (count: number) => `${count} ${count === 1 ? 'issue' : 'issues'}`;

/** The result's parts in the order they are said, without those that are zero, such as "Changed 11 issues" and "2 wait for GitHub"; the first names the issues. */
export function resultWords({ changed, waiting, failed }: BatchResult): string[] {
  const counted = (count: number, isFirst: boolean) => (isFirst ? issuesInWords(count) : String(count));
  return [
    ...(changed === 0 ? [] : [`Changed ${issuesInWords(changed)}`]),
    ...(waiting === 0 ? [] : [`${counted(waiting, changed === 0)} ${waiting === 1 ? 'waits' : 'wait'} for GitHub`]),
    ...(failed.length === 0 ? [] : [`${counted(failed.length, changed + waiting === 0)} not changed`]),
  ];
}

export const applyName = (count: number): string => (count === 0 ? 'No changes to apply' : `Apply changes to ${issuesInWords(count)}`);

export const selectedWords = (selected: number, toSave: number): string => [`${selected} selected`, ...(toSave === 0 ? [] : [`${toSave} to save`])].join(' · ');
