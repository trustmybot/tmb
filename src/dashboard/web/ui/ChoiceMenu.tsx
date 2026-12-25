// A form field's menu, in the Repo menu's look: a glass control naming what is chosen in words, and
// a list where each chosen value is marked by a check and aria-checked, never by colour alone.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

const ITEM =
  'flex w-full items-start gap-2 rounded-inner px-2.5 py-1.5 text-left text-[0.8125rem] text-fg hover:bg-(--tmb-surface-hover) focus-visible:bg-(--tmb-surface-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

export interface Choice {
  value: string;
  name: string;
  /** Said under the name, such as a label's meaning. */
  hint?: string;
  /** The name as the pages draw it, such as a label's chip; the plain name when left out. */
  look?: ReactNode;
}

export interface ChoiceMenuProps {
  /** What is being chosen, read out with the control; the caller shows it as the field's caption. */
  label: string;
  /** Said while nothing is chosen, and in a single choice the entry that chooses nothing; left out when one value is always chosen. */
  none?: string;
  /** Said on the control in place of what is chosen, where the page shows that beside it. */
  prompt?: string;
  options: readonly Choice[];
  chosen: readonly string[];
  /** Several values can be chosen, and the menu stays open. */
  multi?: boolean;
  /** A choice is being saved, so none can be made until it is. */
  busy?: boolean;
  /** Open from the start, as when the menu appears because the person asked to edit. */
  defaultOpen?: boolean;
  onChange: (values: string[]) => void;
}

export function ChoiceMenu({ label, none, prompt, options, chosen, multi = false, busy = false, defaultOpen = false, onChange }: ChoiceMenuProps) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const role = multi ? 'menuitemcheckbox' : 'menuitemradio';
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`) ?? [])];
  useEffect(() => {
    if (!open) return;
    // A form's last fields sit low on the page, where the open menu would end under the dock.
    menu.current?.scrollIntoView({ block: 'nearest' });
    (items().find((el) => el.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus({ preventScroll: true });
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      setOpen(false);
    } else if (move !== undefined && all.length > 0) {
      e.preventDefault();
      all[(move + all.length) % all.length]?.focus();
    }
  };
  const pick = (value: string | null) => () => {
    if (busy) return;
    if (multi && value !== null) {
      onChange(chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value]);
      return;
    }
    close();
    onChange(value === null ? [] : [value]);
  };
  const nameOf = (value: string) => options.find((o) => o.value === value)?.name ?? value;
  const entries: { key: string; name: string; hint?: string; look?: ReactNode; value: string | null; checked: boolean }[] = [
    ...(multi || none === undefined ? [] : [{ key: '', name: none, value: null, checked: chosen.length === 0 }]),
    ...options.map((o) => ({ key: `=${o.value}`, name: o.name, hint: o.hint, look: o.look, value: o.value, checked: chosen.includes(o.value) })),
  ];
  return (
    <div ref={root} className="relative font-normal" data-choice-menu={label}>
      <button
        ref={trigger}
        type="button"
        className="tmb-control flex h-(--tmb-ctl-h) w-full items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKey}
      >
        <span className="sr-only">{label}: </span>
        <span className={`min-w-0 flex-1 truncate text-left ${prompt === undefined && chosen.length === 0 ? 'text-fg-muted' : ''}`}>{prompt ?? (chosen.length === 0 ? none : chosen.map(nameOf).join(', '))}</span>
        <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      <div
        ref={menu}
        id={id}
        role="menu"
        aria-label={label}
        hidden={!open}
        onKeyDown={onMenuKey}
        className="absolute top-full left-0 z-50 mt-1.5 max-h-72 w-full scroll-mb-(--tmb-dock-clearance) overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)"
      >
        {entries.length === 0 && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">No values yet</p>}
        {entries.map((e) => (
          <button key={e.key} type="button" role={role} aria-checked={e.checked} aria-disabled={busy || undefined} tabIndex={-1} className={`${ITEM} ${e.checked ? 'font-semibold' : ''}`} onClick={pick(e.value)}>
            <CheckIcon size={14} aria-hidden="true" className={`mt-0.5 shrink-0 ${e.checked ? '' : 'invisible'}`} />
            <span className="min-w-0 flex-1 break-words">
              {e.look ?? e.name}
              {e.hint && <span className="block text-xs font-normal text-fg-muted">{e.hint}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
