// Forked from Primer CSS Box (github.com/primer/css, MIT), rebuilt as a tmb glass card without Primer CSS.
import type { HTMLAttributes } from 'react';

type Props = HTMLAttributes<HTMLElement>;
const join = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base);

export function Box({ className, ...rest }: Props) {
  return <div {...rest} className={join('tmb-card', className)} />;
}

export function BoxHeader({ className, ...rest }: Props) {
  return <header {...rest} className={join('rounded-t-card border-b border-(--tmb-line) px-4 py-3', className)} />;
}

export function BoxRow({ className, ...rest }: Props) {
  return <div {...rest} className={join('border-t border-(--tmb-line) px-4 py-3 first:border-t-0 [header+&]:border-t-0', className)} />;
}
