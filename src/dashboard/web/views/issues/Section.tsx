import type { ReactNode } from 'react';

/** One part of a sidebar: its title, drawn as `heading` when given, what stands right after the title and at the far end of its line, and its value. */
export function Section({ title, heading = title, afterTitle, aside, children }: { title: string; heading?: ReactNode; afterTitle?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section data-sidebar-section={title} data-tour={`section-${title}`} className="border-b border-(--tmb-line) py-4 text-xs first:pt-0 last:border-b-0">
      <h3 className="mb-2 flex items-center justify-between gap-2 font-semibold text-fg-muted">
        <span className="flex items-center">
          {heading}
          {afterTitle}
        </span>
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
