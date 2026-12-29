// The line under a list's head that says for how many rows the changes worked, and names each it failed for with the reason.
import { XIcon } from '@primer/octicons-react';
import type { AnyChange, BatchResult, Row } from '../../api/index.ts';
import { HoverHighlight } from '../../ui/index.ts';
import { ENTITY_LINK } from '../columns.tsx';
import { FOCUS_RING } from '../DataTable.tsx';
import { resultWords, sentence } from './batchWords.ts';
import type { RowParts } from './ListRows.tsx';
import { rowId } from './selection.ts';

interface BatchReportProps {
  result: BatchResult<AnyChange> | null;
  /** What the list calls one row, such as "issue". */
  noun: string;
  rowOf: (row: Row) => Pick<RowParts, 'name' | 'href'>;
  onDismiss: () => void;
}

function RowName({ name, href }: Pick<RowParts, 'name' | 'href'>) {
  if (href === undefined) return <span className="font-semibold text-fg">{name}</span>;
  return (
    <a href={href} className={`${ENTITY_LINK} font-semibold text-fg`}>
      {name}
    </a>
  );
}

export function BatchReport({ result, noun, rowOf, onDismiss }: BatchReportProps) {
  return (
    <div role="status" data-batch-report="">
      {result && (
        <div className="flex items-start gap-2 border-b border-(--tmb-line) px-3 py-2 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            <p>{resultWords(result, noun).join(', ')}</p>
            {result.failed.length > 0 && (
              <ul className="max-h-48 space-y-1 overflow-y-auto text-xs wrap-anywhere text-fg-muted">
                {result.failed.map(({ row, reasons }) => (
                  <li key={rowId(row)} data-batch-failure="">
                    <RowName {...rowOf(row)} />: {reasons.map(sentence).join(' ')}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" data-hover-highlight-host="" aria-label="Dismiss" title="Dismiss" className={`inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-chip text-fg-muted hover:text-fg ${FOCUS_RING}`} onClick={onDismiss}>
            <XIcon size={14} aria-hidden="true" />
            <HoverHighlight />
          </button>
        </div>
      )}
    </div>
  );
}
