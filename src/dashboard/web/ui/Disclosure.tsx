// Forked from Primer CSS Details (github.com/primer/css, MIT), rebuilt on native <details>/<summary> as a tmb glass card without Primer CSS.
import { ChevronRightIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';

const SIZE = {
  small: 'gap-1.5 px-3 py-1 text-xs',
  medium: 'gap-2 px-4 py-2 text-sm',
} as const;

type DisclosureProps = {
  summary: ReactNode;
  defaultOpen?: boolean;
  /** Whether it is open, for a page that keeps that itself. */
  fold?: { isOpen: boolean; onToggle: (isOpen: boolean) => void };
  size?: keyof typeof SIZE;
  /** Keeps the summary on one line, for its parts to truncate, where it would wrap. */
  oneLine?: boolean;
  children: ReactNode;
};

export function Disclosure({ summary, defaultOpen = false, fold, size = 'medium', oneLine = false, children }: DisclosureProps) {
  return (
    <details open={fold?.isOpen ?? defaultOpen} onToggle={fold && ((e) => fold.onToggle(e.currentTarget.open))} className="tmb-card [&[open]>summary]:rounded-b-none [&[open]>summary>svg]:rotate-90">
      <summary className={`flex cursor-pointer list-none items-center rounded-card ${SIZE[size]} hover:bg-(--tmb-surface-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) [&::-webkit-details-marker]:hidden`}>
        <ChevronRightIcon size={16} aria-hidden="true" className="shrink-0 text-fg-muted transition-transform motion-reduce:transition-none" />
        <span className={`flex min-w-0 ${oneLine ? 'flex-1 flex-nowrap' : 'flex-wrap'} items-center gap-2`}>{summary}</span>
      </summary>
      <div className="border-t border-(--tmb-line) px-4 py-3">{children}</div>
    </details>
  );
}
