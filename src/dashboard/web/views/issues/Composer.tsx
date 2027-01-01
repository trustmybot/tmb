import { useState } from 'react';
import { IssueClosedIcon, IssueReopenedIcon } from '@primer/octicons-react';
import { type PendingChange, type Row, useIssueWrite } from '../../api/index.ts';
import { Markdown, Button, HoverHighlight } from '../../ui/index.ts';
import { FIELD, useUnsavedWork } from '../../shared/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { KeptEdit } from './WaitingChanges.tsx';
import { WriteError } from './WriteError.tsx';

type Tab = 'write' | 'preview';
type Kind = 'note' | 'decision';

const KIND_LABEL = 'Record as';
const KINDS: readonly { value: Kind; label: string }[] = [
  { value: 'note', label: 'Note' },
  { value: 'decision', label: 'Decision' },
];

function ComposerTab({ tab, current, onSelect }: { tab: Tab; current: Tab; onSelect: (tab: Tab) => void }) {
  const selected = tab === current;
  return (
    <button
      type="button"
      role="tab"
      data-hover-highlight-row=""
      aria-selected={selected}
      onClick={() => onSelect(tab)}
      className={`rounded-inner border px-3 py-1 text-sm focus-visible:outline-(length:--focus-outline-width) focus-visible:outline-(--focus-outline-color) ${
        selected ? 'tmb-selected font-semibold text-fg' : 'border-transparent text-fg-muted hover:text-fg'
      }`}
    >
      {tab === 'write' ? 'Write' : 'Preview'}
    </button>
  );
}

interface ComposerProps {
  id: string;
  open: boolean;
  /** The issue as the page shows it. */
  issue: Row;
  /** The close or reopen GitHub has not taken yet. */
  kept?: PendingChange;
  /** Told of a close or a reopen that was refused. */
  onRefused?: (error: Error) => void;
}

export function Composer({ id, open, issue, kept, onRefused }: ComposerProps) {
  const [text, setText] = useState('');
  const [tab, setTab] = useState<Tab>('write');
  const [kind, setKind] = useState<Kind>('note');
  // The preview draws no text field.
  useUnsavedWork(text.trim() !== '');
  const comment = useIssueWrite(id, 'comment');
  const close = useIssueWrite(id, 'close', onRefused);
  const reopen = useIssueWrite(id, 'reopen', onRefused);
  return (
    <form
      className="tmb-card overflow-hidden sm:ml-14"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) comment.mutate({ change: { body: text, kind } }, { onSuccess: () => (setText(''), setTab('write'), setKind('note')) });
      }}
    >
      <div role="tablist" data-hover-highlight-host="rows" aria-label="Comment" className="flex gap-1 border-b border-(--tmb-line) p-2">
        <ComposerTab tab="write" current={tab} onSelect={setTab} />
        <ComposerTab tab="preview" current={tab} onSelect={setTab} />
        <HoverHighlight />
      </div>
      <div className="space-y-2 p-2">
        {tab === 'write' ? (
          <textarea
            aria-label="Comment body"
            className={`${FIELD} min-h-24 resize-y py-2`}
            placeholder="Add a note or a decision of your own; the planner reads it on its next look at this issue"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        ) : (
          <div className="min-h-24 border-b border-(--tmb-line) px-2 py-2">
            {text.trim() ? <Markdown>{text}</Markdown> : <p className="text-sm text-fg-muted">Nothing to preview</p>}
          </div>
        )}
        <WriteError error={comment.error} />
        <WriteError error={close.error} />
        <WriteError error={reopen.error} />
        {kept && <KeptEdit change={kept} />}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div data-tour="record-as" className="mr-auto flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-fg-muted">
            <span aria-hidden="true" className="whitespace-nowrap">{KIND_LABEL}</span>
            <SegmentedControl label={KIND_LABEL} segments={KINDS} value={kind} onChange={setKind} />
          </div>
          {open && (
            <Button
              leadingVisual={IssueClosedIcon}
              data-close-issue=""
              disabled={close.isPending}
              onClick={() => {
                if (window.confirm(`Close issue ${id}?`)) close.mutate({ over: issue, change: {} });
              }}
            >
              Close Issue
            </Button>
          )}
          {!open && (
            <Button leadingVisual={IssueReopenedIcon} disabled={reopen.isPending} onClick={() => reopen.mutate({ over: issue, change: {} })}>
              Reopen Issue
            </Button>
          )}
          <Button type="submit" variant="primary" disabled={comment.isPending || !text.trim()}>{kind === 'decision' ? 'Record Decision' : 'Add Note'}</Button>
        </div>
      </div>
    </form>
  );
}
