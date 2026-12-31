import { Fragment, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { AmountTotal, Row, ShownAmount, TaskAmountTotal, UsageAmount } from '../api/index.ts';
import { AMOUNT_SOURCES_HELP, ESTIMATE_MARK, estimatesIn, REPORTED_BY_VENDOR, runSourceWords, sumSourceWords } from './amountSource.ts';
import type { Column } from './DataTable.tsx';
import { LeftOut } from './usage.tsx';

const MONEY = 'font-mono text-xs tabular-nums';

/** The words for a figure that could have a price and has none; never zero, never blank. */
const NOT_PRICED = <span className="text-fg-muted">not priced</span>;

/** An amount to the cent; one under a cent keeps two digits, so it never reads as zero. */
const shortFigure = (value: number) =>
  value.toLocaleString('en-US', value !== 0 && Math.abs(value) < 0.01 ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** An amount with every digit the record holds. */
const exactFigure = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 10 });

/** Money with its currency's code in the parts a line may break between: "USD 3.71", or "USD 1.20" and "to 3.40" when its two ends read apart. */
function moneyParts({ currency, low, high }: AmountTotal, figure: (value: number) => string): string[] {
  const [from, to] = [figure(low), figure(high)];
  return [`${currency} ${from}`, ...(from === to ? [] : [`to ${to}`])];
}

const moneyText = (total: AmountTotal, figure: (value: number) => string) => moneyParts(total, figure).join(' ');

const amountTitle = (totals: AmountTotal[], notes: string[]) => [totals.map((total) => moneyText(total, exactFigure)).join(', '), ...notes].join('\n');

/** After an estimate's figure and never on a line without it. */
const EstimateMark = () => (
  <span data-estimate className="relative text-xs text-fg-muted">
    <span aria-hidden="true">&nbsp;{ESTIMATE_MARK}</span>
    <span className="sr-only"> estimate</span>
  </span>
);

/** Each currency's total beside the next, never added, then in words whose figure it is, when not tmb's, and what it leaves out; nothing when nothing was priced. */
function AmountFigure({ totals, estimate, origin, leftOut, stacked, inline = false, title }: { totals: AmountTotal[]; estimate: boolean; origin?: string; leftOut: string[]; stacked: boolean; inline?: boolean; title: string[] }) {
  if (totals.length === 0) return null;
  return (
    <span data-amount title={amountTitle(totals, title)} className={inline ? undefined : stacked ? 'inline-flex max-w-32 flex-col items-end whitespace-normal' : 'inline-flex flex-wrap items-baseline gap-x-1.5'}>
      {totals.map((total) => (
        <span key={total.currency}>
          {moneyParts(total, shortFigure).map((part, i, parts) => (
            <Fragment key={part}>
              <span data-amount-part className="whitespace-nowrap">
                <span className={MONEY}>{part}</span>
                {estimate && i === parts.length - 1 ? <EstimateMark /> : null}
              </span>{' '}
            </Fragment>
          ))}
        </span>
      ))}
      {origin ? <span className="text-xs text-fg-muted">{origin}</span> : null}
      {leftOut.length > 0 ? <LeftOut stacked={stacked}>{leftOut.join(', ')}</LeftOut> : null}
    </span>
  );
}

const gapText = ({ day, reason }: ShownAmount['gaps'][number]) => (day === null ? reason : `${day}: ${reason}`);

/** A run's stored amount as the record's reads give it; null when it has none. */
export const amountOf = (run: Row) => (run['amount'] ?? null) as ShownAmount | null;

type VendorCost = NonNullable<ShownAmount['vendorReported']>;
const vendorTotal = ({ amount, currency }: VendorCost): AmountTotal => ({ currency, low: amount, high: amount });

/** Whether a run has a figure to show: tmb's own, or else the vendor's. */
export const hasFigure = ({ totals, vendorReported }: ShownAmount) => totals.length > 0 || vendorReported !== null;

