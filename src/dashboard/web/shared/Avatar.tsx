// A role's or a person's mark on a glass chip: a built-in role's icon, else the name's first two letters.
// It is decorative, as the name always stands in words beside it, and it takes the text colour, as
// colour is the status tones' alone.
import { roleIcon } from './roleIcons.tsx';

const SIZE = {
  small: { tile: 'size-5 rounded-chip text-[9px]', icon: 12 },
  medium: { tile: 'size-10 rounded-control text-[13px]', icon: 20 },
} as const;

export function Avatar({ author, size = 'medium', className = '' }: { author: string; size?: keyof typeof SIZE; className?: string }) {
  const Icon = roleIcon(author);
  return (
    <span
      aria-hidden="true"
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${SIZE[size].tile} ${className}`}
    >
      {Icon ? <Icon size={SIZE[size].icon} strokeWidth={2} aria-hidden="true" focusable="false" /> : (author || '?').slice(0, 2).toUpperCase()}
    </span>
  );
}
