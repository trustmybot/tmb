// Forked from Primer CSS Popover (github.com/primer/css, MIT), rebuilt as a toggletip on tmb's glass control and popover without Primer CSS.
import { ChevronRightIcon, QuestionIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { useThemeMenuOpen } from '../ui/index.ts';
import { type HelpEntry, type HelpGuide, stepParts } from './help-copy.ts';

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
  'tmb-control flex size-(--tmb-ctl-h) cursor-pointer items-center justify-center text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:bg-(--tmb-surface-hover) hover:text-fg aria-expanded:border-(--tmb-line-strong) aria-expanded:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** A toggletip beside a word in a card, not a page's: a chip-sized trigger whose panel opens below it. */
const TERM_TRIGGER =
  'tmb-control relative z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-chip text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:text-fg aria-expanded:border-(--tmb-line-strong) aria-expanded:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

const PANEL =
  'z-20 space-y-2 rounded-card border border-(--tmb-line-strong) bg-(--tmb-popover) p-4 text-left text-sm text-fg shadow-(--shadow-floating-small) transition-[opacity,visibility] duration-[120ms] motion-reduce:transition-none max-sm:fixed max-sm:inset-x-3 max-sm:max-h-[60vh] max-sm:overflow-y-auto sm:absolute sm:top-full sm:mt-1 sm:w-max sm:max-w-[22rem]';

/** The most guides shown open together; a page with more shows one at a time, so that the panel stays short. */
export const GUIDES_OPEN_TOGETHER = 3;

const Steps = ({ steps }: Pick<HelpGuide, 'steps'>) => (
  <ol className="tmb-guide-steps">
    {steps.map((step) => (
      <li key={step}>{stepParts(step).map(({ text, control }, i) => (control ? <strong key={i}>{text}</strong> : text))}</li>
    ))}
  </ol>
);

/** Each guide's name over its numbered steps; past GUIDES_OPEN_TOGETHER each name is a button that opens its guide and closes the one that was open. */
function Guides({ guides, idPrefix }: { guides: readonly HelpGuide[]; idPrefix: string }) {
  const [openAt, setOpenAt] = useState<number | null>(0);
  const folds = guides.length > GUIDES_OPEN_TOGETHER;
  return (
    <div>
      {guides.map(({ name, steps }, at) => {
        const open = !folds || openAt === at;
        const stepsId = `${idPrefix}-guide-${at}`;
        return (
          <section key={name} data-guide="">
            <h3 className="tmb-guide-name">
              {folds ? (
                <button type="button" aria-expanded={open} aria-controls={stepsId} onClick={() => setOpenAt(open ? null : at)}>
                  <ChevronRightIcon size={16} aria-hidden="true" />
                  {name}
                </button>
              ) : (
                name
              )}
            </h3>
            <div id={stepsId} hidden={!open}>
              <Steps steps={steps} />
            </div>
          </section>
        );
      })}
    </div>
  );
}

const now = () => performance.now();

export function HelpToggletip({
  page,
  help,
  defaultOpen = false,
  term = false,
}: {
  page: string;
  help: HelpEntry;
  defaultOpen?: boolean;
  /** Explains one word on a card rather than a page: a small trigger, named "About" the word. */
  term?: boolean;
}) {
  const id = useId();
  const panelId = `${id}-panel`;
  const headingId = `${id}-heading`;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoring = useRef(false);
  const [state, setState] = useState<HelpState>(() => (defaultOpen ? { ...HELP_CLOSED, open: true, pinned: true } : HELP_CLOSED));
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
      // An Escape that closes a menu or a field over the page is that one's, not the guide's.
      if (e.key !== 'Escape' || e.defaultPrevented || root.current?.closest('[inert]')) return;
      e.stopPropagation();
      dispatch({ type: 'escape', focusInside: !!root.current?.contains(document.activeElement) });
    };
    // A page's guide stays open while its steps are followed on the page.
    if (term) document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [state.open, term]);

  const hover = (type: 'pointerenter' | 'pointerleave') => (e: PointerEvent) => {
    if (e.pointerType === 'mouse') dispatch({ type, at: now() });
  };
  const onBlur = (e: FocusEvent) => {
    if (!root.current?.contains(e.relatedTarget as Node | null)) dispatch({ type: 'blur' });
  };

  return (
    <div ref={root} className={term ? 'relative inline-flex' : 'relative'} onPointerEnter={hover('pointerenter')} onPointerLeave={hover('pointerleave')} onBlur={onBlur}>
      <button
        ref={trigger}
        type="button"
        className={term ? TERM_TRIGGER : TRIGGER}
        aria-label={term ? `About ${page}` : `About this page: ${page}`}
        aria-expanded={state.open}
        aria-controls={panelId}
        onFocus={() => {
          if (!restoring.current) dispatch({ type: 'focus' });
        }}
        onClick={() => dispatch({ type: 'click' })}
      >
        <QuestionIcon size={term ? 12 : 16} aria-hidden="true" />
      </button>
      <div
        id={panelId}
        data-section-rail-skip=""
        role="region"
        aria-labelledby={headingId}
        // A press inside keeps the panel open: a guide that folds away can leave the pointer outside it.
        onPointerDown={() => {
          if (!current.current.pinned) dispatch({ type: 'click' });
        }}
        className={`${PANEL} ${help.guides ? 'tmb-guide-panel' : ''} ${term ? 'font-normal sm:left-0' : 'sm:right-0'} ${state.open ? 'visible opacity-100' : 'invisible opacity-0'}`}
      >
        <h2 id={headingId} className="text-sm font-semibold">{page}</h2>
        <p className="text-fg-muted">{help.intro}</p>
        {help.guides && <Guides guides={help.guides} idPrefix={id} />}
      </div>
    </div>
  );
}

/** The page's help, which steps aside while the Theme menu, dropping over it, is open. */
export function PageHelp({ page, help }: { page: string; help: HelpEntry }) {
  const themeMenuOpen = useThemeMenuOpen();
  return (
    <div className="tmb-page-help flex" inert={themeMenuOpen}>
      <HelpToggletip page={page} help={help} />
    </div>
  );
}