/** Whether a run's amount says anything: a figure, or why it has none. */
export const isExplained = (amount: ShownAmount | null): amount is ShownAmount => amount !== null && (hasFigure(amount) || amount.gaps.length > 0);

/** A run's amount, marked when it is an estimate, or the vendor's own figure when tmb has none. */
export function RunAmount({ amount, stacked = false }: { amount: ShownAmount; stacked?: boolean }) {
  const { totals, partial, source, vendorReported, gaps } = amount;
  const ofVendor = totals.length === 0 && vendorReported !== null;
  return (
    <AmountFigure
      totals={ofVendor ? [vendorTotal(vendorReported)] : totals}
      estimate={source === 'estimate'}
      origin={ofVendor ? REPORTED_BY_VENDOR : undefined}
      leftOut={partial && !ofVendor ? ['partial'] : []}
      stacked={stacked}
      title={[runSourceWords(amount) ?? '', ...gaps.map(gapText)].filter(Boolean)}
    />
  );
}

/** The amount of runs, or of runs and the own usage of the conversation they were started in. */
type SummedAmount = TaskAmountTotal & Partial<Pick<UsageAmount, 'conversations' | 'pricedConversations' | 'estimatedConversations'>>;

/** Whether a sum leaves out tokens other than those of the runs it counts as not priced. */
const isPartial = ({ partial, conversations = 0, pricedConversations = 0 }: SummedAmount) => partial || pricedConversations < conversations;

const gapNotes = (amount: SummedAmount): string[] => {
  const { runs, priced, conversations = 0 } = amount;
  return [...(priced < runs ? [`${priced} of ${runs} runs have an amount`] : []), ...(isPartial(amount) ? [conversations > 0 ? 'Some of the tokens have no price' : 'Some runs have tokens with no price'] : [])];
};

/** The amount of several runs together on one line, to the cent: "USD 4.85". */
export const amountWords = ({ totals }: Pick<TaskAmountTotal, 'totals'>) => totals.map((total) => moneyText(total, shortFigure)).join(', ');

/** The same with every digit the record holds. */
export const exactAmountWords = ({ totals }: Pick<TaskAmountTotal, 'totals'>) => totals.map((total) => moneyText(total, exactFigure)).join(', ');

/** How a chart writes values in one currency, to the cent: "USD 4.85". */
export const moneyFormat = (currency: string) => (value: number) => moneyText({ currency, low: value, high: value }, shortFigure);

const sumTitle = (amount: SummedAmount) => [sumSourceWords(amount) ?? '', ...gapNotes(amount)].filter(Boolean);

const leftOutWords = (amount: SummedAmount, hasCoverage: boolean): string[] => {
  const { runs, priced } = amount;
  const left = runs - priced;
  return [...(isPartial(amount) ? ['partial'] : []), ...(left > 0 ? [...(hasCoverage ? [`${priced} of ${runs} runs`] : []), `${left} not priced`] : [])];
};

/** The amount of several runs together, marked when any of them is an estimate, with how many of them are priced and how many are left out when not all are; `inline` flows as text, for a line cut where it does not fit, and `bare` leaves out what TaskAmountNote says elsewhere. */
export function TaskAmount({ amount, stacked = false, inline = false, bare = false }: { amount: SummedAmount; stacked?: boolean; inline?: boolean; bare?: boolean }) {
  return <AmountFigure totals={amount.totals} estimate={estimatesIn(amount) > 0} leftOut={bare ? [] : leftOutWords(amount, true)} stacked={stacked} inline={inline} title={sumTitle(amount)} />;
}

/** What an amount leaves out, on one short line for a table that has the count of runs in a column of its own: "partial, 16 not priced". Its hover text is the figure's. */
export function TaskAmountNote({ amount }: { amount: SummedAmount | null | undefined }) {
  const words = amount && amount.totals.length > 0 ? leftOutWords(amount, false) : [];
  if (!amount || words.length === 0) return null;
  return (
    <span data-amount-note title={amountTitle(amount.totals, sumTitle(amount))} className="whitespace-nowrap">
      <LeftOut stacked>{words.join(', ')}</LeftOut>
    </span>
  );
}

