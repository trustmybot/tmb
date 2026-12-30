// A form field's menu, in the Repo menu's look: a glass control naming what is chosen in words. One value among plain names
// is chosen by a wheel picker, which stands under the field; else it opens a list where a check marks the one value chosen,
// or a checkbox on every row those of several, with aria-checked, never colour alone.
import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { HoverHighlight } from './HoverHighlight.tsx';
import { MenuMark } from './MenuMark.tsx';
import { MenuArrow } from './MenuArrow.tsx';
import { opensWheel, WheelMenu } from './WheelMenu.tsx';

export interface Choice {
  value: string;
  name: string;
  /** Said under the name, such as a label's meaning; empty for one of a described kind with nothing to say. */
  hint?: string;
  /** Names it where it stands alone on one line, with what its hint says; the plain name when left out. */
  inLine?: string;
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
  /** Open from the start, as when the menu appears because the person asked to edit. */
  defaultOpen?: boolean;
  onChange: (values: string[]) => void;
}

const NOTHING = '';

function ChoiceTrigger({ label, none, prompt, options, chosen, open, ...control }: Pick<ChoiceMenuProps, 'label' | 'none' | 'prompt' | 'options' | 'chosen'> & { open: boolean } & ComponentProps<'button'>) {
  const nameOf = (value: string) => {
    const option = options.find((o) => o.value === value);
    return option?.inLine ?? option?.name ?? value;
  };
  return (
    <button
      {...control}
      type="button"
      data-hover-highlight-host=""
      className="tmb-control flex h-(--tmb-ctl-h) w-full items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)"
      aria-expanded={open}
    >
      <span className="sr-only">{label}: </span>
      <span className={`min-w-0 flex-1 truncate text-left ${prompt === undefined && chosen.length === 0 ? 'text-fg-muted' : ''}`}>{prompt ?? (chosen.length === 0 ? none : chosen.map(nameOf).join(', '))}</span>
      <MenuArrow open={open} />
      <HoverHighlight />
    </button>
  );
}

export function ChoiceMenu(props: ChoiceMenuProps) {
  return opensWheel(props.options, props.multi) ? <ChoiceWheel {...props} /> : <ChoiceList {...props} />;
}

function ChoiceWheel({ label, none, prompt, options, chosen, defaultOpen, onChange }: ChoiceMenuProps) {
  const [value = NOTHING] = chosen;
  const nothing = { value: NOTHING, name: none ?? 'Nothing chosen' };
  return (
    <WheelMenu
      label={label}
      options={[...(none === undefined ? [] : [nothing]), ...options]}
      chosen={value === NOTHING ? nothing : (options.find((option) => option.value === value) ?? { value, name: value })}
      onChoose={(picked) => onChange(picked === NOTHING ? [] : [picked])}
      startsOpen={defaultOpen}
      attributes={{ 'data-choice-menu': label }}
      trigger={(control) => <ChoiceTrigger {...control} aria-haspopup="dialog" label={label} none={none} prompt={prompt} options={options} chosen={chosen} />}
    />
  );
}

function ChoiceList({ label, none, prompt, options, chosen, multi = false, defaultOpen = false, onChange }: ChoiceMenuProps) {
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
    if (multi && value !== null) {
      onChange(chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value]);
      return;
    }
    close();
    onChange(value === null ? [] : [value]);
  };
  const entries: { key: string; name: string; hint?: string; look?: ReactNode; value: string | null; checked: boolean }[] = [
    ...(multi || none === undefined ? [] : [{ key: '', name: none, value: null, checked: chosen.length === 0 }]),
    ...options.map((o) => ({ key: `=${o.value}`, name: o.name, hint: o.hint, look: o.look, value: o.value, checked: chosen.includes(o.value) })),
  ];
  return (
    <div ref={root} className="relative font-normal" data-choice-menu={label}>
      <ChoiceTrigger ref={trigger} open={open} aria-haspopup="menu" aria-controls={id} onClick={() => setOpen(!open)} onKeyDown={onTriggerKey} label={label} none={none} prompt={prompt} options={options} chosen={chosen} />
      <div
        ref={menu}
        id={id}
        role="menu"
        data-hover-highlight-host="rows"
        aria-label={label}
        hidden={!open}
        onKeyDown={onMenuKey}
        className="tmb-menu absolute top-full left-0 z-50 mt-1.5 max-h-[min(26rem,60vh)] w-full scroll-mb-(--tmb-dock-clearance) overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) shadow-(--shadow-floating-small)"
      >
        {entries.length === 0 && <p className="tmb-menu-note">No values yet</p>}
        {entries.map((e) => (
          <button key={e.key} type="button" role={role} data-hover-highlight-row="" aria-checked={e.checked} tabIndex={-1} className={`tmb-menu-row ${e.checked ? 'font-semibold' : ''}`} onClick={pick(e.value)}>
            <MenuMark held={e.checked ? 'all' : 'none'} multi={multi} />
            <span className="min-w-0 flex-1 break-words">
              {e.look ?? e.name}
              {e.hint && <span className="tmb-menu-hint">{e.hint}</span>}
            </span>
          </button>
        ))}
        {open && <HoverHighlight />}
      </div>
    </div>
  );
}
