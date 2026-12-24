// Forked from Primer React Label (github.com/primer/react, MIT), rebuilt as a tmb chip tinted by its status tone without @primer/react.
import type { ReactNode } from 'react';

export type LabelVariant = 'default' | 'primary' | 'secondary' | 'accent' | 'success' | 'attention' | 'severe' | 'danger' | 'done';

export const LABEL_COLORS: Record<LabelVariant, string> = {
  default: 'tmb-tone-neutral',
  primary: 'tmb-tone-neutral',
  secondary: 'tmb-tone-neutral',
  accent: 'tmb-tone-run',
  success: 'tmb-tone-ok',
  attention: 'tmb-tone-warn',
  severe: 'tmb-tone-warn',
  danger: 'tmb-tone-bad',
  done: 'tmb-tone-accent',
};

export const LABEL_PAD_X = 7;
export const LABEL_BORDER = 1;
export const LABEL_ICON = 12;
export const LABEL_ICON_GAP = 4;

export const labelClass = (variant: LabelVariant = 'default') =>
  `tmb-tinted inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-chip px-[7px] text-xs font-medium leading-none text-fg ${LABEL_COLORS[variant]}`;

export function Label({ variant = 'default', children, 'data-tour': tour }: { variant?: LabelVariant; children: ReactNode; 'data-tour'?: string }) {
  return <span data-tour={tour} className={labelClass(variant)}>{children}</span>;
}