/** The same in a list's cell, or "not priced" when none of the runs is. */
export const TaskAmountOrNone = ({ amount, bare }: { amount: SummedAmount | null | undefined; bare?: boolean }) => (amount && amount.totals.length > 0 ? <TaskAmount amount={amount} stacked bare={bare} /> : NOT_PRICED);

const PANEL_GAP_PX = 4;
const PANEL_MARGIN_PX = 12;

/** Beside the button on the side of the window with more room, its right edge under the button's. */
function panelPlace(button: DOMRect): CSSProperties {
  const above = button.top;
  const below = window.innerHeight - button.bottom;
  const room = Math.max(above, below) - PANEL_GAP_PX - PANEL_MARGIN_PX;
  const side = below >= above ? { top: button.bottom + PANEL_GAP_PX } : { bottom: window.innerHeight - button.top + PANEL_GAP_PX };
  return { ...side, right: Math.max(PANEL_MARGIN_PX, window.innerWidth - button.right), maxHeight: room, maxWidth: `calc(100vw - ${2 * PANEL_MARGIN_PX}px)` };
}

/** A run's amount as a button that opens the prices behind it, outside the table's box, which would cut the panel off. */
function PricedAmount({ amount, cost }: { amount: ShownAmount; cost: unknown }) {
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = place !== null;
  useEffect(() => {
    if (!open) return;
    panel.current?.focus({ preventScroll: true });
    const close = () => setPlace(null);
    const closeOutside = (e: Event) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      e.preventDefault();
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('scroll', closeOutside, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('scroll', closeOutside, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        data-amount-open
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setPlace(open ? null : panelPlace(button.current!.getBoundingClientRect()))}
        className="tmb-soft-highlight cursor-pointer rounded-sm text-right [&_span]:underline [&_span]:decoration-dotted [&_span]:underline-offset-4 hover:[&_span]:no-underline focus-visible:[&_span]:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)"
      >
        {hasFigure(amount) ? <RunAmount amount={amount} stacked /> : NOT_PRICED}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            data-amount-panel
            aria-label="The prices behind this amount"
            tabIndex={-1}
            style={place}
            className="fixed z-50 overflow-auto rounded-card border border-(--tmb-line-strong) bg-(--tmb-popover) p-4 text-left text-sm text-fg shadow-(--shadow-floating-small) outline-none"
          >
            <AmountBreakdown amount={amount} cost={cost} />
          </div>,
          document.body,
        )}
    </>
  );
}

