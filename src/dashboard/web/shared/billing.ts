import type { Billed, Row } from '../api/index.ts';

/** How a run or a session was billed, for a line of facts: the API by its name, or that its model is local; null for a subscription and for a billing not recorded. */
export const billedWords = ({ billed_as, api }: Row | Billed): string | null => (billed_as === 'local' ? 'Local' : typeof api === 'string' ? api : null);
