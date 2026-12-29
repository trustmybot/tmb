// The folder view's List / Treemap switch, ported from the TMB plugin's dashboard (plugin/dashboard/web/ui/SegmentedControl.tsx).
// Forked from Primer React SegmentedControl (github.com/primer/react, MIT), rebuilt as a radiogroup on tmb's glass control without @primer/react.
import { useRef, type KeyboardEvent } from 'react';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** How many it holds, after the label. */
  count?: number;
}

/** In a list's header the group, border and padding included, is as high as the controls beside it, and so is each row of tabs once they wrap. */
const GROUP = 'tmb-control inline-flex shrink-0 gap-0.5 p-0.5 in-[[data-list-header]]:flex';
const SEGMENT =
  'min-h-7 cursor-pointer rounded-inner border px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) in-[[data-list-header]]:min-h-[calc(var(--tmb-bar-control)-0.25rem-2px)] in-data-[list-header=""]:text-[0.8125rem] in-[[data-list-header]]:whitespace-nowrap in-data-[list-header=compact]:px-1 in-data-[list-header=compact]:text-xs';
const CHECKED = 'tmb-selected font-semibold text-fg';
const UNCHECKED = 'border-transparent text-fg-muted hover:text-fg';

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
  'data-tour': tour,
}: {
  label: string;
  segments: readonly Segment<T>[];
  value: T;
  onChange: (value: T) => void;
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
    <div role="radiogroup" aria-label={label} data-tour={tour} className={GROUP}>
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
            className={`${SEGMENT} ${checked ? CHECKED : UNCHECKED}`}
          >
            {segment.count === undefined ? segment.label : `${segment.label} ${segment.count}`}
          </button>
        );
      })}
    </div>
  );
}
