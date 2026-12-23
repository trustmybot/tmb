import type { AmountTotal, Row, ShownAmount, TaskAmountTotal } from '../api/index.ts';
import type { Column } from './DataTable.tsx';

const MONEY = 'font-mono text-xs tabular-nums';

/** An amount to the cent; one under a cent keeps two digits, so it never reads as zero. */
const shortFigure = (value: number) =>
  value.toLocaleString('en-US', value !== 0 && Math.abs(value) < 0.01 ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** An amount with every digit the record holds. */
const exactFigure = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 10 });

/** Money with its currency's code: "USD 3.71", or "USD 1.20 to 3.40" when its two ends read apart. */
function moneyText({ currency, low, high }: AmountTotal, figure: (value: number) => string): string {
  const [from, to] = [figure(low), figure(high)];
  return `${currency} ${from === to ? from : `${from} to ${to}`}`;
}

const amountTitle = (totals: AmountTotal[], notes: string[]) => [totals.map((total) => moneyText(total, exactFigure)).join(', '), ...notes].join('\n');

/** Each currency's total beside the next, never added, then in words what it leaves out; nothing when nothing was priced. */
function AmountFigure({ totals, notes, stacked, title }: { totals: AmountTotal[]; notes: string[]; stacked: boolean; title: string[] }) {
  if (totals.length === 0) return null;
  return (
    <span data-amount title={amountTitle(totals, title)} className={stacked ? 'inline-flex flex-col items-end' : 'inline-flex flex-wrap items-baseline gap-x-1.5'}>
      {totals.map((total) => (
        <span key={total.currency} className={MONEY}>
          {`${moneyText(total, shortFigure)} `}
        </span>
      ))}
      {notes.length > 0 ? <span className="text-xs text-fg-muted">{notes.join(', ')}</span> : null}
    </span>
  );
}

const gapText = ({ day, reason }: ShownAmount['gaps'][number]) => (day === null ? reason : `${day}: ${reason}`);

/** A run's stored amount as the record's reads give it; null when it has none. */
export const amountOf = (run: Row) => (run['amount'] ?? null) as ShownAmount | null;

export function RunAmount({ amount, stacked = false }: { amount: ShownAmount; stacked?: boolean }) {
  return <AmountFigure totals={amount.totals} notes={amount.partial ? ['partial'] : []} stacked={stacked} title={amount.gaps.map(gapText)} />;
}

const gapNotes = ({ partial, runs, priced }: TaskAmountTotal) => [...(priced < runs ? [`${priced} of ${runs} runs have an amount`] : []), ...(partial ? ['Some runs have tokens with no price'] : [])];

/** The amount of several runs together on one line, to the cent: "USD 4.85". */
export const amountWords = ({ totals }: Pick<TaskAmountTotal, 'totals'>) => totals.map((total) => moneyText(total, shortFigure)).join(', ');

/** The same with every digit the record holds. */
export const exactAmountWords = ({ totals }: Pick<TaskAmountTotal, 'totals'>) => totals.map((total) => moneyText(total, exactFigure)).join(', ');

/** How a chart writes values in one currency, to the cent: "USD 4.85". */
export const moneyFormat = (currency: string) => (value: number) => moneyText({ currency, low: value, high: value }, shortFigure);

/** That amount with every digit the record holds, and what it leaves out. */
export const taskAmountTitle = (amount: TaskAmountTotal) => amountTitle(amount.totals, gapNotes(amount));

/** The amount of several runs together, with how many of them are priced when not all are. */
export function TaskAmount({ amount, stacked = false }: { amount: TaskAmountTotal; stacked?: boolean }) {
  const { totals, partial, runs, priced } = amount;
  const some = priced < runs;
  return <AmountFigure totals={totals} notes={[...(partial ? ['partial'] : []), ...(some ? [`${priced} of ${runs} runs`] : [])]} stacked={stacked} title={gapNotes(amount)} />;
}

export const runAmountCell = (r: Row) => {
  const amount = amountOf(r);
  return amount && <RunAmount amount={amount} stacked />;
};

const totalsIn = (r: Row): AmountTotal[] => (r['amount'] as { totals: AmountTotal[] } | null | undefined)?.totals ?? [];

/** Orders amounts by currency code first, as two currencies are never compared, then by the low end and the high end. */
function compareAmounts(a: Row, b: Row): number {
  const [left, right] = [totalsIn(a), totalsIn(b)];
  for (const [i, total] of left.entries()) {
    const other = right[i];
    if (other === undefined) return 1;
    const order = total.currency.localeCompare(other.currency) || total.low - other.low || total.high - other.high;
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** An Amount column, a row with no amount last in both directions. */
export const amountColumn = (more: Pick<Column, 'cell' | 'title' | 'hideBelow'>): Column => ({
  key: 'amount',
  header: 'Amount',
  align: 'end',
  sortValue: (r) => (totalsIn(r).length > 0 ? totalsIn(r) : null),
  compare: compareAmounts,
  emptyLast: true,
  ...more,
});

/** A run's amount, the prices behind it and each gap's reason. */
export function AmountBreakdown({ amount }: { amount: ShownAmount }) {
  const { prices, gaps } = amount;
  return (
    <div data-amount-breakdown className="space-y-1.5">
      <RunAmount amount={amount} />
      {prices.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="tabular-nums">
            <thead>
              <tr className="text-left text-fg-muted">
                <th scope="col" className="pr-4 font-normal">Model</th>
                <th scope="col" className="pr-4 font-normal">Token kind</th>
                <th scope="col" className="pr-4 text-right font-normal">Price per million tokens</th>
                <th scope="col" className="font-normal">Valid from</th>
              </tr>
            </thead>
            <tbody>
              {prices.map(({ model, kind, conditions, amount: price, currency, validFrom }, i) => (
                <tr key={i} data-price>
                  <td className="pr-4">{model}</td>
                  <td className="pr-4">{conditions ? `${kind}, ${conditions}` : kind}</td>
                  <td className={`pr-4 text-right ${MONEY}`}>{moneyText({ currency, low: price, high: price }, exactFigure)}</td>
                  <td className="whitespace-nowrap">{validFrom}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {gaps.length > 0 ? (
        <ul aria-label="Tokens with no amount">
          {gaps.map((gap, i) => (
            <li key={i} data-amount-gap>
              {gapText(gap)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
