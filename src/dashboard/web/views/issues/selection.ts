// Which rows of the Issues list are selected. It lives in the page's memory only, not in the address.
import { useState } from 'react';
import type { IssueBatch, Row } from '../../api/index.ts';
import type { ChangeHeld } from '../../shared/index.ts';
import type { Collected } from './collected.ts';

export interface Selected {
  ids: ReadonlySet<string>;
  /** The row pressed last, from which a range is selected. */
  last: string | null;
}

export const NONE_SELECTED: Selected = { ids: new Set(), last: null };

/** A press on row `id`: it turns the row's mark over, or, for a range, selects every row of `shown`, the ids in the order shown, from the last one pressed to it. */
export function pressed({ ids, last }: Selected, id: string, { isRange, shown }: { isRange: boolean; shown: readonly string[] }): Selected {
  const [from, to] = [last === null ? -1 : shown.indexOf(last), shown.indexOf(id)];
  if (isRange && from !== -1 && to !== -1) return { ids: new Set([...ids, ...shown.slice(Math.min(from, to), Math.max(from, to) + 1)]), last: id };
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return { ids: next, last: id };
}

/** The selection without the rows that no longer show; the same one when all do. */
export function onlyShown(selected: Selected, shown: readonly string[]): Selected {
  const still = shown.filter((id) => selected.ids.has(id));
  if (still.length === selected.ids.size) return selected;
  return { ids: new Set(still), last: selected.last !== null && shown.includes(selected.last) ? selected.last : null };
}

/** How many of `rows` something is true of, in words. */
export function heldBy(rows: readonly Row[], holds: (row: Row) => boolean): ChangeHeld {
  const count = rows.filter(holds).length;
  return count === 0 ? 'none' : count === rows.length ? 'all' : 'some';
}

export interface Selection extends Selected {
  isOn: boolean;
  start: () => void;
  leave: () => void;
  press: (id: string, press: { isRange: boolean; shown: readonly string[] }) => void;
  /** Selects these rows and no others. */
  set: (ids: Iterable<string>) => void;
  /** Drops the rows that no longer show. */
  keepShown: (shown: readonly string[]) => void;
}

/** What lets several issues of the list be changed at once. */
export interface Changing {
  selection: Selection;
  collected: Collected;
  batch: IssueBatch;
}

/** Ends selecting and drops every change not saved. */
export function leaveSelecting({ selection, collected }: Changing): void {
  collected.keep([]);
  selection.leave();
}

export function useSelection(): Selection {
  const [isOn, setOn] = useState(false);
  const [selected, setSelected] = useState(NONE_SELECTED);
  const turn = (on: boolean) => () => {
    setOn(on);
    setSelected(NONE_SELECTED);
  };
  return {
    ...selected,
    isOn,
    start: turn(true),
    leave: turn(false),
    press: (id, press) => setSelected((now) => pressed(now, id, press)),
    set: (ids) => setSelected({ ids: new Set(ids), last: null }),
    keepShown: (shown) => setSelected((now) => onlyShown(now, shown)),
  };
}
