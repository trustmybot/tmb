// A role's or a person's mark on a glass chip: tmb's logo mark, the Human's or a built-in role's icon,
// else the name's first two letters. It is decorative, as the name always stands in words beside it.
// An icon or letters take the text colour, as colour is the status tones' alone; the logo keeps its own.
import { TmbMark } from '../ui/index.ts';
import { roleIcon } from './roleIcons.tsx';

const SIZE = {
  small: { tile: 'size-5 text-[9px]', radius: 'rounded-chip', icon: 12 },
  medium: { tile: 'size-10 text-[13px]', radius: 'rounded-control', icon: 20 },
} as const;

function Mark({ author, size }: { author: string; size: keyof typeof SIZE }) {
  const { icon, radius } = SIZE[size];
  if (author.toLowerCase() === 'tmb') return <TmbMark size={icon} className={`size-full ${radius}`} />;
  const Icon = roleIcon(author);
  return Icon ? <Icon size={icon} strokeWidth={2} aria-hidden="true" focusable="false" /> : (author || '?').slice(0, 2).toUpperCase();
}

export function Avatar({ author, size = 'medium', className = '' }: { author: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${SIZE[size].tile} ${SIZE[size].radius} ${className}`}
    >
      <Mark author={author} size={size} />
    </span>
  );
}
