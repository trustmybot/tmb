import type { ReactNode } from 'react';

export const Muted = ({ children }: { children: ReactNode }) => <p className="text-sm text-fg-muted">{children}</p>;

export const InlineCode = ({ children }: { children: ReactNode }) => (
  <code className="rounded-chip bg-(--tmb-field) px-[.4em] py-[.2em] font-mono text-xs break-all">{children}</code>
);

export const Meta = ({ children }: { children: ReactNode }) => <span className="text-xs text-fg-muted">{children}</span>;

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 data-tour={`section-${title}`} className="border-b border-(--borderColor-muted) pb-2 text-base font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}
