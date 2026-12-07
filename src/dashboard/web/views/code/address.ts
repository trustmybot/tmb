// The Code page's addresses: which place an address names, a function by its file and qualified
// name or, for an unnamed one and old links, by its numeric id; and the graph read that answers it.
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

/** Where a caller or callee opens: by its file and name when the graph names it, else its file. */
export function refPlace(ref: NodeRef): Place {
  return ref.id === null || ref.kind === 'file' ? { file: ref.path } : { file: ref.path, fn: ref.qualifiedName };
}