/** A run's amount, which opens the prices or the reasons behind it; "not priced" when nothing of it was. Keyed by the run, so an open panel never passes to another run's row. */
export const runAmountCell = (r: Row) => {
  const amount = amountOf(r);
  return isExplained(amount) ? <PricedAmount key={String(r['id'])} amount={amount} cost={r['cost']} /> : NOT_PRICED;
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

/** An Amount column, whose heading explains the sources, a row with no amount of tmb's own last in both directions. */
export const amountColumn = ({ title, ...more }: Pick<Column, 'cell'> & { title: string }): Column & Required<Pick<Column, 'compare'>> => ({
  key: 'amount',
  header: 'Amount',
  align: 'end',
  sortValue: (r) => (totalsIn(r).length > 0 ? true : null),
  compare: compareAmounts,
  emptyLast: true,
  title: `${title}. ${AMOUNT_SOURCES_HELP}`,
  ...more,
});

/** The count of a model's stored usage that each priced token kind reads. */
const COUNT_OF_KIND: Record<string, string> = { input: 'inputTokens', output: 'outputTokens', 'cache read': 'cacheReadTokens', 'cache write': 'cacheWriteTokens' };
const TOKENS_PER_PRICE = 1_000_000;
/** The most a sum of the kinds may differ from the stored total by rounding alone. */
const ROUNDING = 1e-6;

type KindAmount = { prices: ShownAmount['prices']; total: AmountTotal };

/** The price rows of each model's token kinds, together, with what the kind's tokens cost at them. */
function kindAmounts({ prices }: ShownAmount, cost: unknown): KindAmount[] {
  const usage = Array.isArray(cost) ? (cost as Row[]) : [];
  const kinds = new Map<string, ShownAmount['prices']>();
  for (const price of prices) {
    const key = JSON.stringify([price.model, price.kind, price.currency]);
    kinds.set(key, [...(kinds.get(key) ?? []), price]);
  }
  return [...kinds.values()].map((rows) => {
    const { model, kind, currency } = rows[0]!;
    const tokens = usage.filter((used) => used['model'] === model).reduce((sum, used) => sum + Number(used[COUNT_OF_KIND[kind] ?? ''] ?? 0), 0);
    const at = (price: number) => (tokens * price) / TOKENS_PER_PRICE;
    const each = rows.map(({ amount }) => amount);
    return { prices: rows, total: { currency, low: at(Math.min(...each)), high: at(Math.max(...each)) } };
  });
}

/** Whether the kinds add up to the stored total. They do not when a day has no price or a price changed between days, as the page holds no tokens per price. */
const addsUp = ({ totals }: ShownAmount, kinds: KindAmount[]) =>
  totals.every(({ currency, low, high }) => {
    const same = kinds.filter(({ total }) => total.currency === currency);
    const off = (end: 'low' | 'high', whole: number) => Math.abs(same.reduce((sum, { total }) => sum + total[end], 0) - whole);
    return off('low', low) < ROUNDING && off('high', high) < ROUNDING;
  });

/** Where a run's amount comes from, the amount, the vendor's own figure beside it, the prices behind it with what each token kind comes to, and each gap's reason. */
export function AmountBreakdown({ amount, cost }: { amount: ShownAmount; cost: unknown }) {
  const { totals, prices, gaps, vendorReported } = amount;
  const source = runSourceWords(amount);
  const kinds = kindAmounts(amount, cost);
  const split = addsUp(amount, kinds);
  return (
    <div data-amount-breakdown className="space-y-1.5">
      {source === null ? null : <p data-amount-source>{source}</p>}
      {hasFigure(amount) ? <RunAmount amount={amount} /> : NOT_PRICED}
      {totals.length > 0 && vendorReported !== null ? <p data-vendor-reported title={moneyText(vendorTotal(vendorReported), exactFigure)}>The vendor reported {moneyText(vendorTotal(vendorReported), shortFigure)} for this run.</p> : null}
      {prices.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="tabular-nums">
            <thead>
              <tr className="text-left text-fg-muted">
                <th scope="col" className="pr-4 font-normal">Model</th>
                <th scope="col" className="pr-4 font-normal">Token kind</th>
                {split ? <th scope="col" className="pr-4 text-right font-normal">Amount</th> : null}
                <th scope="col" className="pr-4 text-right font-normal">Price per million tokens</th>
                <th scope="col" className="font-normal">Valid from</th>
              </tr>
            </thead>
            <tbody>
              {kinds.flatMap(({ prices: rows, total }, k) => rows.map(({ model, kind, conditions, amount: price, currency, validFrom }, i) => (
                <tr key={`${k}:${i}`} data-price className="align-top">
                  <td className="pr-4">{model}</td>
                  <td className="pr-4">{conditions ? `${kind}, ${conditions}` : kind}</td>
                  {split && i === 0 ? <td rowSpan={rows.length} title={moneyText(total, exactFigure)} className={`pr-4 text-right whitespace-nowrap ${MONEY}`}>{moneyText(total, shortFigure)}</td> : null}
                  <td className={`pr-4 text-right ${MONEY}`}>{moneyText({ currency, low: price, high: price }, exactFigure)}</td>
                  <td className="whitespace-nowrap">{validFrom}</td>
                </tr>
              )))}
            </tbody>
          </table>
          {split ? null : <p className="pt-1.5 text-fg-muted">The amount of each token kind is not known: this page does not hold which tokens each price applied to.</p>}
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
