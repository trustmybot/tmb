// What the Live page's address holds: the chosen project, the search, and whether only what needs the user is shown.
import { useEffect, useRef, useState } from 'react';
import { goQuery, hrefWith, replaceHash, useHashParam } from '../../shared/index.ts';

const PROJECT_PARAM = 'project';
const SEARCH_PARAM = 'q';
const NEEDS_YOU_PARAM = 'needs';
const NEEDS_YOU = 'you';
/** The longest search the read takes. */
export const SEARCH_MAX = 200;
const SEARCH_PAUSE_MS = 250;

export const useAskedSearch = (): string => (useHashParam(SEARCH_PARAM) ?? '').trim().slice(0, SEARCH_MAX);

export const useChosenProject = (): string | null => useHashParam(PROJECT_PARAM);
export const chooseProject = (name: string): void => goQuery({ [PROJECT_PARAM]: name });

export const useIsOnlyNeedsYou = (): boolean => useHashParam(NEEDS_YOU_PARAM) === NEEDS_YOU;
export const showOnlyNeedsYou = (isOn: boolean): void => goQuery({ [NEEDS_YOU_PARAM]: isOn ? NEEDS_YOU : null });

/** The search as typed, which the address takes after a short pause; a link or Back that changes the address's search replaces it. */
export function useTypedSearch(): { typed: string; type: (text: string) => void } {
  const asked = useAskedSearch();
  const [typed, setTyped] = useState(asked);
  const written = useRef(asked);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (asked === written.current) return;
    clearTimeout(pause.current);
    written.current = asked;
    setTyped(asked);
  }, [asked]);
  useEffect(() => () => clearTimeout(pause.current), []);
  return {
    typed,
    type: (text) => {
      setTyped(text);
      clearTimeout(pause.current);
      pause.current = setTimeout(() => {
        written.current = text.trim();
        replaceHash(hrefWith({ [SEARCH_PARAM]: written.current }));
      }, SEARCH_PAUSE_MS);
    },
  };
}
