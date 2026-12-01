// H3's outcome measure, first cut (CODE_GRAPH.md, "Outcome measures"): the same "what uses X"
// question asked of two text searches, one for the name as a whole word and one for the name written
// as a call, and of the code graph, each answer scored for
// precision and recall against the language's own answer key. For TypeScript and JavaScript the key
// is the compiler's calls and constructions, rolled up to named symbols. The scoring is a pure
// function over plain data, so another language's key can feed it later.
//
//   bun tests/benchmark/uses.ts [repo]   every TypeScript repo of the set that is present, or one
//
// Shown, not enforced: nothing here is stored in scores.json.
import type { Database } from "bun:sqlite";
import { NAME_BASED_FALLBACK } from "../../src/engine/graph/build.ts";
import { BASE_LAYER, layerRow } from "../../src/engine/graph/database/db.ts";
import type { SourceLanguage } from "../../src/engine/graph/extract.ts";
import { resolveCommit } from "../../src/engine/graph/git-source.ts";
import { NODE_LABELS } from "../../src/engine/graph/languages/contract.ts";
import { coveredLanguage } from "../../src/engine/graph/languages/typescript/coverage.ts";
import { typescriptCompiler } from "../../src/engine/graph/languages/typescript/tool.ts";
import { findCopy, machinePlaces } from "../../src/engine/graph/tooling/tool-copy.ts";
import { languageTexts, parsedFiles, withGraph } from "./graph.ts";
import { BENCH_REPOS, type BenchRepo, locate } from "./repos.ts";
import { format, type Ratio } from "./score.ts";
import { compilerProgram, commitTexts } from "./typescript_edges.ts";
import { declaresANode, GROUND_TRUTH } from "./typescript.ts";

/**
 * A node of the graph, as plain data: what the roll-up and the line lookup need. `named` is the
 * named symbol the graph stores for an unnamed function (CODE_GRAPH.md, "Who owns a call"), null on
 * every other node.
 */
export type SymbolRow = { id: number; path: string; kind: string; name: string; parent: number | null; named: number | null; unnamed: boolean; start: number; end: number };

/** The labels a relation may hold at the named-symbol level; any other node counts for the named symbol around it. */
const NAMED: ReadonlySet<string> = new Set([NODE_LABELS.file, NODE_LABELS.type, NODE_LABELS.function, NODE_LABELS.method, NODE_LABELS.globalVariable]);
/** The function labels whose nesting in one another is rolled up. */
const FUNCTIONS: ReadonlySet<string> = new Set([NODE_LABELS.function, NODE_LABELS.method]);
/** The labels X may have: something called or constructed. */
const CALLABLE: ReadonlySet<string> = new Set([NODE_LABELS.function, NODE_LABELS.method, NODE_LABELS.type]);
/** TypeScript's constructor, which a construction runs: it counts for its class. */
export const TS_CONSTRUCTORS: ReadonlySet<string> = new Set(["constructor"]);

/**
 * Each node's named symbol (CODE_GRAPH.md, "Named-symbol level"): an unnamed function, a function
 * nested in another, a node of a label that is no named symbol (a field), and a class's constructor
 * count for the nearest node around them that is a top-level function, a method, a type, a global
 * variable or the file. A node with a stored named symbol goes to it first, so a call in an unnamed
 * function in a global variable's value, `const found = xs.find((x) => f(x))`, counts for the
 * variable, whose node is no parent of the function; any other node walks its parents.
 */
