// The Code page's addresses: which level of the graph an address names, a function by its file and
// qualified name or, for an unnamed one and old links, by its numeric id; the graph read that answers it;
// and the path a person walked to it, which the address carries so that a reload and the browser's back
// button show it again.
import { query } from '../../api/index.ts';
import type { NodeRef } from './types.ts';

/**
 * The query of a graph read: its own params, and the repo the address names. In a workspace the
 * page names one; in a project of one repo there is none to name.
 */
export const graphQuery = (params: Record<string, string>, repo: string | null) => query(repo === null ? params : { ...params, repo });

/**
 * A place on the page: a folder, a file, or one function. A named function is addressed by its file
 * and qualified name, which outlive a rebuild of the graph; an unnamed one has no stable name, so
 * it keeps its numeric id, as old links do.
 */
export type Place = { dir?: string; file?: string; fn?: string | number };

/** The address params of a place; those it does not name are cleared. */
export const placeParams = (place: Place): Record<'dir' | 'file' | 'fn', string | null> => ({
  dir: place.dir ?? null,
  file: place.file ?? null,
  fn: place.fn === undefined ? null : String(place.fn),
});

/** The place of a function: by file and name when it has a stable name, else by its id. */
export const functionPlace = (fn: { id: number; path: string; qualifiedName: string; unnamed: boolean }): Place =>
  fn.unnamed ? { fn: fn.id } : { file: fn.path, fn: fn.qualifiedName };

/**
 * Which function an address names: by file and qualified name when it names a file, or by id for
 * an old address of digits alone; null when it names no function.
 */
export type FunctionAddress = { by: 'name'; path: string; name: string } | { by: 'id'; id: string };
export function functionAddress(file: string | null, fn: string | null): FunctionAddress | null {
  if (fn === null || fn === '') return null;
  if (file !== null && file !== '') return { by: 'name', path: file, name: fn };
  return /^\d+$/.test(fn) ? { by: 'id', id: fn } : null;
}

/** The API read of the function an address names. */
export const functionRead = (address: FunctionAddress, repo: string | null) =>
  address.by === 'name' ? `graph/function?${graphQuery({ path: address.path, name: address.name }, repo)}` : `graph/function/${encodeURIComponent(address.id)}?${graphQuery({}, repo)}`;

/** The API read of one area. */
export const areaRead = (name: string, repo: string | null) => `graph/area?${graphQuery({ name }, repo)}`;

/** The API read of one concept. */
export const conceptRead = (name: string, repo: string | null) => `graph/concept?${graphQuery({ name }, repo)}`;

/** A file or a named function a person went through on the way to the one shown. */
export type Step = { file: string; fn?: string };

const isSameStep = (a: Step, b: Step) => a.file === b.file && a.fn === b.fn;

/** A box open at the area level: a smaller area, or a concept, which is the last one open. */
export type OpenBox = { kind: 'area' | 'concept'; name: string };

/** What `#/code` names; the deepest one is shown. `open` are the boxes open inside the area, from left to right. */
export type GraphAddress = { area: string | null; open: OpenBox[]; concept: string | null; walk: Step[]; file: string | null; fn: string | null };

/** Neither character is found in a path or in a symbol's name. */
const STEP_BREAK = '\n';
const NAME_BREAK = '\t';

const writeWalk = (walk: readonly Step[]) => (walk.length === 0 ? null : walk.map(({ file, fn }) => (fn === undefined ? file : `${file}${NAME_BREAK}${fn}`)).join(STEP_BREAK));

function readWalk(text: string | null): Step[] {
  return (text ?? '').split(STEP_BREAK).flatMap((step) => {
    const [file = '', fn = ''] = step.split(NAME_BREAK);
    return file === '' ? [] : [fn === '' ? { file } : { file, fn }];
  });
}

/** Written before a concept's name, which tells it from an area's. */
const CONCEPT_MARK = 'concept:';
const writeOpen = (open: readonly OpenBox[]) => open.map(({ kind, name }) => (kind === 'concept' ? `${CONCEPT_MARK}${name}` : name)).join(STEP_BREAK) || null;

