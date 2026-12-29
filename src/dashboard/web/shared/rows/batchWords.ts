// How many rows are selected and to be saved, and what the changes to them came to, in words.
import type { AnyChange, BatchResult } from '../../api/index.ts';

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The result's parts in the order they are said, without those that are zero, such as "Changed 11 issues" and "2 wait for GitHub"; the first names the rows by the list's `noun`. */
export function resultWords({ changed, waiting, failed }: BatchResult<AnyChange>, noun: string): string[] {
  const said = (count: number, isFirst: boolean) => (isFirst ? counted(count, noun) : String(count));
  return [
    ...(changed === 0 ? [] : [`Changed ${counted(changed, noun)}`]),
    ...(waiting === 0 ? [] : [`${said(waiting, changed === 0)} ${waiting === 1 ? 'waits' : 'wait'} for GitHub`]),
    ...(failed.length === 0 ? [] : [`${said(failed.length, changed + waiting === 0)} not changed`]),
  ];
}

export const applyName = (count: number, noun: string): string => (count === 0 ? 'No changes to apply' : `Apply changes to ${counted(count, noun)}`);

export const selectedWords = (selected: number, toSave: number): string => [`${selected} selected`, ...(toSave === 0 ? [] : [`${toSave} to save`])].join(' · ');

/** The engine's reason as a sentence of its own. */
export const sentence = (why: string) => `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? '' : '.'}`;