export function rollUp(rows: readonly SymbolRow[], constructors: ReadonlySet<string>): Map<number, number> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const fileOf = new Map(rows.filter((r) => r.kind === NODE_LABELS.file).map((r) => [r.path, r.id]));
  const held = (r: SymbolRow): boolean => {
    if (r.kind === NODE_LABELS.file) return false;
    if (r.unnamed || !NAMED.has(r.kind)) return true;
    const parent = r.parent === null ? undefined : byId.get(r.parent);
    if (parent === undefined) return false;
    if (r.kind === NODE_LABELS.method && parent.kind === NODE_LABELS.type && constructors.has(r.name)) return true;
    return FUNCTIONS.has(r.kind) && FUNCTIONS.has(parent.kind);
  };
  const out = new Map<number, number>();
  for (const r of rows) {
    let at = r;
    while (held(at)) {
      const named = at.named === null ? undefined : byId.get(at.named);
      const up = named ?? (at.parent === null ? undefined : byId.get(at.parent)) ?? byId.get(fileOf.get(at.path) ?? -1);
      if (up === undefined || up.id === at.id) break;
      at = up;
    }
    out.set(r.id, at.id);
  }
  return out;
}

/**
 * The named symbol around a line of a file: the innermost node whose lines hold it, rolled up, else
 * the file; undefined when the file has no node. Global variables one statement binds together,
 * `const { a, b } = make()`, are passed over, as such a statement's calls belong to the file
 * (CODE_GRAPH.md, "Who owns a call").
 */
export type Locator = (file: string, line: number) => number | undefined;

export function locator(rows: readonly SymbolRow[], rolled: ReadonlyMap<number, number>): Locator {
  const byFile = new Map<string, SymbolRow[]>();
  const fileNode = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === NODE_LABELS.file) fileNode.set(r.path, r.id);
    else byFile.set(r.path, [...(byFile.get(r.path) ?? []), r]);
  }
  for (const [file, list] of byFile) {
    const globals = list.filter((r) => r.kind === NODE_LABELS.globalVariable);
    const together = (r: SymbolRow) => r.kind === NODE_LABELS.globalVariable && globals.some((g) => g.id !== r.id && g.start === r.start && g.end === r.end);
    byFile.set(file, list.filter((r) => !together(r)));
  }
  return (file, line) => {
    let inner: SymbolRow | undefined;
    for (const r of byFile.get(file) ?? []) {
      if (r.start > line || r.end < line) continue;
      if (inner === undefined || r.end - r.start < inner.end - inner.start || (r.end - r.start === inner.end - inner.start && r.start > inner.start)) inner = r;
    }
    const id = inner?.id ?? fileNode.get(file);
    return id === undefined ? undefined : (rolled.get(id) ?? id);
  };
}

/** A word character, as `grep -w` reads one. */
const WORD = "A-Za-z0-9_";
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The 1-based lines of a text that `grep -w` matches for a name, case-sensitive: the name with no word character on either side. */
export function wordLines(text: string, name: string): number[] {
  if (name === "") return [];
  const re = new RegExp(`(?<![${WORD}])${escaped(name)}(?![${WORD}])`);
  const out: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (re.test(line)) out.push(i + 1);
  });
  return out;
}

/**
 * The 1-based lines of a text where a name is written as a call: the name as a whole word, as
 * `wordLines` reads one, then optional spaces or tabs and `(` on the same line. Nothing cleverer, so
 * `f<T>(x)`, a tagged template and a `(` on the next line are missed, and a declaration
 * `function f(` or a call in a comment is matched.
 */
export function callLines(text: string, name: string): number[] {
  if (name === "") return [];
  const re = new RegExp(`(?<![${WORD}])${escaped(name)}[ \\t]*\\(`);
  const out: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (re.test(line)) out.push(i + 1);
  });
  return out;
}

/** The named symbol around each line `lines` finds for a name, in every file given, the line where X is declared left out. */
function lineAnswers(lines: (text: string, name: string) => number[], name: string, texts: ReadonlyMap<string, string>, at: Locator, declaration: { file: string; line: number }): Set<number> {
  const out = new Set<number>();
  for (const [file, text] of texts) {
    for (const line of lines(text, name)) {
      if (file === declaration.file && line === declaration.line) continue;
      const id = at(file, line);
      if (id !== undefined) out.add(id);
    }
  }
  return out;
}

