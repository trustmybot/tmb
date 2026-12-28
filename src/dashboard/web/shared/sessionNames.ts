// The words for a session, beside its app's logo or alone where only plain text fits.
import type { NamedSession } from '../api/index.ts';
import { clockTime, clockTimeWithSeconds, dayAndClock } from './dayAndClock.ts';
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

const wordsIn = (name: string): string[] => name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The name a session's host shows, else its address in words; null when it has neither. */
const ownName = ({ name, address }: NamedSession): string | null => name ?? (address === null ? null : addressWords(address));

/** Whether the name starts with the app's own words, as "Codex 3" does. */
function saysApp(name: string, app: string): boolean {
  const words = wordsIn(name.toLowerCase());
  return wordsIn(app.toLowerCase()).every((word, at) => word === words[at]);
}

const named = (name: string, beside: readonly string[]): string => {
  const told = beside.filter((word) => word !== name);
  return told.length === 0 ? name : `${name} (${told.join(', ')})`;
};

/** Whether the session's own words say its app: its name starts with the app's, or it has no name but the app's. */
export function isAppInWords(session: NamedSession): boolean {
  const name = ownName(session);
  return name === null || saysApp(name, hostWords(session.host));
}

/** What tells it from another session of its name on its app: its address, else when it started, to the second where the minute is not enough. */
function besideWords({ told_by, address, started_at }: NamedSession): string[] {
  if (told_by === 'name' || told_by === 'app') return [];
  const clock = told_by === 'second' || told_by === 'app_and_second' ? clockTimeWithSeconds : clockTime;
  return [address ?? `started ${dayAndClock(new Date(started_at), new Date(), clock)}`];
}

const nameOrApp = (session: NamedSession): string => {
  const name = ownName(session);
  return name === null ? hostWords(session.host) : broName(name);
};

/** A session in the words that follow its app's logo: its name, else its app, and in parentheses what tells it from another of that name on that app. */
export const sessionWords = (session: NamedSession): string => named(nameOrApp(session), besideWords(session));

/** A session where only plain text fits: its words, with its app in parentheses when another app has a session of that name. */
export function sessionText(session: NamedSession): string {
  const isAppTold = (session.told_by === 'app' || session.told_by.startsWith('app_and_')) && !isAppInWords(session);
  return named(nameOrApp(session), [...(isAppTold ? [hostWords(session.host)] : []), ...besideWords(session)]);
}
