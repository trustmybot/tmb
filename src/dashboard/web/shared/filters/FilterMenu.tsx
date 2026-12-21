// One filter's menu, in the header's Repo menu look: a glass control naming the field and how many of
// its values are chosen in words, opening the values present with how many rows hold each. A chosen
// value is marked by a check and aria-checked, never by colour alone.
import { CheckIcon, ChevronDownIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { type FacetOption, type FilterField, valueName } from './facets.ts';

const ITEM =
  'flex w-full items-center gap-2 rounded-inner px-2.5 py-1.5 text-left text-[0.8125rem] whitespace-nowrap text-fg hover:bg-(--tmb-surface-hover) focus-visible:bg-(--tmb-surface-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

export interface FilterMenuProps {
  field: FilterField;
  options: FacetOption[];
  chosen: readonly string[];
  onChange: (values: string[]) => void;
}

export function FilterMenu({ field, options, chosen, onChange }: FilterMenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const role = field.multi ? 'menuitemcheckbox' : 'menuitemradio';
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`) ?? [])];
  useEffect(() => {
    if (!open) return;
    (items().find((el) => el.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus();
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
    if (field.multi && value !== null) {
      onChange(chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value]);
      return;
    }
    close();
    onChange(value === null ? [] : [value]);
  };
  const summary = chosen.length === 0 ? null : chosen.length === 1 ? valueName(field, chosen[0]!) : `${chosen.length} chosen`;
  const entries: Array<{ key: string; name: string; value: string | null; count?: number; checked: boolean }> = [
    ...(field.multi ? [] : [{ key: '', name: `Any ${field.label.toLowerCase()}`, value: null, checked: chosen.length === 0 }]),
    ...options.map((o) => ({ key: o.value, name: o.name, value: o.value, count: o.count, checked: chosen.includes(o.value) })),
  ];
  const TriggerIcon = field.icon;
  return (
    <div ref={root} className="relative shrink-0" data-filter-menu={field.key}>
      <button
        ref={trigger}
        type="button"
        className="tmb-control flex h-(--tmb-ctl-h) max-w-[16rem] items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKey}
      >
        <TriggerIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
        <span className={`shrink-0 whitespace-nowrap ${summary ? 'text-fg-muted' : ''}`}>{field.label}</span>
        {summary && <span className="min-w-0 truncate font-semibold">{summary}</span>}
        <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      <div
        id={id}
        role="menu"
        aria-label={`Filter by ${field.label.toLowerCase()}`}
        hidden={!open}
        onKeyDown={onMenuKey}
        className="absolute top-full left-0 z-50 mt-1.5 max-h-[60vh] min-w-full overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)"
      >
        {entries.length === (field.multi ? 0 : 1) && <p className="px-2.5 py-1.5 text-[0.8125rem] text-fg-muted">No values yet</p>}
        {entries.map((e) => (
          <button key={e.key} type="button" role={role} aria-checked={e.checked} tabIndex={-1} className={`${ITEM} ${e.checked ? 'font-semibold' : ''}`} onClick={pick(e.value)}>
            <CheckIcon size={14} aria-hidden="true" className={`shrink-0 ${e.checked ? '' : 'invisible'}`} />
            <span className="min-w-0 flex-1 truncate">{e.name}</span>
            {e.count !== undefined && <span className="pl-3 text-xs font-normal text-fg-muted tabular-nums">{e.count}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
