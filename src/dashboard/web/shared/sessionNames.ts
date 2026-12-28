// How every page says which session it means: by the app it runs in and its name.
import type { NamedSession } from '../api/index.ts';
import { hostWords } from './hosts.ts';
import { capitalized } from './taskState.ts';

/** The user, where a page says who acted. */
export const YOU = 'You';

/** The Cyrillic and Greek letters, in lower case, that look like each letter of `YOU`. */
const LOOK_ALIKES = { y: 'уүұυγ', o: 'оο', u: 'υ' } as const;
const READS_AS_YOU = new RegExp(`^${Object.entries(LOOK_ALIKES).map(([letter, alike]) => `[${letter}${alike}]`).join('')}$`, 'u');
const NOT_A_SHOWN_LETTER = /[\P{L}\p{Lm}\p{Default_Ignorable_Code_Point}]/gu;

/** A bro's name as the pages write it: one that reads as the user's word is marked as a bro's. */
const broName = (name: string): string => (READS_AS_YOU.test(name.normalize('NFKD').toLowerCase().replace(NOT_A_SHOWN_LETTER, '')) ? `bro “${name}”` : name);

/** An address in the form of a shown name: "Code Graph" for `code-graph`. */
const addressWords = (address: string): string => address.split('-').map(capitalized).join(' ');
export const addressName = (address: string): string => broName(addressWords(address));

export const wordsIn = (name: string): string[] => name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The name a session's host shows, else its address in words; null when it has neither. */
export const ownName = ({ name, address }: NamedSession): string | null => name ?? (address === null ? null : addressWords(address));

/** Whether the name starts with the app's own words, as "Codex 3" does. */
function saysApp(name: string, app: string): boolean {
  const words = wordsIn(name.toLowerCase());
  return wordsIn(app.toLowerCase()).every((word, at) => word === words[at]);
}

const named = (name: string, beside: readonly string[]): string => {
  const told = beside.filter((word) => word !== name);
  return told.length === 0 ? name : `${name} (${told.join(', ')})`;
};

const addressBeside = ({ told_by, address }: NamedSession): string[] => (told_by === 'address' && address !== null ? [address] : []);

/** A session in a small line: its name, and in parentheses what tells it from another session of that name; its app when it has no name. */
export function sessionName(session: NamedSession): string {
  const [name, app] = [ownName(session), hostWords(session.host)];
  if (name === null) return app;
  const isAppTold = session.told_by !== 'name' && !saysApp(name, app);
  return named(broName(name), [...(isAppTold ? [app] : []), ...addressBeside(session)]);
}

/** A session as a heading says it, by app and name: "Codex · Dashboard", or "Codex 3" for a name that says its app itself. */
export function sessionHeading(session: NamedSession): string {
  const [name, app] = [ownName(session), hostWords(session.host)];
  if (name === null) return app;
  const told = named(broName(name), addressBeside(session));
  return saysApp(name, app) ? told : `${app} · ${told}`;
}
