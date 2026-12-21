// Forked from Primer CSS Box (github.com/primer/css, MIT), rebuilt as a tmb glass card without Primer CSS.
import type { HTMLAttributes } from 'react';
import { Spotlight } from './Spotlight.tsx';

type Props = HTMLAttributes<HTMLElement>;
const join = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

/** A glass card lit by a spotlight under the pointer, in its status's tone when `tone` names one. */
export function Box({ className, children, tone, ...rest }: Props & { tone?: string }) {
  return (
    <div {...rest} data-spot-host="" data-spot-tone={tone} className={join('tmb-card', className)}>
      {children}
      <Spotlight />
    </div>
  );
}

export function BoxHeader({ className, ...rest }: Props) {
  return <header {...rest} className={join('rounded-t-card border-b border-(--tmb-line) px-4 py-3', className)} />;
}

export function BoxRow({ className, ...rest }: Props) {
  return <div {...rest} data-spot-row="" className={join('border-t border-(--tmb-line) px-4 py-3 first:border-t-0 [header+&]:border-t-0', className)} />;
}