/** A folder or a file, as an address of before the columns held concepts names one: `src/web/` or `./src/web/App.tsx`. */
const isFolderOrFile = (box: string) => box.endsWith('/') || box.startsWith('./');

const readOpen = (text: string | null): OpenBox[] =>
  (text ?? '').split(STEP_BREAK).flatMap((box): OpenBox[] => {
    if (box.startsWith(CONCEPT_MARK)) return [{ kind: 'concept', name: box.slice(CONCEPT_MARK.length) }];
    return box === '' || isFolderOrFile(box) ? [] : [{ kind: 'area', name: box }];
  });

/** The filter an earlier address may carry; a link in the graph leaves it out. */
export const FILTER_PARAM = 'q';

export const graphAddress = (params: URLSearchParams): GraphAddress => ({
  area: params.get('area') || null,
  open: readOpen(params.get('open')),
  concept: params.get('concept') || null,
  walk: readWalk(params.get('walk')),
  file: params.get('file') || null,
  fn: params.get('fn') || null,
});

/** Where a person is: the area, the boxes open in it and the concept they came through, the steps walked since, and the file or function shown, null at an area or a concept. */
export type GraphPath = { area: string | null; open: readonly OpenBox[]; concept: string | null; walk: readonly Step[]; here: Step | null };

/** The path of the first level, the map of the areas. */
export const AT_MAP: GraphPath = { area: null, open: [], concept: null, walk: [], here: null };

/** Whether a function's path starts at a concept, whose steps lead to it, and not at its own file. */
const isFromConcept = ({ open, concept }: Pick<GraphPath, 'open' | 'concept'>) => concept !== null || open.some(({ kind }) => kind === 'concept');

/** The path with nothing walked before a function but its own file, which the address leaves out. */
const isFreshWalk = ({ walk, here, ...from }: GraphPath) => !isFromConcept(from) && here?.fn !== undefined && walk.length === 1 && isSameStep(walk[0]!, { file: here.file });

/**
 * The path of what is shown at an address. A file or function opened by a link of its own, with no concept
 * and no walk behind it, stands under its main area, a function also under its file.
 */
export function pathOf({ area, open, concept, walk }: GraphAddress, here: Step | null, mainArea: string | null): GraphPath {
  const boxes = area === null ? [] : open;
  const isFresh = walk.length === 0 && !isFromConcept({ open: boxes, concept }) && here?.fn !== undefined;
  return { area: area ?? (concept !== null && here !== null ? null : mainArea), open: boxes, concept, walk: isFresh ? [{ file: here.file }] : walk, here };
}

/** The address params of a path; those it does not name are cleared. */
export const pathParams = (path: GraphPath): Record<string, string | null> => ({
  dir: null,
  area: path.area,
  open: writeOpen(path.open),
  concept: path.concept,
  walk: isFreshWalk(path) ? null : writeWalk(path.walk),
  file: path.here?.file ?? null,
  fn: path.here?.fn ?? null,
  [FILTER_PARAM]: null,
});

const WALK_MAX = 8;

/**
 * The steps walked before `next`: going back to one of them, by the browser or by a click on it, cuts the
 * walk there; any other step adds `prev` to it.
 */
export function nextTrail<T>(trail: readonly T[], prev: T, next: T, isSame: (a: T, b: T) => boolean = Object.is): T[] {
  const at = trail.map((step) => isSame(step, next)).lastIndexOf(true);
  return at >= 0 ? trail.slice(0, at) : [...trail, prev].slice(-WALK_MAX);
}

/** The path once a person goes from what it shows to `next`, a caller or a called function, say. */
export function followed(path: GraphPath, next: Step): GraphPath {
  if (path.here === null) return { ...path, walk: [], here: next };
  return isSameStep(path.here, next) ? path : { ...path, walk: nextTrail(path.walk, path.here, next, isSameStep), here: next };
}

/** The step a caller or callee opens as. */
export const refStep = (ref: NodeRef): Step => (ref.id === null || ref.kind === 'file' ? { file: ref.path } : { file: ref.path, fn: ref.qualifiedName });
