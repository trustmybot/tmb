// Where the rows of the Issues list stand while changes wait to be saved: a read in the background moves none of them.
import { useRef } from 'react';
import type { Row } from '../../api/index.ts';

/** The rows above the list and those in it, each in the order shown. */
export interface Places {
  pinned: readonly Row[];
  listed: readonly Row[];
}

interface PlacedIds {
  pinned: readonly string[];
  listed: readonly string[];
}

const idsOf = (rows: readonly Row[]) => rows.map((row) => String(row['id']));

/** `now` with the rows shown before where they stood, also those that would no longer show, and any new row after them. `every` holds each row of the record. */
export function inPlaces(before: PlacedIds, now: Places, every: readonly Row[]): Places {
  const rows = new Map([...every, ...now.pinned].map((row) => [String(row['id']), row]));
  const known = new Set([...before.pinned, ...before.listed]);
  const placed = (ids: readonly string[]) => ids.map((id) => rows.get(id)).filter((row) => row !== undefined);
  return { pinned: placed(before.pinned), listed: [...placed(before.listed), ...[...now.pinned, ...now.listed].filter((row) => !known.has(String(row['id'])))] };
}

/** The rows' places, held while `isHeld` as they were last shown in the same `view`: the same search, filters and sort. */
export function useKeptPlaces(now: Places, every: readonly Row[], view: string, isHeld: boolean): Places {
  const last = useRef<(PlacedIds & { view: string }) | null>(null);
  const places = isHeld && last.current?.view === view ? inPlaces(last.current, now, every) : now;
  last.current = { view, pinned: idsOf(places.pinned), listed: idsOf(places.listed) };
  return places;
}
