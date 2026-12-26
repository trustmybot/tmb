// The links between areas and what one area holds: which areas each product file is in, nested areas
// counting for their parent, and the edges between files added up by area. Test files are in none of it.
import type { AreaLink, FileEdgeKind, TreeEdge } from "./code-graph-types.ts";

/** What a link needs of an area: its name, its parent's and whether it is the built-in tests area. */
type NamedArea = { name: string; parent: string | null; builtin: boolean };

/** The proven edges of one kind from one file to another, counted. */
export type FileEdge = { src: string; dst: string; kind: FileEdgeKind; n: number };

/** An area's links with one area outside it, null for the files in none, and the files inside it at their inner end. */
type Around = Omit<AreaLink, "files"> & { files: Set<string> };

type Weights = { calls: number; imports: number };

const NO_AREAS: ReadonlySet<string> = new Set();

function addTo(weights: Weights, { kind, n }: FileEdge): void {
  if (kind === "imports") weights.imports += n;
  else weights.calls += n;
}

/** The edges added up by the two ends `endsOf` gives each, in the order first met. */
export function weighed(edges: readonly FileEdge[], endsOf: (edge: FileEdge) => readonly (readonly [from: string, to: string])[]): TreeEdge[] {
  const links = new Map<string, TreeEdge>();
  for (const edge of edges) {
    for (const [from, to] of endsOf(edge)) {
      const key = `${from}\0${to}`;
      const link = links.get(key) ?? { from, to, calls: 0, imports: 0 };
      addTo(link, edge);
      links.set(key, link);
    }
  }
  return [...links.values()];
}

/** The areas of the product files, over the areas and the areas of each file as code-graph gives them. */
export class AreaLinks {
  private readonly named: Map<string, NamedArea>;
  /** Each product file's areas in code-graph's order, each followed by the ones around it. */
  private readonly held: Map<string, ReadonlySet<string>>;

  constructor(
    areas: readonly NamedArea[],
    productFiles: readonly string[],
    private readonly areasByPath: ReadonlyMap<string, readonly string[]>,
  ) {
    this.named = new Map(areas.map((area) => [area.name, area]));
    this.held = new Map(productFiles.map((path) => [path, this.areasAt(path)]));
  }

  /** The areas `path` is in, whatever its type of code. */
  areasAt(path: string): ReadonlySet<string> {
    const at = new Set<string>();
    for (const name of this.areasByPath.get(path) ?? []) {
      for (let around: string | null = name; around !== null && !at.has(around); around = this.parentOf(around)) at.add(around);
    }
    return at;
  }

  /** An area's parent, or null when it has none or none by that name exists. */
  private parentOf(name: string): string | null {
    const parent = this.named.get(name)?.parent ?? null;
    return parent !== null && this.named.has(parent) ? parent : null;
  }

  isTop(name: string): boolean {
    return this.named.get(name)?.builtin === false && this.parentOf(name) === null;
  }

  /** The product files in an area or in one nested in it. */
  filesIn(name: string): string[] {
    return [...this.held].filter(([, areas]) => areas.has(name)).map(([path]) => path);
  }

  /** How many product files are in no area but, at most, the built-in one. */
  unplaced(): number {
    return [...this.held.values()].filter((areas) => [...areas].every((name) => this.named.get(name)?.builtin !== false)).length;
  }

  /** The links between the top areas: an edge joins two when each holds its own end of it and not the other. */
  betweenTops(edges: readonly FileEdge[]): TreeEdge[] {
    const topsOf = new Map([...this.held].map(([path, areas]) => [path, new Set([...areas].filter((name) => this.isTop(name)))]));
    return weighed(edges, ({ src, dst }) => {
      const [from, to] = [topsOf.get(src) ?? NO_AREAS, topsOf.get(dst) ?? NO_AREAS];
      const targets = [...to].filter((name) => !from.has(name));
      return [...from].filter((name) => !to.has(name)).flatMap((source) => targets.map((target) => [source, target] as const));
    });
  }

  /** What uses an area and what it uses: the product files outside it, each under the one area `entryOf` gives. */
  around(name: string, edges: readonly FileEdge[]): { usedBy: Around[]; uses: Around[] } {
    const usedBy = new Map<string | null, Around>();
    const uses = new Map<string | null, Around>();
    for (const edge of edges) {
      const [from, to] = [this.held.get(edge.src), this.held.get(edge.dst)];
      if (from === undefined || to === undefined || from.has(name) === to.has(name)) continue;
      const [links, outside] = from.has(name) ? [uses, to] : [usedBy, from];
      const area = this.entryOf(name, outside);
      const link = links.get(area) ?? { area, calls: 0, imports: 0, files: new Set<string>() };
      addTo(link, edge);
      link.files.add(from.has(name) ? edge.src : edge.dst);
      links.set(area, link);
    }
    return { usedBy: mostFirst(usedBy), uses: mostFirst(uses) };
  }

  /** The one area a file outside `name` counts under: the first beside it, else the first top area, else none. */
  private entryOf(name: string, outside: ReadonlySet<string>): string | null {
    const parent = this.parentOf(name);
    const areas = [...outside].filter((area) => this.named.get(area)?.builtin === false);
    return areas.find((area) => this.parentOf(area) === parent) ?? areas.find((area) => this.isTop(area)) ?? null;
  }
}

const mostFirst = (links: ReadonlyMap<string | null, Around>): Around[] =>
  [...links.values()].sort((a, b) => b.calls + b.imports - (a.calls + a.imports) || (a.area ?? "").localeCompare(b.area ?? ""));
