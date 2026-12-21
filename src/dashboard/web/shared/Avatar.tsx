// A role's or a person's mark: its first two letters on a glass chip. Roles are told apart by their
// letters, never by colour, as colour is the status tones' alone.
const SIZE = { small: 'size-5 rounded-chip text-[9px]', medium: 'size-10 rounded-control text-[13px]' } as const;

export function Avatar({ author, size = 'medium', className = '' }: { author: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`tmb-tinted tmb-tone-accent inline-grid shrink-0 place-items-center font-semibold text-fg shadow-(--tmb-hl) ${SIZE[size]} ${className}`}
    >
      {(author || '?').slice(0, 2).toUpperCase()}
    </span>
  );
}
