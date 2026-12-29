// The header's Repo menu: one glass control of the Theme button's height that names the chosen repo
// in words, and opens a list of "All repos" and each repo, the chosen one marked by a check and
// aria-checked, never by colour alone.
import { CheckIcon, ChevronDownIcon, RepoIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { HoverHighlight } from './HoverHighlight.tsx';

export const ALL_REPOS = 'All repos';

/** A row of a menu that picks one of its choices. */
export const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-inner px-2.5 py-1.5 text-left text-[0.8125rem] whitespace-nowrap text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

export function RepoMenu({ repos, chosen, onChoose }: { repos: readonly string[]; chosen: string | null; onChoose: (repo: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];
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
  const choose = (repo: string | null) => () => {
    close();
    if (repo !== chosen) onChoose(repo);
  };
  const entries: Array<[key: string, name: string, repo: string | null]> = [['', ALL_REPOS, null], ...repos.map((r): [string, string, string] => [r, r, r])];
  return (
    <div ref={root} className="relative shrink-0" data-repo-menu="">
      <button
        ref={trigger}
        type="button"
        data-hover-highlight-host=""
        className="tmb-control flex h-(--tmb-ctl-h) max-w-[14rem] items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKey}
      >
        <RepoIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
        <span className="sr-only">Repo: </span>
        <span className="min-w-0 truncate" data-repo-chosen="">{chosen ?? ALL_REPOS}</span>
        <ChevronDownIcon size={14} aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
        <HoverHighlight />
      </button>
      <div
        id={id}
        role="menu"
        data-hover-highlight-host="rows"
        aria-label="Repo"
        hidden={!open}
        onKeyDown={onMenuKey}
        className="absolute top-full right-0 z-50 mt-1.5 max-h-[60vh] min-w-full overflow-y-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)"
      >
        {entries.map(([key, name, repo]) => {
          const checked = repo === chosen;
          return (
            <button key={key} type="button" role="menuitemradio" data-hover-highlight-row="" aria-checked={checked} tabIndex={-1} className={`${MENU_ITEM} ${checked ? 'font-semibold' : ''}`} onClick={choose(repo)}>
              <CheckIcon size={14} aria-hidden="true" className={`shrink-0 ${checked ? '' : 'invisible'}`} />
              <span>{name}</span>
            </button>
          );
        })}
        {open && <HoverHighlight />}
      </div>
    </div>
  );
}
