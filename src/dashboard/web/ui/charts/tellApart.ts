// Shortens names that share most of their words, such as check commands, so that each keeps what tells it from the others.
import { fitText, textWidth } from './parts.tsx';

/** A name's words and the parts of its paths, each with the space or slash after it; a leading "./" goes with what follows it. */
const piecesOf = (name: string) => name.match(/(?:\.{1,2}\/)*(?:[^\s/]*[\s/]+|[^\s/]+)|\S+/g) ?? [];

/** The places where `pieces` leaves each of `others`; one that another only goes on from leaves it at its last piece. */
function partings(pieces: readonly string[], others: readonly (readonly string[])[]): number[] {
  const places = others.map((other) => {
    const at = pieces.findIndex((piece, i) => piece !== other[i]);
    return at === -1 ? pieces.length - 1 : at;
  });
  return [...new Set(places)].sort((a, b) => b - a);
}

const joinedPieces = (pieces: readonly string[], kept: ReadonlySet<number>) =>
  pieces.map((piece, i) => (kept.has(i) ? piece : i === 0 || kept.has(i - 1) ? '…' : '')).join('');

/** A `fitText` for the names of one list: it cuts out what a name shares with the others before what is its own. */
export function fitApart(names: readonly string[]): (name: string, width: number) => string {
  const split = new Map(names.map((name) => [name, piecesOf(name)]));
  return (name, width) => {
    const pieces = split.get(name);
    if (textWidth(name) <= width || pieces === undefined) return fitText(name, width);
    const apart = partings(pieces, [...split].filter(([other]) => other !== name).map(([, other]) => other));
    const closest = apart[0];
    if (closest === undefined) return fitText(name, width);
    const kept = new Set<number>();
    const keep = (place: number) => {
      const fits = textWidth(joinedPieces(pieces, new Set([...kept, place]))) <= width;
      if (fits) kept.add(place);
      return fits;
    };
    if (!keep(closest)) return fitText(pieces[closest]!, width);
    // Then the name's start, its other partings, and what stands around the closest one.
    for (const place of [0, ...apart]) keep(place);
    for (let place = closest + 1; place < pieces.length && keep(place); place += 1);
    for (let place = closest - 1; place > 0 && keep(place); place -= 1);
    return joinedPieces(pieces, kept);
  };
}
