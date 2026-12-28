// The line under the Issues list's head that says for how many issues the changes worked, and names each it failed for with the reason.
import { XIcon } from '@primer/octicons-react';
import type { BatchResult } from '../../api/index.ts';
import { ENTITY_LINK, FOCUS_RING, hrefFor } from '../../shared/index.ts';
import { resultWords } from './batchWords.ts';
import { sentence } from './refusedWords.ts';

export function BatchReport({ result, onDismiss }: { result: BatchResult | null; onDismiss: () => void }) {
  return (
    <div role="status" data-batch-report="">
      {result && (
        <div className="flex items-start gap-2 border-b border-(--tmb-line) px-3 py-2 text-sm">
          <div className="min-w-0 flex-1 space-y-1">
            <p>{resultWords(result).join(', ')}</p>
            {result.failed.length > 0 && (
              <ul className="max-h-48 space-y-1 overflow-y-auto text-xs wrap-anywhere text-fg-muted">
                {result.failed.map(({ issue, reasons }) => (
                  <li key={String(issue['id'])} data-batch-failure="">
                    <a href={hrefFor('issue', issue['id'])} className={`${ENTITY_LINK} font-semibold text-fg`}>
                      {String(issue['title'] || issue['id'])}
                    </a>
                    : {reasons.map(sentence).join(' ')}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" aria-label="Dismiss" title="Dismiss" className={`inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-chip text-fg-muted hover:text-fg ${FOCUS_RING}`} onClick={onDismiss}>
            <XIcon size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
