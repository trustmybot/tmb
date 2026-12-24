// The Issues page's Manage button: a menu of links to the pages that belong to issues only, each an
// icon beside its page name, an anchor so the browser can open it in a new tab.
import { ChevronDownIcon, GearIcon, type Icon, ListUnorderedIcon, MilestoneIcon, TagIcon } from '@primer/octicons-react';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { type HelpKey, PAGE_NAME, pageHref } from '../../shared/index.ts';
import { MENU_ITEM } from '../../ui/index.ts';

export const MANAGE_LABEL = 'Manage';

/** The pages the Manage menu links, in the order it lists them. */
export const MANAGED_PAGES: readonly { page: HelpKey; icon: Icon }[] = [
  { page: 'milestones', icon: MilestoneIcon },
  { page: 'labels', icon: TagIcon },
  { page: 'types', icon: ListUnorderedIcon },
];

const TRIGGER =
  'tmb-control flex h-(--tmb-ctl-h) cursor-pointer items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) hover:bg-(--tmb-surface-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)';

export function ManageMenu() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => [...(root.current?.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLAnchorElement);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    } else if (move !== undefined) {
      e.preventDefault();
      all[(move + all.length) % all.length]?.focus();
    }
  };
  return (
    <div ref={root} className="relative shrink-0">
      <button ref={trigger} type="button" data-tour="manage-issues" className={TRIGGER} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} onKeyDown={onTriggerKey}>
        <GearIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
        {MANAGE_LABEL}
        <ChevronDownIcon size={12} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      <div
        id={id}
        role="menu"
        aria-label={MANAGE_LABEL}
        hidden={!open}
        onKeyDown={onMenuKey}
        className="absolute top-full right-0 z-50 mt-1.5 min-w-full rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)"
      >
        {MANAGED_PAGES.map(({ page, icon: PageIcon }) => (
          <a key={page} role="menuitem" tabIndex={-1} href={pageHref(page)} className={`${MENU_ITEM} no-underline`} onClick={() => setOpen(false)}>
            <PageIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
            <span>{PAGE_NAME[page]}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
