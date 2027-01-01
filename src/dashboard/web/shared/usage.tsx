import type { Row, TaskTokenTotal, TokenUsage } from '../api/index.ts';
import { AGENT_RUNS_ONLY, AGENT_RUNS_ONLY_HELP } from './amountSource.ts';
import { exactCount, shortCount } from './counts.ts';

const capitalized = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

const exactTokens = (total: number | null, note?: string) => {
  const exact = total === null ? 'No tokens measured' : `${exactCount(total)} tokens`;
  return note ? `${exact}, ${note}` : exact;
};

/** Tokens in short form with the exact count in the title, or "not measured"; its row has room after the tokens for an amount. */
export function TokenFigure({ total, named = false, note }: { total: number | null; named?: boolean; note?: string }) {
  const words = total === null ? `${named ? 'tokens ' : ''}not measured` : `${shortCount(total)}${named ? ' tokens' : ''}`;
  return (
    <span data-usage className="inline-flex items-baseline gap-x-2">
      <span title={exactTokens(total, note)} className={total === null ? 'text-fg-muted' : undefined}>{words}</span>
    </span>
  );
}

/** What a figure leaves out, in words: its own line under a stacked figure, else in brackets after it in the same text. */
export const LeftOut = ({ stacked, children }: { stacked: boolean; children: string }) => (
  <span className="text-xs text-fg-muted">{stacked ? children : `(${children})`}</span>
);

export const hasRuns = (tokens: unknown): tokens is TaskTokenTotal => typeof tokens === 'object' && tokens !== null && (tokens as TaskTokenTotal).runs > 0;

/** The total of several runs together, and in words how many of them it leaves out: in brackets after the total, or under it when `stacked`. */
export function TaskTokens({ tokens: { total, runs, notMeasured }, named, stacked = false }: { tokens: TaskTokenTotal; named?: boolean; stacked?: boolean }) {
  const leftOut = notMeasured > 0 ? `${exactCount(notMeasured)} of ${exactCount(runs)} runs not measured` : undefined;
  return (
    <>
      {total !== null || named ? <TokenFigure total={total} named={named} note={leftOut} /> : null}
      {leftOut && !stacked ? ' ' : null}
      {leftOut ? <LeftOut stacked={stacked}>{leftOut}</LeftOut> : null}
    </>
  );
}

/** A run's tokens as the record's reads give them, null when it was not measured; never money (trustmybot/tmb#133). */
export const runUsage = (run: Row) => (run['usage'] ?? null) as TokenUsage | null;

/** The one figure for a run's tokens wherever it is shown: the total over every kind, null when it was not measured. */
export const runTokenTotal = (run: Row): number | null => runUsage(run)?.total ?? null;

/** What the figures before it cover, for those of a task, a pull request or an issue. */
export const AgentRunsOnly = () => (
  <span data-covers title={AGENT_RUNS_ONLY_HELP}>
    {AGENT_RUNS_ONLY}
  </span>
);

/** That a run's total leaves some requests out, in short, with how many agents' on its hover; nothing when none is known to be missing. */
export function MissingRequests({ run }: { run: Row }) {
  const agents = Number(run['missing_requests'] ?? 0);
  if (agents === 0) return null;
  return (
    <span data-missing-requests title={`The tokens and the amount may leave out ${exactCount(agents)} ${agents === 1 ? 'agent' : 'agents'} started inside this run, whose requests tmb could not read or could not tell to be this run's.`}>
      {' '}
      <LeftOut stacked={false}>some requests missing</LeftOut>
    </span>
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
