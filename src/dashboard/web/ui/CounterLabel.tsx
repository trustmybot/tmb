// Forked from Primer React CounterLabel (github.com/primer/react, MIT), rebuilt as a tmb chip without @primer/react.
import type { ReactNode } from 'react';

const SCHEME = {
  primary: 'tmb-tinted tmb-tone-neutral text-fg',
  secondary: 'border border-(--tmb-line) bg-(--tmb-field) text-fg',
} as const;

export function CounterLabel({ scheme = 'secondary', children }: { scheme?: keyof typeof SCHEME; children: ReactNode }) {
  return (
    <span
      className={`inline-block min-w-5 rounded-chip px-1.5 text-center text-xs font-medium leading-[18px] ${SCHEME[scheme]}`}
    >
      {children}
    </span>
  );
}
