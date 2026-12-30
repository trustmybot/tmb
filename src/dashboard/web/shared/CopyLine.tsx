import type { ReactNode } from 'react';
import { CopyButton } from '../ui/index.ts';

/** A shortened text and the button that copies the whole `value`, on one line no higher than the text, over which the button reaches. */
export const CopyLine = ({ value, label, children }: { value: string; label: string; children: ReactNode }) => (
  <span className="flex h-[1lh] items-center gap-1">
    {children}
    <CopyButton value={value} label={label} />
  </span>
);
