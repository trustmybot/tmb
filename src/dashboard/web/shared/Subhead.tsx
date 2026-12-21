import type { ReactNode } from 'react';

export function Subhead({ children }: { children: ReactNode }) {
  return <h2 className="mb-4 border-b border-(--tmb-line) pb-2 text-base font-semibold text-fg">{children}</h2>;
}
