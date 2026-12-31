import type { NamedSession } from '../api/index.ts';
import { AfterApp } from './AppLogo.tsx';
import { isAppInWords, sessionWords } from './sessionNames.ts';

/** A conversation in a line of text or a table cell: its app's bare logo, then its words. */
export const SessionName = ({ session }: { session: NamedSession }) => (
  <AfterApp host={session.host} isNamedBeside={isAppInWords(session)}>
    {sessionWords(session)}
  </AfterApp>
);
