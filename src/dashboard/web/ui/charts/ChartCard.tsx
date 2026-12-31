// The skin's glass card around one chart: title, a one-line subtitle, the chart or its rows as a
// table, a legend, an optional note, a button that shows the card over the whole page, and a menu to view
// the rows as a table or download them as CSV.
import { DownloadIcon, GraphIcon, KebabHorizontalIcon, ScreenFullIcon, ScreenNormalIcon, TableIcon } from '@primer/octicons-react';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Box, BoxHeader } from '../Box.tsx';
import { buttonClass } from '../Button.tsx';
import { HoverHighlight } from '../HoverHighlight.tsx';
import { useModalFocus } from '../modalFocus.ts';
import { MoreCues, useOverflow } from '../MoreCue.tsx';
import { type ChartLink, type ChartTable, csvFileName, downloadCsv, linkWords } from './csv.ts';
import { ARIA_SORT, SortIcon } from '../SortIcon.tsx';
import { usePopoverPlace } from '../usePopoverPlace.ts';
import { type ColumnSort, figureColumns, nextSort, sortedPlaces } from './tableSort.ts';
import { ColourMark, Legend, type LegendEntry } from './parts.tsx';
import { SpareHeightProvider, useMeasuredSpareHeight } from './spareHeight.ts';

const HEADING_BUTTON =
  'group flex w-full cursor-pointer items-center gap-1 px-2 py-1.5 text-left font-semibold hover:text-fg focus-visible:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';

export type ChartView = 'chart' | 'table';

