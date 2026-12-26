// What the page says of the areas and concepts that no longer match the code, and of the update that renews them.
import type { UpdateOutcome, UpdateStep } from '../../api/index.ts';
import { plural } from './navigation.tsx';
import type { AreaMapData } from './types.ts';

export type Stale = AreaMapData['toUpdate'];
type Names = UpdateOutcome['leftNames'];

const LIST = new Intl.ListFormat('en-GB');

/** "1 area and 20 concepts", or null for none of either. */
function countWords(areas: number, concepts: number): string | null {
  const counts = [areas > 0 ? plural(areas, 'area') : null, concepts > 0 ? plural(concepts, 'concept') : null].filter((part) => part !== null);
  return counts.length === 0 ? null : LIST.format(counts);
}

export function staleWords({ areas, concepts }: Stale): string | null {
  const count = countWords(areas.length, concepts.length);
  return count === null ? null : `${count} ${areas.length + concepts.length === 1 ? 'needs' : 'need'} an update`;
}

export const stepWords = (step: UpdateStep) => (step.name === 'building' ? 'Building the code graph' : `An agent is updating ${countWords(step.areas, step.concepts) ?? 'areas and concepts'}`);

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** How an update ended, in one line. */
export function endWords({ state, nothingOutOfDate, renewed, removed, left, reason }: UpdateOutcome): string {
  const counts = `${renewed} renewed, ${removed} removed, ${left} left`;
  switch (state) {
    case 'done': return nothingOutOfDate ? 'Nothing was out of date: every area and concept still matches code that exists.' : `Update done: ${counts}.`;
    case 'busy': return 'Update not started: another agent is updating areas and concepts in this project. Try again once it has ended.';
    case 'stopped': return renewed + removed + left > 0 ? `Update stopped: ${counts}.` : 'Update stopped.';
    case 'failed': {
      const changed = renewed + removed > 0 ? ` Before that: ${counts}.` : '';
      return outputOf(reason) === null ? `Update failed: ${sentence(reason ?? 'it gave no reason')}${changed}` : `Update failed: it ended without a result. Its last output is below.${changed}`;
    }
  }
}

/** A reason of several lines, the last output of a command that crashed, which stands under the line and not in it. */
export const outputOf = (reason: string | null) => (reason?.includes('\n') ? reason : null);

/** The names behind the line of an update's end, each list under what became of its entries. */
export function namesBehind({ leftNames, removedUnasked }: UpdateOutcome): { heading: string; names: string[] }[] {
  const lists = (what: string, { areas, concepts }: Names) => [{ heading: `Areas ${what}`, names: areas }, { heading: `Concepts ${what}`, names: concepts }];
  return [...lists('still out of date', leftNames), ...lists('removed though the agent was not asked to', removedUnasked)].filter(({ names }) => names.length > 0);
}
