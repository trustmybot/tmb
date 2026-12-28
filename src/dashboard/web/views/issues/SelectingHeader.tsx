// Selecting on the Issues list's head: the one checkbox that turns it on, the buttons that save and drop the changes chosen, and what stands in place of the filters.
import { CheckIcon, XIcon } from '@primer/octicons-react';
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { BatchChange, Row } from '../../api/index.ts';
import type { HeaderSelecting, PinnedRows } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { batchButtons } from './batchButtons.tsx';
import { applyName } from './batchWords.ts';
import { pinnedAfter, withChanges } from './collected.ts';
import { SelectBox } from './SelectBox.tsx';
import { type Changing, heldBy, leaveSelecting } from './selection.ts';

const idOf = (issue: Row) => String(issue['id']);

/** What takes Escape before the selection does: an open menu or dialog, and the search, which it closes. */
const TAKES_ESCAPE = '[role="menu"]:not([hidden]), [role="dialog"]:not([hidden], [inert])';

const focusBox = (box: RefObject<HTMLElement | null>) => box.current?.querySelector('input')?.focus();

const ACTION = 'h-(--tmb-bar-control) min-w-(--tmb-bar-control) aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:active:translate-y-0';

/** Whether rows are being selected. Rows that no longer show leave the selection, and Escape ends it with its changes. */
export function useSelecting(changing: Changing | undefined, showing: readonly Row[], box: RefObject<HTMLElement | null>): boolean {
  const isOn = changing?.selection.isOn ?? false;
  const ids = showing.map(idOf);
  useLayoutEffect(() => {
    if (changing && isOn) changing.selection.keepShown(ids);
  }, [isOn, ids.join()]);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || changing?.batch.progress !== null) return;
    if (document.querySelector(TAKES_ESCAPE) !== null || (e.target as Element).closest?.('[role="search"]')) return;
    leaveSelecting(changing);
    focusBox(box);
  });
  useEffect(() => {
    if (!isOn) return;
    // Before the page's own handlers, so that a menu this Escape closes still counts as open.
    const keyed = (e: KeyboardEvent) => onKey(e);
    document.addEventListener('keydown', keyed, true);
    return () => document.removeEventListener('keydown', keyed, true);
  }, [isOn]);
  return isOn;
}

export function SelectIssues({ showing, box, ...changing }: Changing & { showing: readonly Row[]; box: RefObject<HTMLDivElement | null> }) {
  const { selection, collected, batch } = changing;
  const { isOn } = selection;
  const isBusy = batch.progress !== null;
  const held = isOn ? heldBy(showing, (issue) => selection.ids.has(idOf(issue))) : 'none';
  const wasOn = useRef(isOn);
  useLayoutEffect(() => {
    // The button pressed is gone with the mode, and the focus with it.
    if (wasOn.current && !isOn && (document.activeElement ?? document.body) === document.body) focusBox(box);
    wasOn.current = isOn;
  }, [isOn, box]);
  const press = () => {
    if (!isOn) selection.start();
    else selection.set(held === 'all' ? [] : showing.map(idOf));
  };
  const count = collected.changes.size;
  const cannotApply = isBusy || count === 0;
  const apply = async () => {
    const { failed } = await batch.apply([...collected.changes.values()]);
    if (failed.length === 0) return leaveSelecting(changing);
    collected.keep(failed);
    selection.set(failed.map(({ issue }) => idOf(issue)));
  };
  return (
    <div className="flex items-center gap-1.5 in-data-[list-header=compact]:gap-1">
      <div ref={box} data-tour="select-issues" className="flex h-(--tmb-bar-control) items-center pr-1.5 in-data-[list-header=compact]:pl-1">
        <SelectBox name={isOn ? 'Select all issues shown' : 'Select issues'} held={held} disabled={isBusy} onPress={press} />
      </div>
      {isOn && (
        <>
          <Button size="small" variant="primary" leadingVisual={CheckIcon} className={`${ACTION} tabular-nums`} aria-label={applyName(count)} title={applyName(count)} aria-disabled={cannotApply || undefined} onClick={() => !cannotApply && void apply()}>
            <span className="min-w-[1ch]">{count > 0 && count}</span>
          </Button>
          <Button size="small" leadingVisual={XIcon} className={ACTION} aria-label="Cancel" title="Cancel" disabled={isBusy} onClick={() => leaveSelecting(changing)} />
        </>
      )}
    </div>
  );
}

interface SelectingHeaderProps extends Changing {
  showing: readonly Row[];
  pins: PinnedRows | undefined;
  /** The words that say how many are selected: they take the focus from a pin button, which its own press disables. */
  words: RefObject<HTMLSpanElement | null>;
}

export function selectingHeader({ selection, collected, batch, showing, pins, words }: SelectingHeaderProps): HeaderSelecting {
  const { progress } = batch;
  const saved = showing.filter((issue) => selection.ids.has(idOf(issue)));
  const changesOf = (issue: Row) => collected.changes.get(idOf(issue));
  const pinned = new Set(pins?.rows.map(idOf));
  const isPinned = (issue: Row) => pinned.has(idOf(issue));
  const choose = (change: BatchChange) => {
    if (change.kind === 'pin') words.current?.focus();
    collected.choose(saved, change, isPinned);
  };
  return {
    words: (
      <span ref={words} tabIndex={-1} aria-live="polite" data-selected-count="" className="px-1 text-[0.8125rem] whitespace-nowrap text-fg-muted tabular-nums outline-none">
        {progress === null ? `${saved.length} selected` : `Changing ${progress.at} of ${progress.total}`}
      </span>
    ),
    buttons: batchButtons({
      issues: saved.map((issue) => withChanges(issue, changesOf(issue))),
      saved,
      isPinned: (issue) => pinnedAfter(isPinned(issue), changesOf(issue)),
      isBusy: progress !== null,
      choose,
    }),
  };
}
