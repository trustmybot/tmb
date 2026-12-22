import type { TaskTokenTotal, TokenUsage } from '../api/index.ts';
import { exactCount, shortCount } from './counts.ts';

const capitalized = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Tokens in short form with the exact count in the title, or "not measured"; its row has room after the tokens for an amount. */
export function TokenFigure({ total, named = false, note }: { total: number | null; named?: boolean; note?: string }) {
  const exact = total === null ? 'No tokens measured' : `${exactCount(total)} tokens`;
  const words = total === null ? `${named ? 'tokens ' : ''}not measured` : `${shortCount(total)}${named ? ' tokens' : ''}`;
  return (
    <span data-usage className="inline-flex items-baseline gap-x-2">
      <span title={note ? `${exact}, ${note}` : exact}>{words}</span>
    </span>
  );
}

export const hasRuns = (tokens: unknown): tokens is TaskTokenTotal => typeof tokens === 'object' && tokens !== null && (tokens as TaskTokenTotal).runs > 0;

/** A task's total, marked "not all measured" when it leaves runs out. */
export function TaskTokens({ tokens, named }: { tokens: TaskTokenTotal; named?: boolean }) {
  const { total, runs, notMeasured } = tokens;
  return (
    <>
      <TokenFigure total={total} named={named} note={notMeasured > 0 ? `${exactCount(notMeasured)} of ${exactCount(runs)} runs not measured` : undefined} />
      {total !== null && notMeasured > 0 ? <span className="text-xs text-fg-muted">not all measured</span> : null}
    </>
  );
}

/** A run's tokens by kind and their sum. */
export function UsageBreakdown({ usage }: { usage: TokenUsage | null | undefined }) {
  if (!usage) return <TokenFigure total={null} />;
  return (
    <table data-usage-breakdown className="tabular-nums">
      <tbody>
        {usage.kinds.map(({ kind, tokens }) => (
          <tr key={kind}>
            <th scope="row" className="pr-4 text-left font-normal text-fg-muted">{capitalized(kind)}</th>
            <td><TokenFigure total={tokens} /></td>
          </tr>
        ))}
        <tr className="font-semibold">
          <th scope="row" className="pr-4 text-left">Total</th>
          <td><TokenFigure total={usage.total} /></td>
        </tr>
      </tbody>
    </table>
  );
}
