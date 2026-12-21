import { TextShimmerWave } from '../ui/index.ts';
import { statusLook, toneClass } from './status.ts';

const SIZE = {
  small: 'h-5 gap-1 px-[7px] text-xs',
  medium: 'h-8 gap-1.5 px-3 text-sm',
} as const;

const ICON = { small: 12, medium: 16 } as const;

/** A status as a chip: its tone on the fill, border and icon, its icon and its word; a running status's word shimmers. */
export function Badge({ value, size = 'small', children }: { value: unknown; size?: keyof typeof SIZE; children?: string }) {
  const { tone, icon: StatusIcon, word } = statusLook(value);
  const text = children ?? word;
  return (
    <span
      data-status-tone={tone}
      className={`tmb-tinted inline-flex items-center whitespace-nowrap rounded-chip font-medium leading-none text-fg ${SIZE[size]} ${toneClass(tone)}`}
    >
      <StatusIcon size={ICON[size]} aria-hidden="true" className="shrink-0 text-(--tone-text)" />
      {tone === 'run' ? <TextShimmerWave>{text}</TextShimmerWave> : text}
    </span>
  );
}
