// One section of the Insights page: its heading, and its cards in one column under 768 px, two from there.
import type { ReactNode } from 'react';

export const sectionId = (key: string) => `insights-${key}`;

/** The line under a list that says how many rows are past it. */
export const More = ({ words }: { words?: string }) => (words === undefined ? null : <p className="text-xs text-fg-muted">{words}</p>);

export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={sectionId(id)} aria-labelledby={`${sectionId(id)}-heading`} data-insights-section={id} className="min-w-0 scroll-mt-4 space-y-3">
      <h2 id={`${sectionId(id)}-heading`} className="border-b border-(--borderColor-muted) pb-2 text-xl font-normal text-fg">
        {title}
      </h2>
      <div className="grid min-w-0 items-start gap-6 md:grid-cols-2">{children}</div>
    </section>
  );
}
