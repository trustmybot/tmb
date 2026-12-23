// One headline measure: its name, a link to what explains it, its value as plain text, what that rests
// on, and a sparkline beside it. On too few rows it says so in words and draws no line.
import type { ReactNode } from 'react';
import { Sparkline, type SparklineProps } from './Sparkline.tsx';

export interface KpiTileProps {
  title: string;
  /** Where the measure is explained. */
  href: string;
  value: string;
  /** The value with every digit, where `value` is short. */
  exact?: string;
  /** What the value rests on, such as "on 12 tasks". */
  basis: string;
  /** What a value on too few rows is called, by what it counts, such as "few tasks"; left out when it rests on enough. */
  few?: string;
  /** The value's interval in words. */
  interval?: string;
  /** How the value changed, in words and with an icon. */
  change?: ReactNode;
  /** What else a reader must know, such as that the value is as of now. */
  note?: string;
  sparkline?: SparklineProps;
}

export function KpiTile({ title, href, value, exact, basis, few, interval, change, note, sparkline }: KpiTileProps) {
  return (
    <div role="group" aria-label={title} data-kpi-tile="" className="tmb-card flex min-w-0 flex-col gap-1 px-4 py-3">
      <a href={href} className="tmb-link self-start text-xs">
        {title}
      </a>
      <div className="flex min-w-0 items-center gap-3">
        <span className="shrink-0 text-2xl font-semibold text-fg tabular-nums" data-kpi-value="" title={exact}>
          {value}
        </span>
        {sparkline && few === undefined && (
          <div className="min-w-0 flex-1">
            <Sparkline {...sparkline} />
          </div>
        )}
      </div>
      <span className="text-xs text-fg-muted tabular-nums" data-kpi-basis="">
        {basis}
        {few !== undefined && (
          <>
            , <span className="font-semibold text-fg">{few}</span>
          </>
        )}
      </span>
      {interval && (
        <span data-interval="" className="text-xs text-fg-muted tabular-nums">
          {interval}
        </span>
      )}
      {change && <div className="text-xs">{change}</div>}
      {note && <span className="text-xs text-fg-muted">{note}</span>}
    </div>
  );
}
