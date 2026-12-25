import type { ReactNode } from 'react';

export function Subhead({ children, 'data-tour': tour }: { children: ReactNode; 'data-tour'?: string }) {
  return <h2 data-tour={tour} className="mb-4 border-b border-(--tmb-line) pb-2 text-base font-semibold text-fg">{children}</h2>;
}
