// Which entries of a page's container are open, kept by the container so that one button opens or closes them all.
// An entry inside an opened entry is not the container's: it keeps its own state.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pageHref, useHashParam } from './route.ts';

/** The address's parameter that names one entry of a page, which opens and which the page scrolls to. */
export const ENTRY_PARAM = 'entry';

export const entryHref = (page: string, id: unknown): string => pageHref(page, { [ENTRY_PARAM]: String(id) });

type Folds = { isOpen: (id: string) => boolean; setOpen: (id: string, isOpen: boolean) => void; register: (id: string) => () => void };
const FoldsContext = createContext<Folds | null>(null);

/** `except` are the entries that stand the other way, so one that appears after all were opened is open too. */
type State = { areOpen: boolean; except: ReadonlySet<string> };
const ALL_CLOSED: State = { areOpen: false, except: new Set() };

const withId = (ids: ReadonlySet<string>, id: string) => new Set(ids).add(id);
const withoutId = (ids: ReadonlySet<string>, id: string) => new Set([...ids].filter((each) => each !== id));

/** A container's folds: what its entries read, whether every one is open, and how many there are. */
export function useFolds() {
  const [state, setState] = useState(ALL_CLOSED);
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const register = useCallback((id: string) => {
    setIds((held) => withId(held, id));
    return () => setIds((held) => withoutId(held, id));
  }, []);
  const setOpen = useCallback((id: string, isOpen: boolean) => {
    setState((held) => {
      const isException = isOpen !== held.areOpen;
      if (held.except.has(id) === isException) return held;
      return { ...held, except: isException ? withId(held.except, id) : withoutId(held.except, id) };
    });
  }, []);
  const folds = useMemo((): Folds => ({ isOpen: (id) => state.areOpen !== state.except.has(id), setOpen, register }), [state, setOpen, register]);
  return {
    folds,
    count: ids.size,
    areAllOpen: [...ids].every(folds.isOpen),
    setAll: (areOpen: boolean) => setState({ areOpen, except: new Set() }),
  };
}

export const FoldsProvider = ({ folds, children }: { folds: Folds; children: ReactNode }) => <FoldsContext value={folds}>{children}</FoldsContext>;

/** Keeps the entries within out of the container around it. */
export const OwnFolds = ({ children }: { children: ReactNode }) => <FoldsContext value={null}>{children}</FoldsContext>;

/** One fold: open when pressed, when its container opens all, or when the address names it or an entry it `holds`. With `exists` false there is nothing to open. */
export function useFold(id: string, { holds = [], exists = true }: { holds?: readonly string[]; exists?: boolean } = {}) {
  const container = useContext(FoldsContext);
  const [isOwnOpen, setIsOwnOpen] = useState(false);
  const linked = useHashParam(ENTRY_PARAM);
  const isLinked = linked !== null && (linked === id || holds.includes(linked));
  const onToggle = (isOpen: boolean) => (container === null ? setIsOwnOpen(isOpen) : container.setOpen(id, isOpen));
  const register = container?.register;
  useLayoutEffect(() => (exists ? register?.(id) : undefined), [register, id, exists]);
  const open = useEffectEvent(() => onToggle(true));
  useEffect(() => {
    if (isLinked) open();
  }, [isLinked]);
  return { isOpen: container === null ? isOwnOpen : container.isOpen(id), onToggle };
}

/** Scrolls to the element once the address names `id`, after what holds it has opened. */
export function useScrollWhenLinked<E extends HTMLElement>(id: string) {
  const element = useRef<E>(null);
  const isLinked = useHashParam(ENTRY_PARAM) === id;
  useEffect(() => {
    if (!isLinked) return;
    const frame = requestAnimationFrame(() => element.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [isLinked]);
  return element;
}