/**
 * The whole-word text search's answer: the named symbol around each line that matches X's simple
 * name as a whole word, the line where X is declared left out. No ranking, no reading of the hit.
 */
export function textAnswers(name: string, texts: ReadonlyMap<string, string>, at: Locator, declaration: { file: string; line: number }): Set<number> {
  return lineAnswers(wordLines, name, texts, at, declaration);
}

/**
 * The call-shaped text search's answer: the named symbol around each line where X's simple name is
 * written as a call (`callLines`), the line where X is declared left out. No ranking, no reading of
 * the hit.
 */
export function callAnswers(name: string, texts: ReadonlyMap<string, string>, at: Locator, declaration: { file: string; line: number }): Set<number> {
  return lineAnswers(callLines, name, texts, at, declaration);
}

/** A call of the answer key: where it is written, and the nodes it reaches. */
export type KeyCall = { file: string; line: number; callees: readonly number[] };

/** The answer key: for each named symbol called, the named symbols around its calls. */
export function keyUses(calls: readonly KeyCall[], at: Locator, rolled: ReadonlyMap<number, number>): Map<number, Set<number>> {
  const out = new Map<number, Set<number>>();
  for (const c of calls) {
    const caller = at(c.file, c.line);
    if (caller === undefined) continue;
    for (const id of c.callees) {
      const callee = rolled.get(id) ?? id;
      out.set(callee, (out.get(callee) ?? new Set()).add(caller));
    }
  }
  return out;
}

/** The graph arm's answer: for each named symbol, the named symbols its edges come from. */
export function graphUses(links: readonly { src: number; dst: number }[], rolled: ReadonlyMap<number, number>): Map<number, Set<number>> {
  const out = new Map<number, Set<number>>();
  for (const l of links) {
    const [src, dst] = [rolled.get(l.src) ?? l.src, rolled.get(l.dst) ?? l.dst];
    out.set(dst, (out.get(dst) ?? new Set()).add(src));
  }
  return out;
}

/** How many named symbols, files aside, bear each simple name. */
export function nameSharing(rows: readonly SymbolRow[], rolled: ReadonlyMap<number, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === NODE_LABELS.file || rolled.get(r.id) !== r.id) continue;
    out.set(r.name, (out.get(r.name) ?? 0) + 1);
  }
  return out;
}

/**
 * The node a declaration is, among one file's nodes: the one with the same lines, the one bearing
 * one of the names the call may be recorded by first, as a type and its method may share one line;
 * else one of those names that starts on its first line.
 */
export function nodeOfSpan(fileRows: readonly SymbolRow[], span: { start: number; end: number }, names: readonly string[]): number | undefined {
  const here = fileRows.filter((r) => r.kind !== NODE_LABELS.file);
  const same = here.filter((r) => r.start === span.start && r.end === span.end);
  const named = same.find((r) => names.includes(r.name)) ?? same[0];
  if (named !== undefined) return named.id;
  return here.filter((r) => r.start === span.start && names.includes(r.name)).sort((a, b) => a.end - b.end)[0]?.id;
}

/** The arms that answer a question, in the order they are shown. */
export const ARMS = ["text-word", "text-call", "graph"] as const;
export type Arm = (typeof ARMS)[number];
/** What each arm is, for a reader. */
export const ARM_LABELS: Record<Arm, string> = { "text-word": "text search, whole word", "text-call": "text search, call-shaped", graph: "code graph" };

/** One "what uses X" question: X, how many named symbols share its simple name, the key, and each arm's answer. */
export type UsesQuestion<K = number> = { symbol: K; sharing: number; key: ReadonlySet<K>; answers: Record<Arm, ReadonlySet<K>> };

/**
 * The questions of a repo: one per callable named symbol the key says another named symbol calls.
 * Each arm answers with named symbols: the text searches by line, the graph by its edges.
 */