function CardMenu({ title, view, onToggle, onDownload }: { title: string; view: ChartView; onToggle: () => void; onDownload: () => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  usePopoverPlace(open, trigger, () => menu.current);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    // Captured, so that the card in full screen finds this Escape handled.
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const choose = (action: () => void) => () => {
    setOpen(false);
    // The row pressed is hidden now, which would drop the focus.
    trigger.current?.focus();
    action();
  };
  return (
    <div ref={root} className="relative">
      <button ref={trigger} type="button" data-hover-highlight-host="" className={buttonClass('invisible', 'small')} aria-label={`${title} options`} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <KebabHorizontalIcon size={16} aria-hidden="true" />
        <HoverHighlight />
      </button>
      <div ref={menu} id={id} role="menu" data-hover-highlight-host="rows" aria-label={`${title} options`} hidden={!open} className="tmb-menu tmb-popover right-0 z-20 w-48 rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) shadow-(--tmb-shadow)">
        <button type="button" role="menuitem" data-hover-highlight-row="" data-action="toggle-view" className="tmb-menu-row cursor-pointer" onClick={choose(onToggle)}>
          {view === 'table' ? <GraphIcon size={16} aria-hidden="true" /> : <TableIcon size={16} aria-hidden="true" />}
          {view === 'table' ? 'View as chart' : 'View as table'}
        </button>
        <button type="button" role="menuitem" data-hover-highlight-row="" data-action="download-csv" className="tmb-menu-row cursor-pointer" onClick={choose(onDownload)}>
          <DownloadIcon size={16} aria-hidden="true" />
          Download CSV
        </button>
        {open && <HoverHighlight />}
      </div>
    </div>
  );
}

const RowLink = ({ words, link }: { words: string; link: ChartLink }) => (
  <a href={link.href} aria-label={linkWords(words, link)} className="tmb-link">
    {words}
  </a>
);

/** A chart's rows as a table that sorts by the heading pressed, up, then down, then back to the chart's own order. */
export function ChartTableView({ caption, table, captionRef }: { caption: string; table: ChartTable; captionRef?: Ref<HTMLTableCaptionElement> }) {
  const scroller = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(scroller);
  const [sort, setSort] = useState<ColumnSort | null>(null);
  const isFigure = figureColumns(table);
  return (
    <div className="relative">
      <div ref={scroller} data-hover-highlight-host="rows" className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <caption ref={captionRef} tabIndex={-1} className="pb-2 text-left text-xs text-fg-muted focus-visible:outline-2 focus-visible:outline-(--tmb-teal)">
            {caption}
          </caption>
          <thead>
            <tr className="border-b border-(--tmb-line-strong) text-left text-fg-muted">
              {table.columns.map((c, i) => {
                const direction = sort?.column === c && sort.direction;
                const sortIcon = <SortIcon dir={direction} />;
                return (
                  <th key={c} scope="col" aria-sort={direction ? ARIA_SORT[direction] : 'none'} className="p-0 font-semibold">
                    <button type="button" data-sort-target="" data-hover-highlight-row="" onClick={() => setSort(nextSort(sort, c))} className={`${HEADING_BUTTON}${isFigure[i] ? ' justify-end' : ''}${direction ? ' text-fg' : ''}`}>
                      {isFigure[i] && sortIcon}
                      <span className="flex items-baseline">
                        {table.columnColours?.[i] && <ColourMark colour={table.columnColours[i]} />}
                        {c}
                      </span>
                      {!isFigure[i] && sortIcon}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sortedPlaces(table, sort).map((place) => (
              <tr key={place} className="border-b border-(--tmb-line) last:border-b-0">
                {table.rows[place]!.map((cell, j) => (
                  <td key={j} className={`whitespace-nowrap px-2 py-1.5 text-fg${isFigure[j] ? ' text-right' : ''}`}>
                    {j === 0 && table.rowLinks?.[place] ? <RowLink words={String(cell)} link={table.rowLinks[place]} /> : String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <HoverHighlight />
      </div>
      <MoreCues overflow={overflow} />
    </div>
  );
}

export interface ChartCardProps {
  title: string;
  subtitle: string;
  /** The rows the chart draws, for the table view and the CSV; null while there is no chart, when `children` say why. */
  table: ChartTable | null;
  /** Why there is no chart, such as "loading". */
  state?: string;
  legend?: readonly LegendEntry[];
  /** What picks what the card draws, above the chart and its table alike. */
  controls?: ReactNode;
  /** One line under the chart, such as how many rows were not measured. */
  note?: ReactNode;
  /** What stands under the chart and its table alike, such as the rows listed apart from both. */
  footer?: ReactNode;
  initialView?: ChartView;
  children: ReactNode;
}

function FullScreenButton({ ref, isFull, describedBy, onClick }: { ref: Ref<HTMLButtonElement>; isFull: boolean; describedBy: string; onClick: () => void }) {
  const Icon = isFull ? ScreenNormalIcon : ScreenFullIcon;
  const name = isFull ? 'Exit full screen' : 'Full screen';
  return (
    <button ref={ref} type="button" data-action="full-screen" data-hover-highlight-host="" className={buttonClass('invisible', 'small')} aria-label={name} title={name} aria-describedby={describedBy} onClick={onClick}>
      <Icon size={16} aria-hidden="true" />
      <HoverHighlight />
    </button>
  );
}

/**
 * In full screen the card itself, not a copy, lies over the page as a modal dialog, so all it holds keeps its state;
 * a stand-in of its height keeps its place in the page.
 */
export function ChartCard({ title, subtitle, table, state, legend = [], controls, note, footer, initialView = 'chart', children }: ChartCardProps) {
  const [view, setView] = useState<ChartView>(initialView);
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const isFull = heldHeight !== null;
  const titleId = useId();
  const card = useRef<HTMLDivElement>(null);
  const fullScreenButton = useRef<HTMLButtonElement>(null);
  const captionRef = useRef<HTMLTableCaptionElement>(null);
  const chosen = useRef(false);
  const spare = useMeasuredSpareHeight(card, isFull);
  const leave = () => setHeldHeight(null);
  useModalFocus(card, { active: isFull, onClose: leave, firstFocus: () => fullScreenButton.current, returnFocus: () => fullScreenButton.current });
  useEffect(() => {
    if (view === 'table' && chosen.current) captionRef.current?.focus();
  }, [view]);
  const toggle = () => {
    chosen.current = true;
    setView(view === 'table' ? 'chart' : 'table');
  };
  const dialog = isFull ? ({ role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 } as const) : {};
  return (
    <>
      <Box data-chart-card="" data-card-state={state} {...dialog} ref={card} hoverHighlight={false} className={`min-w-0${isFull ? ' tmb-chart-full' : ''}`}>
        <BoxHeader className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 id={titleId} className="text-sm font-semibold text-fg">{title}</h3>
            <p className="truncate text-xs text-fg-muted">{subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center">
            {(table || isFull) && <FullScreenButton ref={fullScreenButton} isFull={isFull} describedBy={titleId} onClick={() => (isFull ? leave() : setHeldHeight(card.current!.offsetHeight))} />}
            {table && <CardMenu title={title} view={view} onToggle={toggle} onDownload={() => downloadCsv(table, csvFileName(title))} />}
          </div>
        </BoxHeader>
        <div className="space-y-3 px-4 py-3">
          {controls}
          <SpareHeightProvider value={spare}>{table && view === 'table' ? <ChartTableView caption={`${title}: ${subtitle}`} table={table} captionRef={captionRef} /> : children}</SpareHeightProvider>
          <Legend entries={legend} />
          {footer}
          {note && <p className="text-xs text-fg-muted">{note}</p>}
        </div>
      </Box>
      {isFull && <div aria-hidden="true" data-chart-card-place="" style={{ height: heldHeight }} />}
    </>
  );
}
