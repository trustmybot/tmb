// tmb's, a planner's or a person's mark on a glass chip: tmb's logo mark, the planner's icon, the user's
// while git has no name for them, else the name's first two letters. It is decorative, as the name always stands in words beside it.
// An icon or letters take the text colour, as colour is the status tones' alone; the logo keeps its own.
import type { ComponentProps } from 'react';
import { TmbMark } from '../ui/index.ts';
import type { BilledAs } from '../api/index.ts';
import { ApiMark, LocalMark } from './BillingMark.tsx';
import { roleIcon } from './roleIcons.tsx';
import { USER, userName } from './userName.ts';

export const AVATAR_SIZE = {
  small: { tile: 'size-5 text-[9px]', radius: 'rounded-chip', icon: 12, mark: { width: 13, className: '-right-1.5 -bottom-1' } },
  medium: { tile: 'size-10 text-[13px]', radius: 'rounded-control', icon: 20, mark: { width: 20, className: '-right-1.5 -bottom-1.5' } },
} as const;
export type AvatarSize = keyof typeof AVATAR_SIZE;

/** The billings a chip marks, in words; it leaves any other unsaid. */
const BILLING_WORDS: Readonly<Partial<Record<BilledAs, string>>> = { api: 'billed by the API', local: 'local model' };

/** Whether a chip marks the billing, which its words, or those that stand in for them, then always say. */
export const isMarked = (billedAs: BilledAs | undefined): boolean => billedAs !== undefined && billedAs in BILLING_WORDS;

/** A name, then the billing where a chip marks it. */
export function withBilling(name: string, billedAs?: BilledAs): string {
  const billing = billedAs && BILLING_WORDS[billedAs];
  return billing ? `${name}, ${billing}` : name;
}

/** What a chip that stands for something in words says, to a screen reader and on hover. */
export function chipName(name: string, billedAs?: BilledAs) {
  const words = withBilling(name, billedAs);
  return { role: 'img', 'aria-label': words, title: words } as const;
}

const lettersOf = (name: string) => (name || '?').slice(0, 2).toUpperCase();

export function RoleMark({ author, size }: { author: string; size: AvatarSize }) {
  const { icon } = AVATAR_SIZE[size];
  if (author.toLowerCase() === 'tmb') return <TmbMark size={icon} bladesOnly />;
  const user = author === USER ? userName() : null;
  if (user !== null) return lettersOf(user);
  const Icon = roleIcon(author);
  return Icon ? <Icon size={icon} strokeWidth={2} aria-hidden="true" focusable="false" /> : lettersOf(author);
}

/** The glass chip itself, for a mark of any kind; `billedAs` marks what the API billed and what ran on a local model. */
export function AvatarTile({ size, billedAs, className = '', children, ...span }: { size: AvatarSize; billedAs?: BilledAs } & ComponentProps<'span'>) {
  return (
    <span
      {...span}
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${AVATAR_SIZE[size].tile} ${AVATAR_SIZE[size].radius} ${isMarked(billedAs) ? 'relative' : ''} ${className}`}
    >
      {children}
      {billedAs === 'api' && <ApiMark {...AVATAR_SIZE[size].mark} />}
      {billedAs === 'local' && <LocalMark {...AVATAR_SIZE[size].mark} />}
    </span>
  );
}

export function Avatar({ author, size = 'medium', className }: { author: string; size?: AvatarSize; className?: string }) {
  return (
    <AvatarTile aria-hidden="true" size={size} className={className}>
      <RoleMark author={author} size={size} />
    </AvatarTile>
  );
}