export function usesQuestions(input: {
  rows: readonly SymbolRow[];
  rolled: ReadonlyMap<number, number>;
  key: ReadonlyMap<number, ReadonlySet<number>>;
  graph: ReadonlyMap<number, ReadonlySet<number>>;
  texts: ReadonlyMap<string, string>;
  at: Locator;
}): (UsesQuestion & { name: string })[] {
  const byId = new Map(input.rows.map((r) => [r.id, r]));
  const sharing = nameSharing(input.rows, input.rolled);
  const out: (UsesQuestion & { name: string })[] = [];
  for (const [symbol, callers] of input.key) {
    const x = byId.get(symbol);
    if (x === undefined || !CALLABLE.has(x.kind) || ![...callers].some((c) => c !== symbol)) continue;
    const declaration = { file: x.path, line: x.start };
    out.push({
      symbol,
      name: x.name,
      sharing: sharing.get(x.name) ?? 1,
      key: callers,
      answers: {
        "text-word": textAnswers(x.name, input.texts, input.at, declaration),
        "text-call": callAnswers(x.name, input.texts, input.at, declaration),
        graph: input.graph.get(symbol) ?? new Set(),
      },
    });
  }
  return out;
}

/** The splits by how many named symbols share X's simple name. */
export const SPLITS = [
  { label: "1", min: 1, max: 1 },
  { label: "2 to 4", min: 2, max: 4 },
  { label: "5 or more", min: 5, max: Number.POSITIVE_INFINITY },
] as const;
export type SplitLabel = (typeof SPLITS)[number]["label"];

/** One arm's scores over a set of questions. */
export type ArmScores = { precision: Ratio; recall: Ratio };
/** The scores over a set of questions: how many, and each arm's. */
export type UsesGroup = { questions: number; arms: Record<Arm, ArmScores> };
export type UsesScores = { pooled: UsesGroup; bySharing: Record<SplitLabel, UsesGroup> };

/**
 * Precision and recall of each arm, pooled over the questions and split by how many named symbols
 * share X's simple name. Precision: the answers in the key, of all answers; recall: the key's
 * entries answered, of all of them. X with itself is left out of the key and of every answer; a
 * question whose key is then empty is no question.
 */
export function scoreUses<K>(questions: readonly UsesQuestion<K>[]): UsesScores {
  const empty = (): UsesGroup => ({ questions: 0, arms: Object.fromEntries(ARMS.map((a) => [a, { precision: { n: 0, of: 0 }, recall: { n: 0, of: 0 } }])) as Record<Arm, ArmScores> });
  const pooled = empty();
  const bySharing = Object.fromEntries(SPLITS.map((s) => [s.label, empty()])) as Record<SplitLabel, UsesGroup>;
  for (const q of questions) {
    const key = new Set([...q.key].filter((k) => k !== q.symbol));
    if (key.size === 0) continue;
    const split = SPLITS.find((s) => q.sharing >= s.min && q.sharing <= s.max);
    const groups = split === undefined ? [pooled] : [pooled, bySharing[split.label]];
    for (const g of groups) g.questions++;
    for (const arm of ARMS) {
      const answers = [...q.answers[arm]].filter((a) => a !== q.symbol);
      const right = answers.filter((a) => key.has(a)).length;
      for (const g of groups) {
        const s = g.arms[arm];
        s.precision = { n: s.precision.n + right, of: s.precision.of + answers.length };
        s.recall = { n: s.recall.n + right, of: s.recall.of + key.size };
      }
    }
  }
  return { pooled, bySharing };
}

