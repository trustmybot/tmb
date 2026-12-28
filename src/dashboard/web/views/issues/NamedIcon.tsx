import type { ReactNode } from 'react';

/** What says something by its look alone, such as an icon, named on hover and to a screen reader. */
export const Named = ({ name, className = '', children, ...data }: { name: string; className?: string; children: ReactNode; [data: `data-${string}`]: string | undefined }) => (
  <span {...data} role="img" aria-label={name} title={name} className={`inline-flex shrink-0 items-center ${className}`}>
    {children}
  </span>
);
