// The folder view's List / Treemap switch, ported from the TMB plugin's dashboard (plugin/dashboard/web/ui/SegmentedControl.tsx).
// Forked from Primer React SegmentedControl (github.com/primer/react, MIT), rebuilt as a radiogroup on tmb's glass control without @primer/react.
import { useRef, type KeyboardEvent } from 'react';
import { CounterLabel } from '../../ui/index.ts';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** How many it holds, in a counter beside the label. */
  count?: number;
}

const LOOK = {
  glass: {
    group: 'tmb-control inline-flex shrink-0 gap-0.5 p-0.5',
    segment: 'min-h-7 cursor-pointer rounded-inner border px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)',
    checked: 'tmb-selected font-semibold text-fg',
    unchecked: 'border-transparent text-fg-muted hover:text-fg',
  },
  plain: { group: 'inline-flex shrink-0', segment: 'tmb-bar-tab in-[[data-list-header=compact]]:*:px-1', checked: 'tmb-bar-tab-open font-semibold text-fg', unchecked: 'text-fg-muted hover:text-fg' },
} as const;

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function segmentKey(index: number, key: string, count: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const step = STEP[key];
  return step === undefined ? null : (index + step + count) % count;
}

export function SegmentedControl<T extends string>({
  label,
  segments,
  value,
  onChange,
  look = 'glass',
  'data-tour': tour,
}: {
  label: string;
  segments: readonly Segment<T>[];
  value: T;
  onChange: (value: T) => void;
  /** `plain` draws text tabs for a list's header bar, the checked one underlined. */
  look?: keyof typeof LOOK;
  'data-tour'?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (index: number) => (e: KeyboardEvent) => {
    const next = segmentKey(index, e.key, segments.length);
    if (next === null) return;
    e.preventDefault();
    buttons.current[next]?.focus();
    onChange(segments[next]!.value);
  };
  return (
    <div role="radiogroup" aria-label={label} data-tour={tour} className={LOOK[look].group}>
      {segments.map((segment, i) => {
        const checked = segment.value === value;
        return (
          <button
            key={segment.value}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(segment.value)}
            onKeyDown={onKeyDown(i)}
            className={`${LOOK[look].segment} ${checked ? LOOK[look].checked : LOOK[look].unchecked}`}
          >
            {segment.label}
            {segment.count !== undefined && (
              <>
                {' '}
                <CounterLabel>{segment.count}</CounterLabel>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
