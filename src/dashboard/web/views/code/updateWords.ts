// What the page says of the areas and concepts that no longer match the code and of the update of the code graph, and
// the request that asks a planner to update them.
import type { UpdateOutcome } from '../../api/index.ts';
import { plural } from './navigation.tsx';
import type { AreaMapData } from './types.ts';

export type Stale = AreaMapData['toUpdate'];

const LIST = new Intl.ListFormat('en-GB');

/** "1 area and 20 concepts", or null when nothing is stale. */
function staleCount({ areas, concepts }: Stale): string | null {
  const counts = [areas.length > 0 ? plural(areas.length, 'area') : null, concepts.length > 0 ? plural(concepts.length, 'concept') : null].filter((part) => part !== null);
  return counts.length === 0 ? null : LIST.format(counts);
}

const byNumber = ({ areas, concepts }: Stale, one: string, many: string) => (areas.length + concepts.length === 1 ? one : many);

export function staleWords(stale: Stale): string | null {
  const count = staleCount(stale);
  return count === null ? null : `${count} ${byNumber(stale, 'needs', 'need')} an update`;
}

const onOneLine = (name: string) => name.replace(/\s+/g, ' ').trim();
const named = (heading: string, names: readonly string[]) => (names.length === 0 ? [] : [[`${heading}:`, ...names.map((name) => `- ${onOneLine(name)}`)].join('\n')]);

/** The request for a planner session; `repo` is null in a project of one repo, which has no name of its own. */
export function updateRequest(stale: Stale, repo: string | null): string {
  const where = repo === null ? "this project's repo" : `the repo ${repo}`;
  const intro = `@bro In the code graph of ${where}, ${staleCount(stale)} no longer ${byNumber(stale, 'matches', 'match')} the code. Use the tmb-code-graph-knowledge skill to bring each one below up to date, or to remove it. This request approves nothing else.`;
  return [intro, ...named('Areas', stale.areas), ...named('Concepts', stale.concepts)].join('\n\n');
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function outdatedWords(count: number): string {
  if (count === 0) return 'No area or concept is outdated.';
  return count === 1 ? '1 area or concept is outdated.' : `${count} areas and concepts are outdated.`;
}

/** How an update ended, in one line. */
export function endWords({ state, outdatedBefore, reason }: UpdateOutcome): string {
  switch (state) {
    case 'done': return `The code graph is up to date. ${outdatedWords(outdatedBefore)}`;
    case 'stopped': return 'Update stopped.';
    case 'failed': return outputOf(reason) === null ? `Update failed: ${sentence(reason ?? 'it gave no reason')}` : 'Update failed: it ended without a result. Its last output is below.';
  }
}

/** A reason of several lines, the last output of a command that crashed, which stands under the line and not in it. */
export const outputOf = (reason: string | null) => (reason?.includes('\n') ? reason : null);
