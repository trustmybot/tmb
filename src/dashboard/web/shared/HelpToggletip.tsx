// Forked from Primer CSS Popover (github.com/primer/css, MIT), rebuilt as a toggletip on tmb's glass control and popover without Primer CSS.
import { QuestionIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react';
import { HoverHighlight } from '../ui/index.ts';

export const HOVER_OPEN_MS = 150;
export const HOVER_GRACE_MS = 200;

export interface HelpState {
  open: boolean;
  pinned: boolean;
  due: { action: 'open' | 'close'; at: number } | null;
  restoreFocus: boolean;
}

export type HelpEvent =
  | { type: 'pointerenter'; at: number }
  | { type: 'pointerleave'; at: number }
  | { type: 'tick'; at: number }
  | { type: 'focus' }
  | { type: 'blur' }
  | { type: 'click' }
  | { type: 'escape'; focusInside: boolean }
  | { type: 'outside' };

export const HELP_CLOSED: HelpState = { open: false, pinned: false, due: null, restoreFocus: false };

export function helpTransition(state: HelpState, event: HelpEvent): HelpState {
  const s = { ...state, restoreFocus: false };
  switch (event.type) {
    case 'pointerenter':
      return { ...s, due: s.open ? null : { action: 'open', at: event.at + HOVER_OPEN_MS } };
    case 'pointerleave':
      return { ...s, due: s.open && !s.pinned ? { action: 'close', at: event.at + HOVER_GRACE_MS } : null };
    case 'tick':
      if (!s.due || event.at < s.due.at) return s;
      return { ...s, open: s.due.action === 'open', due: null };
    case 'focus':
      return { ...s, open: true, due: null };
    case 'blur':
      return s.pinned ? s : HELP_CLOSED;
    case 'click':
      return s.pinned ? HELP_CLOSED : { ...s, open: true, pinned: true, due: null };
    case 'escape':
      return { ...HELP_CLOSED, restoreFocus: event.focusInside };
    case 'outside':
      return HELP_CLOSED;
  }
}

const TRIGGER =
  'tmb-control relative z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-chip text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:text-fg aria-expanded:border-(--tmb-line-strong) aria-expanded:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

const WORD_TRIGGER =
  'cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

const PANEL =
  'z-20 space-y-2 rounded-card border border-(--tmb-line-strong) bg-(--tmb-popover) p-4 text-left text-sm text-fg shadow-(--shadow-floating-small) transition-[opacity,visibility] duration-[120ms] max-h-[60vh] overflow-y-auto overscroll-contain motion-reduce:transition-none max-sm:fixed max-sm:inset-x-3 max-sm:bottom-(--tmb-dock-clearance) sm:absolute sm:top-full sm:mt-1 sm:w-max sm:max-w-[22rem]';

const now = () => performance.now();

/**
 * Explains one word: by a small trigger beside it, named "About" the word, or by the word itself, `children`,
 * with the text as its description, a paragraph for each string of it. The panel opens below it, or above the dock on a phone,
 * and scrolls when long. `isAtRightEdge`, for a word in a sidebar at the page's right, opens it leftwards while the sidebar stands there.
 */
export function HelpToggletip({ term, text, isAtRightEdge = false, children }: { term: string; text: string | readonly string[]; isAtRightEdge?: boolean; children?: ReactNode }) {
  const id = useId();
  const panelId = `${id}-panel`;
  const headingId = `${id}-heading`;
  const isWord = children !== undefined;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoring = useRef(false);
  const [state, setState] = useState<HelpState>(HELP_CLOSED);
  const current = useRef(state);
  const dispatch = (event: HelpEvent) => {
    const next = helpTransition(current.current, event);
    current.current = next;
    setState(next);
    if (next.restoreFocus) {
      restoring.current = true;
      trigger.current?.focus();
      restoring.current = false;
    }
  };

  useEffect(() => {
    const due = state.due;
    if (!due) return;
    const t = setTimeout(() => dispatch({ type: 'tick', at: due.at }), Math.max(0, due.at - now()));
    return () => clearTimeout(t);
  }, [state.due]);

  useEffect(() => {
    if (!state.open) return;
    const onDown = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) dispatch({ type: 'outside' });
    };
    const onKey = (e: KeyboardEvent) => {
      // An Escape that closes a menu or a field over the page is that one's, not the panel's.
      if (e.key !== 'Escape' || e.defaultPrevented || root.current?.closest('[inert]')) return;
      e.stopPropagation();
      dispatch({ type: 'escape', focusInside: !!root.current?.contains(document.activeElement) });
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [state.open]);

  const hover = (type: 'pointerenter' | 'pointerleave') => (e: PointerEvent) => {
    if (e.pointerType === 'mouse') dispatch({ type, at: now() });
  };
  const onBlur = (e: FocusEvent) => {
    if (!root.current?.contains(e.relatedTarget as Node | null)) dispatch({ type: 'blur' });
  };

  return (
    <div ref={root} className="relative inline-flex" onPointerEnter={hover('pointerenter')} onPointerLeave={hover('pointerleave')} onBlur={onBlur}>
      <button
        ref={trigger}
        type="button"
        data-hover-highlight-host={isWord ? undefined : ''}
        className={isWord ? WORD_TRIGGER : TRIGGER}
        {...(isWord ? { 'aria-describedby': panelId } : { 'aria-label': `About ${term}`, 'aria-expanded': state.open, 'aria-controls': panelId })}
        onFocus={() => {
          if (!restoring.current) dispatch({ type: 'focus' });
        }}
        onClick={() => dispatch({ type: 'click' })}
      >
        {children ?? (
          <>
            <QuestionIcon size={12} aria-hidden="true" />
            <HoverHighlight />
          </>
        )}
      </button>
      <div
        id={panelId}
        data-scrollspy-skip=""
        {...(isWord ? { role: 'tooltip' } : { role: 'region', 'aria-labelledby': headingId })}
        // A press inside keeps the panel open once the pointer leaves.
        onPointerDown={() => {
          if (!current.current.pinned) dispatch({ type: 'click' });
        }}
        className={`${PANEL} font-normal sm:left-0 ${isAtRightEdge ? 'md:right-0 md:left-auto' : ''} ${state.open ? 'visible opacity-100' : 'invisible opacity-0'}`}
      >
        {!isWord && <h2 id={headingId} className="text-sm font-semibold">{term}</h2>}
        {[text].flat().map((paragraph) => (
          <p key={paragraph} className={isWord ? '' : 'text-fg-muted'}>{paragraph}</p>
        ))}
      </div>
    </div>
  );
}
