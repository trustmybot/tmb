// The folder view's List / Treemap switch, ported from the TMB plugin's dashboard (plugin/dashboard/web/ui/SegmentedControl.tsx).
// Forked from Primer React SegmentedControl (github.com/primer/react, MIT), rebuilt as a radiogroup on tmb's glass control without @primer/react.
// SegmentedLinks draws the same group for a page's parts, each a link.
import type { Icon } from '@primer/octicons-react';
import { type ReactNode, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { HoverHighlight, useOverflow } from '../../ui/index.ts';

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** Stands before the label. */
  icon?: Icon;
  /** How many it holds, after the label. */
  count?: number;
}

/** In a list's header the group, border and padding included, is as high as the controls beside it, and a group wider than its place scrolls sideways inside its glass. */
const GROUP = 'tmb-control inline-flex max-w-full shrink-0 in-[[data-list-header]]:flex';
const SEGMENT =
  'min-h-7 cursor-pointer rounded-inner border px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) in-[[data-list-header]]:min-h-[calc(var(--tmb-bar-control)-0.25rem-2px)] in-data-[list-header=""]:text-[0.8125rem] in-data-[list-header=compact]:px-1 in-data-[list-header=compact]:text-xs';
const CHECKED = 'tmb-selected font-semibold text-fg';
const UNCHECKED = 'border-transparent text-fg-muted hover:text-fg';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function segmentKey(index: number, key: string, count: number): number | null {
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const step = STEP[key];
  return step === undefined ? null : (index + step + count) % count;
}

/** The segments in a row that scrolls sideways when it is wider than its place, with the one at `chosen` kept in view. */
function SegmentRow({ chosen, children }: { chosen: number; children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);
  useLayoutEffect(() => {
    const box = scroller.current;
    const segment = box?.querySelectorAll('[data-hover-highlight-row]')[chosen];
    if (!box || !segment || typeof ResizeObserver === 'undefined') return;
    // Moves this box alone: scrollIntoView would scroll the page to it as well.
    const centre = () => {
      const [view, at] = [box.getBoundingClientRect(), segment.getBoundingClientRect()];
      box.scrollLeft += at.left + at.width / 2 - (view.left + view.width / 2);
    };
    centre();
    const resize = new ResizeObserver(centre);
    for (const el of [box, ...box.children]) resize.observe(el);
    return () => resize.disconnect();
  }, [chosen]);
  return (
    <div ref={scroller} className="tmb-segments" data-more-before={overflow.before ? '' : undefined} data-more-after={overflow.after ? '' : undefined}>
      <div data-hover-highlight-host="rows" className="flex w-max gap-0.5 p-0.5">
        {children}
        <HoverHighlight />
      </div>
    </div>
  );
}

const segmentClass = (isChosen: boolean, hasIcon: boolean) => `${SEGMENT} ${isChosen ? CHECKED : UNCHECKED}${hasIcon ? ' inline-flex items-center gap-1.5' : ''}`;

function SegmentWords({ icon: SegmentIcon, label, count }: Pick<Segment<string>, 'icon' | 'label' | 'count'>) {
  return (
    <>
      {SegmentIcon && <SegmentIcon size={16} aria-hidden="true" />}
      {count === undefined ? label : `${label} ${count}`}
    </>
  );
}

export interface LinkSegment {
  href: string;
  label: string;
  icon?: Icon;
  isCurrent: boolean;
}

/** The parts of a page as links in one group, the open one marked. */
export function SegmentedLinks({ label, links }: { label: string; links: readonly LinkSegment[] }) {
  return (
    <nav aria-label={label} className={GROUP}>
      <SegmentRow chosen={links.findIndex(({ isCurrent }) => isCurrent)}>
        {links.map(({ href, label: name, icon, isCurrent }) => (
          <a key={name} data-hover-highlight-row="" data-tour={`part-${name}`} href={href} aria-current={isCurrent ? 'page' : undefined} className={segmentClass(isCurrent, icon !== undefined)}>
            <SegmentWords icon={icon} label={name} />
          </a>
        ))}
      </SegmentRow>
    </nav>
  );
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
      <SegmentRow chosen={segments.findIndex((segment) => segment.value === value)}>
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
              data-hover-highlight-row=""
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(segment.value)}
              onKeyDown={onKeyDown(i)}
              className={segmentClass(checked, segment.icon !== undefined)}
            >
              <SegmentWords icon={segment.icon} label={segment.label} count={segment.count} />
            </button>
          );
        })}
      </SegmentRow>
    </div>
  );
}
