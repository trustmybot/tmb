// tmb's, a planner's or a person's mark on a glass chip: tmb's logo mark, the user's or the planner's icon,
// else the name's first two letters. It is decorative, as the name always stands in words beside it.
// An icon or letters take the text colour, as colour is the status tones' alone; the logo keeps its own.
import type { ComponentProps } from 'react';
import { CHIP_RADIUS, TmbMark } from '../ui/index.ts';
import type { Billed } from '../api/index.ts';
import { ApiBorder } from './ApiBorder.tsx';
import { LocalMark } from './LocalMark.tsx';
import { roleIcon } from './roleIcons.tsx';

export const AVATAR_SIZE = {
  small: { tile: 'size-5 text-[9px]', radius: 'rounded-chip', icon: 12, api: { side: 20, radius: CHIP_RADIUS, stroke: 1.25, dashes: 12 }, local: { width: 13, className: '-right-1.5 -bottom-1' } },
  medium: { tile: 'size-10 text-[13px]', radius: 'rounded-control', icon: 20, api: { side: 40, radius: 11, stroke: 1.5, dashes: 16 }, local: { width: 20, className: '-right-1.5 -bottom-1.5' } },
} as const;
export type AvatarSize = keyof typeof AVATAR_SIZE;

export type BilledAs = Billed['billed_as'];
/** The billings a chip marks, in words; it leaves any other unsaid. */
const BILLING_WORDS: Readonly<Partial<Record<BilledAs, string>>> = { api: 'billed by the API', local: 'local model' };

/** Whether a chip marks the billing, which it then always says. */
export const isMarked = (billedAs: BilledAs | undefined): boolean => billedAs !== undefined && billedAs in BILLING_WORDS;

/** What a chip that stands for something in words says, to a screen reader and on hover. */
export function chipName(name: string, billedAs?: BilledAs) {
  const billing = billedAs && BILLING_WORDS[billedAs];
  const words = billing ? `${name}, ${billing}` : name;
  return { role: 'img', 'aria-label': words, title: words } as const;
}

export function RoleMark({ author, size }: { author: string; size: AvatarSize }) {
  const { icon, radius } = AVATAR_SIZE[size];
  if (author.toLowerCase() === 'tmb') return <TmbMark size={icon} className={`size-full ${radius}`} />;
  const Icon = roleIcon(author);
  return Icon ? <Icon size={icon} strokeWidth={2} aria-hidden="true" focusable="false" /> : (author || '?').slice(0, 2).toUpperCase();
}

/** The glass chip itself, for a mark of any kind; `billedAs` marks what the API billed and what ran on a local model. */
export function AvatarTile({ size, billedAs, className = '', children, ...span }: { size: AvatarSize; billedAs?: BilledAs } & ComponentProps<'span'>) {
  return (
    <span
      {...span}
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${AVATAR_SIZE[size].tile} ${AVATAR_SIZE[size].radius} ${isMarked(billedAs) ? 'relative' : ''} ${billedAs === 'api' ? 'border-transparent' : ''} ${className}`}
    >
      {children}
      {billedAs === 'api' && <ApiBorder {...AVATAR_SIZE[size].api} />}
      {billedAs === 'local' && <LocalMark {...AVATAR_SIZE[size].local} />}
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