/** One repo's scores as a table for a reader, with a line naming what each arm is. */
export function usesTable(title: string, scores: UsesScores): string {
  const rows: [string, UsesGroup][] = [["all", scores.pooled], ...SPLITS.map((s): [string, UsesGroup] => [`name shared by ${s.label}`, scores.bySharing[s.label]])];
  const head = ["questions", ...ARMS.flatMap((a) => [`${a} precision`, `${a} recall`])];
  const cells = rows.map(([label, g]) => [label, String(g.questions), ...ARMS.flatMap((a) => [format(g.arms[a].precision), format(g.arms[a].recall)])]);
  const widths = [0, ...head.map((h) => h.length)].map((w, i) => Math.max(w, ...cells.map((c) => c[i]!.length)));
  const line = (c: string[]) => c.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd();
  const legend = ARMS.map((a) => `${a}: ${ARM_LABELS[a]}`).join("; ");
  return [title, legend, line(["", ...head]), ...cells.map(line)].join("\n");
}

const LANGUAGES: ReadonlySet<SourceLanguage> = new Set(["typescript", "tsx", "javascript"]);

/** The graph's nodes as plain data. */
function symbolRows(db: Database): SymbolRow[] {
  const rows = db.query("SELECT id, path, kind, name, parent_id AS parent, named_id AS named, unnamed, start_line AS start, end_line AS end FROM symbols WHERE layer = ?").all(BASE_LAYER) as {
    id: number;
    path: string;
    kind: string;
    name: string;
    parent: number | null;
    named: number | null;
    unnamed: number;
    start: number | null;
    end: number | null;
  }[];
  return rows.map((r) => ({ ...r, unnamed: r.unnamed === 1, start: r.start ?? 0, end: r.end ?? r.start ?? 0 }));
}

/** A `calls` or `instantiates` edge of the graph that reaches a node, with the file it is in and its call state. */
export type EdgeRow = { src: number; dst: number; path: string; callState: string | null };

/**
 * The edges that are calls, from the given files: a call state is set, whatever its value. The graph
 * also keeps a use that is no call as such an edge, with no call state (a function passed as a value,
 * a parent class, a JSX element: CODE_GRAPH.md, "Not a call"); the key holds calls alone, so those
 * are left out.
 */
export function callLinks(edges: readonly EdgeRow[], files: ReadonlySet<string>): { src: number; dst: number }[] {
  return edges.filter((e) => e.callState !== null && files.has(e.path)).map((e) => ({ src: e.src, dst: e.dst }));
}

/**
 * The graph's calls and constructions that reach a node, from the given files: only edges that are
 * calls are read, whatever their resolution, and uses that are no calls are left out (`callLinks`).
 */
function graphLinks(db: Database, files: ReadonlySet<string>): { src: number; dst: number }[] {
  const edges = db
    .query(
      `SELECT e.src_id AS src, e.dst_id AS dst, s.path AS path, e.call_state AS callState FROM edges e JOIN symbols s ON s.id = e.src_id WHERE e.layer = ? AND e.kind IN ('calls', 'instantiates') AND e.dst_id IS NOT NULL`,
    )
    .all(BASE_LAYER) as EdgeRow[];
  return callLinks(edges, files);
}

export type UsesMeasure = { scores: UsesScores; questions: (UsesQuestion & { name: string })[]; rows: SymbolRow[]; keyCalls: number; unmapped: number };

/**
 * Measures one TypeScript or JavaScript repo at `sha`: the graph as tmb builds it by default, by
 * type-based resolution, against the compiler's calls and constructions of a node, rolled up.
 */
