// Forked from Primer React Flash (github.com/primer/react, MIT), rebuilt as a tmb glass banner tinted by its tone without @primer/react.
import { AlertIcon, CheckCircleIcon, InfoIcon, StopIcon, type Icon } from '@primer/octicons-react';
import type { ReactNode } from 'react';

export type FlashVariant = 'default' | 'success' | 'warning' | 'danger';

const VARIANT: Record<FlashVariant, { icon: Icon; tone: string }> = {
  default: { icon: InfoIcon, tone: 'tmb-tone-accent' },
  success: { icon: CheckCircleIcon, tone: 'tmb-tone-ok' },
  warning: { icon: AlertIcon, tone: 'tmb-tone-warn' },
  danger: { icon: StopIcon, tone: 'tmb-tone-bad' },
};

export function Flash({ variant = 'default', children }: { variant?: FlashVariant; children: ReactNode }) {
  const { icon: FlashIcon, tone } = VARIANT[variant];
  return (
    <div role={variant === 'danger' ? 'alert' : undefined} className={`tmb-tinted flex items-start gap-2 rounded-control px-4 py-3 text-sm text-fg backdrop-blur-md ${tone}`}>
      <FlashIcon size={16} className="mt-0.5 shrink-0 text-(--tone-text)" aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
