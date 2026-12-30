// What is inside an area, in columns from left to right: the first holds the area's smaller areas and the
// concepts in none of them, and each box open in it has a column of its own to its right.
import type { AreaResult, ConceptKind, ConceptResult } from '../../api/index.ts';
import { rankByTopic } from '../../../../topic-search.ts';
import type { OpenBox } from './address.ts';

/** One box of a column. `text` is what a filter searches beside its name, the words a concept is also asked as included, and is not drawn. `files` are those it has code in, as places in the `files` of the area whose column it is in. */
export type InsideBox = { name: string; text: string; files: number[] } & ({ kind: 'area'; concepts: number } | { kind: 'concept'; concept: ConceptKind });

/** What the read of an open box answered so far: an area's or a concept's, as the box is one. */
export type InsideRead = { data: AreaResult | ConceptResult | undefined; error: Error | null };

/** A column: what `open` opens, the last of it this column's own box, none for the area shown. */
export type InsideColumn = { open: OpenBox[]; name: string; title: string } & (
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'gone' }
  | { state: 'area'; data: AreaResult; boxes: InsideBox[]; openKey: string | null }
  | { state: 'concept'; data: ConceptResult }
);
export type AreaColumn = Extract<InsideColumn, { state: 'area' }>;

export const boxKey = ({ kind, name }: OpenBox) => `${kind}:${name}`;

/** The deepest folder that holds all of `paths`; '' for the top one. */
export function commonFolder(paths: readonly string[]): string {
  const [first = [], ...rest] = paths.map((path) => path.split('/').slice(0, -1));
  const end = first.findIndex((part, i) => rest.some((other) => other[i] !== part));
  return first.slice(0, end === -1 ? first.length : end).join('/');
}

/** The kinds in the order a column groups its concepts by. */
const KINDS: readonly ConceptKind[] = ['flow', 'rule'];

/** An area's smaller areas, then the concepts in none of them, flows before rules, each by name. */
function boxesOf({ files, areas, concepts }: AreaResult): InsideBox[] {
  const placed = concepts.map((concept) => ({ ...concept, areas: new Set(concept.files.flatMap((file) => files[file]!.areas)) }));
  const smaller = [...areas]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, purpose }): InsideBox => ({ kind: 'area', name, text: purpose, files: files.flatMap((file, place) => (file.areas.includes(name) ? [place] : [])), concepts: placed.filter((concept) => concept.areas.has(name)).length }));
  const own = placed
    .filter((concept) => concept.areas.size === 0)
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.name.localeCompare(b.name))
    .map(({ name, kind, body, files: held }): InsideBox => ({ kind: 'concept', name, text: body, files: held, concept: kind }));
  return [...smaller, ...own];
}

const titleOf = (name: string, kind: ConceptKind | null) => (kind === null ? `Inside ${name}` : `${kind === 'flow' ? 'Steps' : 'Places'} of ${name}`);

/** The columns of an area with the boxes `open` in it, each with its read of `reads`, up to the first one that is being read, or that is no longer there. */
export function insideColumns(area: AreaResult, open: readonly OpenBox[], reads: readonly InsideRead[]): InsideColumn[] {
  const columns: InsideColumn[] = [];
  let data = area;
  for (let depth = 0; ; depth++) {
    const boxes = boxesOf(data);
    const next = open[depth];
    const box = next && boxes.find((one) => boxKey(one) === boxKey(next));
    columns.push({ state: 'area', open: open.slice(0, depth), name: data.name, title: titleOf(data.name, null), data, boxes, openKey: box ? boxKey(box) : null });
    if (next === undefined) return columns;
    const column = { open: open.slice(0, depth + 1), name: next.name, title: titleOf(next.name, box?.kind === 'concept' ? box.concept : null) };
    if (box === undefined) return [...columns, { ...column, state: 'gone' }];
    const { data: held, error } = reads[depth]!;
    if (held === undefined) return [...columns, error === null ? { ...column, state: 'loading' } : { ...column, state: 'failed', message: error.message }];
    if (box.kind === 'concept') return [...columns, { ...column, state: 'concept', data: held as ConceptResult }];
    data = held as AreaResult;
  }
}

/** How many concepts a column shows at first, and how many more each time the end of its list comes near. */
export const SHOWN_FIRST = 8;
const SHOWN_MORE = 25;

/** How a person left a column: the words typed in its filter, how many concepts it shows and how far its list is scrolled, in px. */
export type ColumnChoice = { typed: string; shown: number; scrolled: number };
export const FIRST_CHOICE: ColumnChoice = { typed: '', shown: SHOWN_FIRST, scrolled: 0 };

/** The boxes that match `typed` by topic, the best match first, then those that hold it as typed, such as a part of a word; all in their own order when nothing is typed. */
function matching(boxes: readonly InsideBox[], typed: string): readonly InsideBox[] {
  const words = typed.trim().toLowerCase();
  if (words === '') return boxes;
  const byTopic = rankByTopic(typed, boxes, ({ name, text }) => ({ name, about: [text], code: [] }));
  return [...new Set([...byTopic, ...boxes.filter(({ name, text }) => `${name}\n${text}`.toLowerCase().includes(words))])];
}

/** The listed concepts of one kind; `matches` and `count` are how many of the column's match the filter and how many there are, listed or not. */
export type ConceptGroup = { kind: ConceptKind; boxes: InsideBox[]; matches: number; count: number };

/** The boxes a column lists, the open one always among them: its smaller areas, then its concepts in a group for each kind listed, `rows` being all of them in that order. `shown` is how many concepts that match are listed, enough to reach the open one in its own place, `left` how many are not, of which `next` come next, and `matches` how many boxes match the filter. */
export function listed({ boxes, openKey }: AreaColumn, { typed, shown: asked }: Pick<ColumnChoice, 'typed' | 'shown'>) {
  const found = matching(boxes, typed);
  const concepts = found.filter(({ kind }) => kind === 'concept');
  const shown = Math.max(asked, concepts.findIndex((box) => boxKey(box) === openKey) + 1);
  const matched = [...found.filter(({ kind }) => kind === 'area'), ...concepts.slice(0, shown)];
  const open = boxes.filter((box) => boxKey(box) === openKey && !matched.includes(box));
  const inView = [...matched, ...open];
  const left = Math.max(0, concepts.length - shown);
  const areas = inView.filter(({ kind }) => kind === 'area');
  const ofKind = (from: readonly InsideBox[], kind: ConceptKind) => from.filter((box) => box.kind === 'concept' && box.concept === kind);
  const byKind = KINDS.map((kind): ConceptGroup => ({ kind, boxes: ofKind(inView, kind), matches: ofKind(found, kind).length, count: ofKind(boxes, kind).length }));
  const groups = byKind.filter((group) => group.boxes.length > 0);
  return { rows: [...areas, ...groups.flatMap((group) => group.boxes)], areas, groups, shown, left, next: Math.min(left, SHOWN_MORE), hasFilter: boxes.filter(({ kind }) => kind === 'concept').length > SHOWN_FIRST, matches: found.length };
}
