// The functions around one concept: its steps found in the graph, the proven calls among them, and the
// product functions outside it that call them or that they call.
import type { Database } from "bun:sqlite";
import { CALL_EDGES, FUNCTION_KINDS, NODE_LABELS } from "../../engine/index.ts";
import type { CodeAnchor, ConceptLinks, NodeRef } from "./code-graph-types.ts";
import { codeWord, type DeclaredCode, SYMBOL_LANGUAGE } from "./code-words.ts";

/** The most functions listed on each side, and the most lines of each, as symbolCard caps a function's callers. */
const REFS_MAX = 50;
const LINES_MAX = 10;

type StepRow = DeclaredCode & { id: number; path: string; qualifiedName: string };
type LinkRow = { src: number; dst: number; line: number | null };
type EndRow = StepRow & { isTest: number };

/** The kinds a person follows from a concept: its functions and types. A selector, a variable or a file's top level is counted instead. */
const isListed = ({ kind }: StepRow): boolean => FUNCTION_KINDS.has(kind) || kind === NODE_LABELS.type;

const placeOf = ({ path, qualifiedName }: { path: string; qualifiedName: string }): string => `${path}#${qualifiedName}`;

/** The named symbols the steps name; a step on a whole file, or whose code is gone, names none. */
function stepRows(db: Database, layer: string, steps: readonly CodeAnchor[]): StepRow[] {
  const named = steps.filter((step) => step.present && step.qualifiedName !== "").map(({ path, qualifiedName }) => ({ path, qualifiedName }));
  return db
    .query(
      `SELECT DISTINCT s.id, s.path, s.qualified_name AS qualifiedName, s.kind, s.signature, ${SYMBOL_LANGUAGE} FROM json_each(?) a
         JOIN symbols s ON s.layer = ? AND s.path = json_extract(a.value, '$.path') AND s.qualified_name = json_extract(a.value, '$.qualifiedName')
        WHERE s.unnamed = 0 AND s.kind <> '${NODE_LABELS.file}' ORDER BY s.id`,
    )
    .all(JSON.stringify(named), layer) as StepRow[];
}

/** The proven calls into or out of `ids`, each end the named symbol its code belongs to. */
function linkRows(db: Database, ids: readonly number[]): LinkRow[] {
  return db
    .query(
      `WITH step AS (SELECT value AS id FROM json_each(?)),
            own AS (SELECT id FROM step UNION SELECT s.id FROM step JOIN symbols s ON s.named_id = step.id)
       SELECT coalesce(a.named_id, a.id) AS src, coalesce(b.named_id, b.id) AS dst, e.line FROM edges e
         JOIN symbols a ON a.id = e.src_id JOIN symbols b ON b.id = e.dst_id
        WHERE (e.src_id IN (SELECT id FROM own) OR e.dst_id IN (SELECT id FROM own)) AND e.kind IN (${CALL_EDGES.map(() => "?").join(", ")})`,
    )
    .all(JSON.stringify(ids), ...CALL_EDGES) as LinkRow[];
}

function endRows(db: Database, ids: readonly number[]): Map<number, EndRow> {
  const rows = db
    .query(
      `SELECT s.id, s.path, s.qualified_name AS qualifiedName, s.kind, s.signature, ${SYMBOL_LANGUAGE}, (f.lane = 'test' OR s.marked_test = 1) AS isTest
         FROM json_each(?) a JOIN symbols s ON s.id = a.value JOIN files f ON f.layer = s.layer AND f.path = s.path`,
    )
    .all(JSON.stringify(ids)) as EndRow[];
  return new Map(rows.map((row) => [row.id, row]));
}

/** The code at one side of the concept, each once: its functions and types with their lines, by path and first line, and how many other entries there are. */
class Outside {
  private readonly refs = new Map<string, { end: EndRow; lines: Set<number> }>();
  private readonly unlisted = new Set<string>();

  add(end: EndRow, line: number | null): void {
    const place = placeOf(end);
    if (!isListed(end)) {
      this.unlisted.add(place);
      return;
    }
    const ref = this.refs.get(place) ?? { end, lines: new Set() };
    if (end.id < ref.end.id) ref.end = end;
    if (line !== null) ref.lines.add(line);
    this.refs.set(place, ref);
  }

  get size(): number {
    return this.refs.size;
  }

  get others(): number {
    return this.unlisted.size;
  }

  listed(): NodeRef[] {
    return [...this.refs.values()]
      .map(({ end, lines }) => ({ end, lines: [...lines].sort((a, b) => a - b) }))
      .sort((a, b) => (a.end.path === b.end.path ? (a.lines[0] ?? 0) - (b.lines[0] ?? 0) || a.end.id - b.end.id : a.end.path < b.end.path ? -1 : 1))
      .slice(0, REFS_MAX)
      .map(({ end, lines }) => ({
        id: end.id,
        qualifiedName: end.qualifiedName,
        kind: end.kind,
        word: codeWord(end),
        path: end.path,
        lines: lines.slice(0, LINES_MAX),
        moreLines: Math.max(0, lines.length - LINES_MAX),
      }));
  }
}

/** One concept's steps with their symbols, and its links; the same three queries however many steps it has. */
export function conceptLinks(db: Database, layer: string, anchors: readonly CodeAnchor[]): ConceptLinks {
  const rows = stepRows(db, layer, anchors);
  // Overloads of one qualified name are one step, opened by the first.
  const firstAt = new Map<string, StepRow>();
  for (const row of rows) if (!firstAt.has(placeOf(row))) firstAt.set(placeOf(row), row);
  const stepOf = new Map(rows.map((row) => [row.id, firstAt.get(placeOf(row))!.id]));
  const links = linkRows(db, [...stepOf.keys()]);
  const ends = endRows(db, [...new Set(links.flatMap(({ src, dst }) => [src, dst]))].filter((id) => !stepOf.has(id)));

  const calls = new Map<string, { from: number; to: number; count: number }>();
  const [usedBy, uses, tests] = [new Outside(), new Outside(), new Outside()];
  for (const { src, dst, line } of links) {
    const [from, to] = [stepOf.get(src), stepOf.get(dst)];
    if (from !== undefined && to !== undefined) {
      if (from === to) continue;
      const call = calls.get(`${from} ${to}`) ?? { from, to, count: 0 };
      call.count++;
      calls.set(`${from} ${to}`, call);
    } else if (from === undefined) {
      const caller = ends.get(src);
      if (caller !== undefined) (caller.isTest === 1 ? tests : usedBy).add(caller, line);
    } else {
      const callee = ends.get(dst);
      if (callee !== undefined && callee.isTest !== 1) uses.add(callee, line);
    }
  }
  const [callers, callees] = [usedBy.listed(), uses.listed()];
  return {
    steps: anchors.map((anchor) => {
      const symbol = anchor.present ? firstAt.get(placeOf(anchor)) : undefined;
      return { ...anchor, id: symbol?.id ?? null, kind: symbol?.kind ?? null, word: symbol === undefined ? null : codeWord(symbol) };
    }),
    calls: [...calls.values()],
    usedBy: callers,
    uses: callees,
    more: { usedBy: usedBy.size - callers.length, uses: uses.size - callees.length },
    others: { usedBy: usedBy.others, uses: uses.others },
    testCallers: tests.size + tests.others,
  };
}
