import type { ReactNode } from 'react';

/** One part of the issue sidebar: its title, what stands at the title's end, and its value. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section data-sidebar-section={title} data-tour={`section-${title}`} className="border-b border-(--tmb-line) py-4 text-xs first:pt-0 last:border-b-0">
      <h3 className="mb-2 flex items-center justify-between gap-2 font-semibold text-fg-muted">
        {title}
        {aside}
      </h3>
      {children}
    </section>
  );
}

/** A named group inside a section. */
export function Group({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="mt-3 first:mt-0">
      <h4 className="mb-1 flex justify-between gap-2 font-semibold text-fg-muted">
        {title}
        {aside}
      </h4>
      {children}
    </div>
  );
}

export const None = () => <span className="text-fg-muted">None</span>;
