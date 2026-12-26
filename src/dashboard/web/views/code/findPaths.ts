// Finds a repo's directories and files by parts of their name or path.
import { baseName } from './navigation.tsx';

export type PathKind = 'dir' | 'file';
type Candidate = { path: string; name: string; lowerPath: string; lowerName: string };
export type RepoPaths = Record<PathKind, Candidate[]>;
export type FoundPaths = Record<PathKind, { first: { path: string; name: string }[]; more: number }>;

const candidate = (path: string): Candidate => {
  const name = baseName(path);
  return { path, name, lowerPath: path.toLowerCase(), lowerName: name.toLowerCase() };
};

/** The files, and every directory that holds one at any depth. */
export function repoPaths(files: readonly string[]): RepoPaths {
  const dirs = new Set<string>();
  for (const file of files) {
    for (let end = file.lastIndexOf('/'); end > 0 && !dirs.has(file.slice(0, end)); end = file.lastIndexOf('/', end - 1)) dirs.add(file.slice(0, end));
  }
  return { dir: [...dirs].map(candidate), file: files.map(candidate) };
}

/** Where a word is, best first: the whole name, the start of the name, inside it, elsewhere in the path; null when nowhere. */
function placeOf(word: string, { lowerName, lowerPath }: Candidate): number | null {
  const at = lowerName.indexOf(word);
  if (at === 0) return lowerName === word ? 0 : 1;
  if (at > 0) return 2;
  return lowerPath.includes(word) ? 3 : null;
}

/** The places of all the words, the best one first; null when a word is missing. */
function placesOf(words: readonly string[], one: Candidate): number[] | null {
  const places: number[] = [];
  for (const word of words) {
    const place = placeOf(word, one);
    if (place === null) return null;
    places.push(place);
  }
  return places.sort((a, b) => a - b);
}

/** A path as a shell writes it, `./src/web/`, names what `src/web` does. */
const wordsOf = (query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^\.?\/+|\/+$/g, ''))
    .filter((word) => word !== '');

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function best(candidates: readonly Candidate[], words: readonly string[], limit: number): FoundPaths[PathKind] {
  const matches = candidates.flatMap((one) => {
    const places = placesOf(words, one);
    return places === null ? [] : [{ one, rank: places.join('') }];
  });
  matches.sort((a, b) => compare(a.rank, b.rank) || a.one.path.length - b.one.path.length || compare(a.one.name, b.one.name) || compare(a.one.path, b.one.path));
  return { first: matches.slice(0, limit).map(({ one: { path, name } }) => ({ path, name })), more: Math.max(0, matches.length - limit) };
}

/** The directories and the files whose path holds every word of the query in any order, ignoring case, the best first. */
export function findPaths(paths: RepoPaths, query: string, limits: Record<PathKind, number>): FoundPaths {
  const words = wordsOf(query);
  const find = (kind: PathKind) => (words.length === 0 ? { first: [], more: 0 } : best(paths[kind], words, limits[kind]));
  return { dir: find('dir'), file: find('file') };
}
