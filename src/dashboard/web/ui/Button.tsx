// Forked from Primer React Button (github.com/primer/react, MIT), rebuilt as tmb glass controls on Primer sizes without @primer/react.
import type { Icon } from '@primer/octicons-react';
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import { HoverHighlight } from './HoverHighlight.tsx';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'invisible';
export type ButtonSize = 'small' | 'medium';

const BASE =
  'inline-flex cursor-pointer items-center justify-center rounded-control border font-medium whitespace-nowrap text-fg select-none transition-[color,background-color,border-color,transform] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) motion-reduce:active:translate-y-0';

const SIZE: Record<ButtonSize, string> = {
  small: 'min-h-(--control-small-size) gap-(--control-small-gap) px-(--control-small-paddingInline-condensed) text-xs',
  medium: 'min-h-(--control-medium-size) gap-(--control-medium-gap) px-(--control-medium-paddingInline-normal) text-sm',
};

const VARIANT: Record<ButtonVariant, string> = {
  default: 'border-(--tmb-line) bg-(--tmb-field) shadow-(--tmb-hl) backdrop-blur-md not-disabled:hover:border-(--tmb-line-strong)',
  primary: 'tmb-button-primary font-semibold shadow-(--tmb-hl) backdrop-blur-md',
  danger: 'tmb-tone-bad tmb-tinted shadow-(--tmb-hl) not-disabled:hover:border-(--tone)',
  invisible: 'border-transparent bg-transparent text-fg-muted not-disabled:hover:text-fg',
};

const ICON: Record<ButtonVariant, string> = {
  default: 'text-fg-muted',
  primary: 'text-fg',
  danger: 'text-(--tone-text)',
  invisible: 'text-fg-muted',
};

export const buttonClass = (variant: ButtonVariant = 'default', size: ButtonSize = 'medium') => `${BASE} ${SIZE[size]} ${VARIANT[variant]}`;

type Common = { variant?: ButtonVariant; size?: ButtonSize; leadingVisual?: Icon; children?: ReactNode };
type AnchorProps = Common & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
type NativeButtonProps = Common & ButtonHTMLAttributes<HTMLButtonElement> & { href?: undefined };

export function Button(props: AnchorProps | NativeButtonProps) {
  const { variant = 'default', size = 'medium', leadingVisual: Visual, children, className, ...rest } = props;
  const classes = className ? `${buttonClass(variant, size)} ${className}` : buttonClass(variant, size);
  const highlight = { 'data-hover-highlight-host': '', 'data-hover-highlight-tone': variant === 'danger' ? 'bad' : undefined };
  const content = (
    <>
      {Visual && <Visual size={16} className={ICON[variant]} aria-hidden="true" />}
      {children}
      <HoverHighlight />
    </>
  );
  if (rest.href !== undefined) {
    return (
      <a {...highlight} {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} className={classes}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" {...highlight} {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)} className={classes}>
      {content}
    </button>
  );
}
