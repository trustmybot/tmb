// The words that say how many tasks there are and what became of them, for every page that says so.
import { exactCount } from './counts.ts';

/** "2 tasks" */
export const taskCount = (count: number) => `${exactCount(count)} ${count === 1 ? 'task' : 'tasks'}`;

/** Where a pull request stands from the words that name it: on its own page, or just before its title. */
type PullRequestPlace = 'here' | 'in';

/** What became of `count` tasks in a pull request of this state. */
export function deliveryWords(state: string, count: number, where: PullRequestPlace): string {
  if (state === 'merged') return `shipped ${where}`;
  if (state !== 'closed') return `will ship ${where}`;
  const were = count === 1 ? 'was' : 'were';
  return where === 'in' ? `${were} in a pull request closed without merging:` : `${were} in this pull request, closed without merging`;
}

/** How many of an issue's tasks are in this pull request, by its state: "3 of this issue's 5 tasks shipped here". */
export function shareLine(state: string, held: number, total: number): string {
  const words = deliveryWords(state, held, 'here');
  if (held === 0) return `None of this issue's tasks ${words}`;
  if (held === total) return total === 1 ? `This issue's only task ${words}` : `All ${exactCount(total)} of this issue's tasks ${words}`;
  return `${exactCount(held)} of this issue's ${exactCount(total)} tasks ${words}`;
}
