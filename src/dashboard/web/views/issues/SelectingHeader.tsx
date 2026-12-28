// Selecting on the Issues list's head: the one checkbox that turns it on, and what stands in place of the filters while it is.
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect } from 'react';
import type { BatchChange, Row } from '../../api/index.ts';
import type { HeaderSelecting, PinnedRows } from '../../shared/index.ts';
import { batchButtons } from './batchButtons.tsx';
import { SelectBox } from './SelectBox.tsx';
import { type Changing, heldBy } from './selection.ts';

const idOf = (issue: Row) => String(issue['id']);

/** What takes Escape before the selection does: an open menu or dialog, and the search, which it closes. */
const TAKES_ESCAPE = '[role="menu"]:not([hidden]), [role="dialog"]:not([hidden], [inert])';

const focusBox = (box: RefObject<HTMLElement | null>) => box.current?.querySelector('input')?.focus();

/** Whether rows are being selected. Rows that no longer show leave the selection, and Escape ends it. */
export function useSelecting(changing: Changing | undefined, showing: readonly Row[], box: RefObject<HTMLElement | null>): boolean {
  const isOn = changing?.selection.isOn ?? false;
  const ids = showing.map(idOf);
  useLayoutEffect(() => {
    if (changing && isOn) changing.selection.keepShown(ids);
  }, [isOn, ids.join()]);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || changing?.batch.progress !== null) return;
    if (document.querySelector(TAKES_ESCAPE) !== null || (e.target as Element).closest?.('[role="search"]')) return;
    changing.selection.leave();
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

export function SelectIssues({ selection, batch, showing, box }: Changing & { showing: readonly Row[]; box: RefObject<HTMLDivElement | null> }) {
  const held = selection.isOn ? heldBy(showing, (issue) => selection.ids.has(idOf(issue))) : 'none';
  const press = () => {
    if (!selection.isOn) selection.start();
    else selection.set(held === 'all' ? [] : showing.map(idOf));
  };
  return (
    <div ref={box} data-tour="select-issues" className="flex h-(--tmb-bar-control) items-center pr-1.5 in-data-[list-header=compact]:pl-1">
      <SelectBox name={selection.isOn ? 'Select all issues shown' : 'Select issues'} held={held} disabled={batch.progress !== null} onPress={press} />
    </div>
  );
}

interface SelectingHeaderProps extends Changing {
  showing: readonly Row[];
  pins: PinnedRows | undefined;
  /** The words that say how many are selected: they take the focus as a change starts, since its button is then disabled. */
  words: RefObject<HTMLSpanElement | null>;
  box: RefObject<HTMLElement | null>;
}

export function selectingHeader({ selection, batch, showing, pins, words, box }: SelectingHeaderProps): HeaderSelecting {
  const { progress } = batch;
  const issues = showing.filter((issue) => selection.ids.has(idOf(issue)));
  const pinned = new Set(pins?.rows.map(idOf));
  const isPinned = (issue: Row) => pinned.has(idOf(issue));
  const apply = async (change: BatchChange) => {
    words.current?.focus();
    const { failed } = await batch.apply(issues, change, isPinned);
    selection.set(failed.map(({ issue }) => idOf(issue)));
  };
  return {
    words: (
      <span ref={words} tabIndex={-1} aria-live="polite" data-selected-count="" className="px-1 text-[0.8125rem] whitespace-nowrap text-fg-muted tabular-nums outline-none">
        {progress === null || progress.total === 0 ? `${issues.length} selected` : `Changing ${progress.at} of ${progress.total}`}
      </span>
    ),
    buttons: batchButtons({ issues, isPinned, isBusy: progress !== null, apply: (change) => void apply(change) }),
    cancel: (
      <button
        type="button"
        disabled={progress !== null}
        className="flex h-(--tmb-bar-control) cursor-pointer items-center rounded-chip px-2 text-[0.8125rem] text-fg-muted hover:bg-(--control-transparent-bgColor-hover) hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => {
          selection.leave();
          focusBox(box);
        }}
      >
        Cancel
      </button>
    ),
  };
}
