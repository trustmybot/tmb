// A role's or a person's mark on a glass chip: tmb's logo mark, the user's or a built-in role's icon,
// else the name's first two letters. It is decorative, as the name always stands in words beside it.
// An icon or letters take the text colour, as colour is the status tones' alone; the logo keeps its own.
import type { ComponentProps } from 'react';
import { TmbMark } from '../ui/index.ts';
import { roleIcon } from './roleIcons.tsx';

export const AVATAR_SIZE = {
  small: { tile: 'size-5 text-[9px]', radius: 'rounded-chip', icon: 12 },
  medium: { tile: 'size-10 text-[13px]', radius: 'rounded-control', icon: 20 },
} as const;
export type AvatarSize = keyof typeof AVATAR_SIZE;

function Mark({ author, size }: { author: string; size: AvatarSize }) {
  const { icon, radius } = AVATAR_SIZE[size];
  if (author.toLowerCase() === 'tmb') return <TmbMark size={icon} className={`size-full ${radius}`} />;
  const Icon = roleIcon(author);
  return Icon ? <Icon size={icon} strokeWidth={2} aria-hidden="true" focusable="false" /> : (author || '?').slice(0, 2).toUpperCase();
}

/** The glass chip itself, for a mark of any kind. */
export function AvatarTile({ size, className = '', ...span }: { size: AvatarSize } & ComponentProps<'span'>) {
  return (
    <span
      {...span}
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${AVATAR_SIZE[size].tile} ${AVATAR_SIZE[size].radius} ${className}`}
    />
  );
}

export function Avatar({ author, size = 'medium', className }: { author: string; size?: AvatarSize; className?: string }) {
  return (
    <AvatarTile aria-hidden="true" size={size} className={className}>
      <Mark author={author} size={size} />
    </AvatarTile>
  );
}
