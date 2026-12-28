import type { NamedSession } from '../api/index.ts';
import { AppLogo, hasAppLogo } from './AppLogo.tsx';
import { isAppInWords, sessionWords } from './sessionNames.ts';

/** A session in a line of text or a table cell: its app's bare logo, then its words. */
export function SessionName({ session }: { session: NamedSession }) {
  const isNamedBeside = isAppInWords(session);
  return (
    <>
      <AppLogo host={session.host} isNamedBeside={isNamedBeside} />
      {!hasAppLogo(session.host) && !isNamedBeside && ' · '}
      {sessionWords(session)}
    </>
  );
}
