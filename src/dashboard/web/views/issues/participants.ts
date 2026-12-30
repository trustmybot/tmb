import type { RanOn, Row } from '../../api/index.ts';
import { type Author, authorOf, billedWords, isPlanner } from '../../shared/index.ts';

/** What an agent ran on, as far as its chip shows it. */
const ranOnKey = (ranOn: RanOn | null) => ranOn && [ranOn.maker, billedWords(ranOn)];

/** What tells one participant from another: a planner by its session, or by its app when none is named, a subagent by its role and what it ran on, anyone else by name. */
export const participantKey = (author: Author): string => JSON.stringify([author.name, author.agent && (isPlanner(author) ? (author.agent.session ?? author.agent.host) : ranOnKey(author.agent.ranOn))]);

/** Everyone who wrote on the issue, each once, in the order they first did. */
export const participantsOf = (rows: readonly Row[], authorFor = authorOf): Map<string, Author> => {
  const found = new Map<string, Author>();
  for (const author of rows.map(authorFor)) {
    if (author !== null && !found.has(participantKey(author))) found.set(participantKey(author), author);
  }
  return found;
};
