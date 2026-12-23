// Forked from Primer CSS Box (github.com/primer/css, MIT), rebuilt as a tmb glass card without Primer CSS.
import type { HTMLAttributes, Ref } from 'react';
import { Spotlight } from './Spotlight.tsx';

type Props = HTMLAttributes<HTMLElement>;
const join = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

/** A glass card lit by a spotlight while the pointer or the keyboard focus is on it or on one of its rows, in its status's tone when `tone` names one; a chart's card passes `spotlight={false}`. */
export function Box({ className, children, tone, spotlight = true, ...rest }: Props & { tone?: string; spotlight?: boolean; ref?: Ref<HTMLDivElement> }) {
  return (
    <div {...rest} data-spot-host={spotlight ? '' : undefined} data-spot-tone={spotlight ? tone : undefined} className={join('tmb-card', className)}>
      {children}
      {spotlight && <Spotlight />}
    </div>
  );
}

export function BoxHeader({ className, ...rest }: Props) {
  return <header {...rest} className={join('rounded-t-card border-b border-(--tmb-line) px-4 py-3', className)} />;
}

export function BoxRow({ className, ...rest }: Props) {
  return <div {...rest} data-spot-row="" className={join('border-t border-(--tmb-line) px-4 py-3 first:border-t-0 [header+&]:border-t-0', className)} />;
}
