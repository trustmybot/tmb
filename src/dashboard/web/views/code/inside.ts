// What is inside an area, in columns from left to right: the first holds the area's smaller areas, folders
// and files, and each box open in it has a column of its own to its right.
import type { OpenBox } from './address.ts';
import type { AreaData } from './types.ts';

/** One box of a column. `files` are the files it holds, as places in the `files` of the area whose read lists them. */
export type InsideBox = { kind: 'area' | 'folder' | 'file'; key: string; name: string; files: number[]; functions: number };

/** What an area's read answered so far. */
export type AreaRead = { data: AreaData | undefined; error: Error | null };

/** What the graph and its panel tell of a holder: an area, or a folder within the area `of`. */
export type Holder = { kind: 'area'; name: string; data: AreaData } | { kind: 'folder'; name: string; path: string; of: AreaData; files: number[] };

/** A column: what `open` opens, the last of it this column's own box, none for the area shown. */
export type InsideColumn = { open: OpenBox[]; name: string } & (
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'gone' }
  | { state: 'shown'; holder: Holder; boxes: InsideBox[]; openKey: string | null }
);

const keyOf = (box: OpenBox) => ('area' in box ? `area:${box.area}` : `folder:${box.folder}`);

/** The box as the address names it; null for a file, which opens as a level of its own. */
export const openBoxOf = ({ kind, key }: InsideBox): OpenBox | null => {
  const name = key.slice(kind.length + 1);
  return kind === 'area' ? { area: name } : kind === 'folder' ? { folder: name } : null;
};

/** The deepest folder that holds all of `paths`; '' for the top one. */
export function commonFolder(paths: readonly string[]): string {
  const [first = [], ...rest] = paths.map((path) => path.split('/').slice(0, -1));
  const end = first.findIndex((part, i) => rest.some((other) => other[i] !== part));
  return first.slice(0, end === -1 ? first.length : end).join('/');
}

const functionsIn = (files: AreaData['files'], places: readonly number[]) => places.reduce((sum, place) => sum + files[place]!.functions, 0);

const KIND_ORDER = { area: 0, folder: 1, file: 2 } as const;
const inOrder = (a: InsideBox, b: InsideBox) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.functions - a.functions || a.name.localeCompare(b.name);

/** The folders and files of `places` right below `folder`; a folder that holds only one folder is one box with it. */
function foldersAndFiles(files: AreaData['files'], places: readonly number[], folder: string): InsideBox[] {
  const start = folder === '' ? 0 : folder.length + 1;
  const byName = new Map<string, number[]>();
  for (const place of places) {
    const below = files[place]!.path.slice(start);
    const name = below.includes('/') ? below.slice(0, below.indexOf('/') + 1) : below;
    byName.set(name, [...(byName.get(name) ?? []), place]);
  }
  return [...byName].map(([name, held]) => {
    const functions = functionsIn(files, held);
    if (!name.endsWith('/')) return { kind: 'file', key: `file:${files[held[0]!]!.path}`, name, files: held, functions };
    const deepest = commonFolder(held.map((place) => files[place]!.path));
    return { kind: 'folder', key: keyOf({ folder: deepest }), name: deepest.slice(start), files: held, functions };
  });
}

/** An area's smaller areas, then the folders and files in none of them. */
function boxesOfArea({ files, areas }: AreaData): InsideBox[] {
  const smaller = areas.map(({ name }): InsideBox => {
    const held = files.flatMap((file, place) => (file.areas.includes(name) ? [place] : []));
    return { kind: 'area', key: keyOf({ area: name }), name, files: held, functions: functionsIn(files, held) };
  });
  const rest = files.flatMap((file, place) => (file.areas.length === 0 ? [place] : []));
  return [...smaller, ...foldersAndFiles(files, rest, commonFolder(rest.map((place) => files[place]!.path)))].sort(inOrder);
}

const boxesOf = (holder: Holder) => (holder.kind === 'area' ? boxesOfArea(holder.data) : foldersAndFiles(holder.of.files, holder.files, holder.path).sort(inOrder));

const nameOf = (box: OpenBox) => ('area' in box ? box.area : box.folder.slice(box.folder.lastIndexOf('/') + 1));

/** The columns of an area with the boxes `open` in it, up to the first one that is being read, or that is no longer there. */
export function insideColumns(area: AreaData, open: readonly OpenBox[], readOf: (name: string) => AreaRead): InsideColumn[] {
  const columns: InsideColumn[] = [];
  let holder: Holder = { kind: 'area', name: area.name, data: area };
  for (let depth = 0; ; depth++) {
    const boxes = boxesOf(holder);
    const next = open[depth];
    const box = next === undefined ? undefined : boxes.find(({ key }) => key === keyOf(next));
    columns.push({ state: 'shown', open: open.slice(0, depth), name: holder.name, holder, boxes, openKey: box?.key ?? null });
    if (next === undefined) return columns;
    const column = { open: open.slice(0, depth + 1), name: nameOf(next) };
    if (box === undefined) return [...columns, { ...column, state: 'gone' }];
    if ('area' in next) {
      const { data, error } = readOf(next.area);
      if (data === undefined) return [...columns, error === null ? { ...column, state: 'loading' } : { ...column, state: 'failed', message: error.message }];
      holder = { kind: 'area', name: next.area, data };
    } else {
      holder = { kind: 'folder', name: box.name, path: next.folder, of: holder.kind === 'area' ? holder.data : holder.of, files: box.files };
    }
  }
}

/** How many boxes a column shows before it says how many more there are. */
export const SHOWN_MAX = 8;

/** The boxes a column shows: the first ones, with the open one among them wherever it stands, or all. */
export const boxesShown = (boxes: readonly InsideBox[], openKey: string | null, isWhole: boolean) =>
  isWhole ? boxes : boxes.filter(({ key }, i) => i < SHOWN_MAX || key === openKey);