export async function measureUses(repoDir: string, sha: string): Promise<UsesMeasure> {
  return withGraph(repoDir, sha, { strategy: "type-based" }, (db) => {
    const note = (layerRow(db, BASE_LAYER)?.strategy_note ?? "")
      .split("; ")
      .find((part) => part.endsWith(NAME_BASED_FALLBACK) && part.split(":")[0]!.split(", ").some((lang) => LANGUAGES.has(lang as SourceLanguage)));
    if (note !== undefined) throw new Error(`type-based resolution was not built: ${note}`);
    const rows = symbolRows(db);
    const rolled = rollUp(rows, TS_CONSTRUCTORS);
    const at = locator(rows, rolled);
    const texts = languageTexts(repoDir, sha, LANGUAGES);
    const read = new Set([...parsedFiles(db)].filter((f) => texts.has(f) && coveredLanguage(f) !== null));

    const rowsOf = new Map<string, SymbolRow[]>();
    for (const r of rows) rowsOf.set(r.path, [...(rowsOf.get(r.path) ?? []), r]);
    const program = compilerProgram(repoDir, sha, commitTexts(repoDir, sha));
    const calls: KeyCall[] = [];
    let unmapped = 0;
    for (const file of read) {
      const checker = program.checkerOf(file);
      for (const call of program.calls(file)) {
        if (call.answer.kind !== "declared" || !declaresANode(call, checker)) continue;
        const callees = new Set<number>();
        for (const d of call.answer.decls) for (const span of d.spans) {
          const id = nodeOfSpan(rowsOf.get(d.file) ?? [], span, call.names);
          if (id !== undefined) callees.add(id);
        }
        if (callees.size === 0) unmapped++;
        else calls.push({ file, line: call.line, callees: [...callees] });
      }
    }
    const key = keyUses(calls, at, rolled);
    const graph = graphUses(graphLinks(db, read), rolled);
    const inScope = rows.filter((r) => texts.has(r.path));
    const questions = usesQuestions({ rows: inScope, rolled, key, graph, texts, at });
    return { scores: scoreUses(questions), questions, rows, keyCalls: calls.length + unmapped, unmapped };
  });
}

/** The TypeScript repos to measure: the one named, or every one of the set; or why the name is no such repo. */
export function usesRepos(name: string | undefined): BenchRepo[] | { error: string } {
  const typescript = BENCH_REPOS.filter((r) => r.language === "typescript");
  if (name === undefined) return typescript;
  const found = typescript.find((r) => r.repo === name);
  return found === undefined ? { error: `no TypeScript repo of the benchmark is named '${name}'; one of ${typescript.map((r) => r.repo).join(", ")}` } : [found];
}

/**
 * Where each repo to measure is, at its pinned commit; a repo that is not there is named with why
 * and the command that fetches it, and is never fetched.
 */
export function usesTargets(repos: readonly BenchRepo[]): { present: { repo: string; folder: string; sha: string }[]; missing: string[] } {
  const present: { repo: string; folder: string; sha: string }[] = [];
  const missing: string[] = [];
  for (const r of repos) {
    const where = locate(r);
    if ("error" in where) {
      missing.push(`${r.repo}: ${where.error}`);
      continue;
    }
    const sha = resolveCommit(where.folder, where.ref);
    if (sha === null) missing.push(`${r.repo}: ${where.folder} has no commit ${where.ref}`);
    else present.push({ repo: r.repo, folder: where.folder, sha });
  }
  return { present, missing };
}

async function main(args: string[]): Promise<number> {
  const repos = usesRepos(args[0]);
  if ("error" in repos) {
    console.error(repos.error);
    return 2;
  }
  const { present, missing } = usesTargets(repos);
  for (const m of missing) console.error(m);
  if (present.length === 0) return 1;
  // The compiler type-based resolution loads: reported when missing, never installed here.
  const tool = findCopy(typescriptCompiler.copy, machinePlaces());
  if ("missing" in tool) {
    console.error(tool.missing);
    return 1;
  }
  for (const r of present) {
    const m = await measureUses(r.folder, r.sha);
    console.log(usesTable(`${r.repo} at ${r.sha.slice(0, 7)}, against the ${GROUND_TRUTH}: ${m.keyCalls} calls in the key, ${m.unmapped} of them to no node`, m.scores));
    console.log("");
  }
  // A repo named and missing fails the run; with none named, the repos present are measured.
  return missing.length > 0 && args[0] !== undefined ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
