// One rate as a large sliding number, with its numerator and denominator in words, or "not measured"
// when there is nothing to divide by.
import { SlidingNumber } from '../SlidingNumber.tsx';
import { sharePercent } from './series.ts';

export interface RateTileProps {
  title: string;
  numerator: number;
  denominator: number;
  /** What the denominator counts, such as "tasks". */
  of: string;
  /** What the numerator did, such as "passed their first review". */
  did: string;
  /** Why the numerator was never measured, such as "no check is recorded"; undefined when it was. */
  unmeasured?: string;
  /** The words a rate over few rows gains, such as "few tasks". */
  few?: string;
  /** The rate's interval in words, such as "95% interval 52% to 78%". */
  interval?: string;
}

export const rateWords = ({ numerator, denominator, of, did, few, unmeasured }: Omit<RateTileProps, 'title' | 'interval'>) =>
  unmeasured ? `not measured: ${unmeasured}` : denominator > 0 ? `${numerator.toLocaleString('en-US')} of ${denominator.toLocaleString('en-US')} ${of} ${did}${few ? `, ${few}` : ''}` : `not measured: no ${of} yet`;

export function RateTile(props: RateTileProps) {
  const { title, numerator, denominator, unmeasured } = props;
  const measured = denominator > 0 && !unmeasured;
  const percent = sharePercent(numerator, denominator);
  return (
    <div role="group" aria-label={title} data-rate-tile="" className="tmb-card flex min-w-0 flex-col gap-1 px-4 py-3">
      <span className="text-xs text-fg-muted">{title}</span>
      <span className="text-3xl font-semibold leading-none text-fg tabular-nums">
        {measured ? (
          <>
            <SlidingNumber value={percent} />
            <span aria-hidden="true">%</span>
            <span className="sr-only">{percent}%</span>
          </>
        ) : (
          <span className="text-base font-medium text-fg-muted">not measured</span>
        )}
      </span>
      <span className="text-xs text-fg-muted">{rateWords(props)}</span>
      {measured && props.interval && (
        <span data-interval="" className="text-xs text-fg-muted">
          {props.interval}
        </span>
      )}
    </div>
  );
}
