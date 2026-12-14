// A data pointer resolves (PAPER_REVIEW.md section 10.7), the doc review's dead-path check one level
// down: each file an evidence query names, each CSV column it names (its column and every where key)
// and each JSON path, and each path into a file the paper writes as code (`file`, `file:key`,
// `file#key`, a key in the code span right after the file's, or \texttt{...}), must exist at the commit.
// A `<name>` segment of a key matches any one key. The caller reads the files: this module only says
// which repo paths it needs and judges what it is given.
import { type CsvTable, readCsv } from "./csv.ts";
import type { DocumentGraph, SentenceKind } from "./document.ts";
import { queryOf } from "./evidence.ts";
import { Defects, type Finding, findingOf } from "./findings.ts";
import type { ClaimRegistry } from "./registry.ts";

/** A file at the commit as the caller read it: its text, its absence, or why it was not read, such as being binary or too large. */
export type DataFileRead = { status: "read"; text: string } | { status: "missing" } | { status: "unread"; reason: string };

/** A path the paper writes as code: the file as written, its key or null, and its line. */
type Pointer = { written: string; file: string; key: string | null; line: number };

const POINTER_KINDS: readonly SentenceKind[] = ["prose", "table", "caption"];
const CODE = /(`+)([^`]+?)\1|\\texttt\{((?:[^{}\\]|\\.)*)\}/g;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const PATH_WITH_KEY = /^([\w.\/<>-]*?[\w-]\.([A-Za-z][A-Za-z0-9]{0,7}))(?:[:#]([^\s]+))?$/;
const KEY_SHAPED = /^[\w<>.-]+$/;
const JOINING_WORDS = /^[\s,:]*(?:(?:and|at|under|with|in|its|the|key|path|column|field)[\s,:]+)*$/i;
const KEYED_EXTENSIONS = ["csv", "json"];
const FILE_EXTENSIONS = new Set([...KEYED_EXTENSIONS, "tsv", "jsonl", "ndjson", "yaml", "yml", "toml", "txt", "md", "py", "r", "ipynb", "ts", "js", "sh", "tex", "bib", "parquet", "xlsx", "pdf", "png", "svg", "jpg", "html", "xml", "sql", "db", "sqlite"]);

const extensionOf = (file: string) => file.slice(file.lastIndexOf(".") + 1).toLowerCase();

/** `relative` joined to `folder` with . and .. resolved, or null when it leaves the repo. */
export function joined(folder: string, relative: string): string | null {
  const parts: string[] = [];
  for (const segment of [...folder.split("/"), ...relative.split("/")]) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join("/");
}

export const folderOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

function asPath(span: string): { file: string; key: string | null } | null {
  const text = span.trim().replace(/\\([_#&%$])/g, "$1");
  if (text === "" || /\s/.test(text) || URL_SCHEME.test(text) || text.startsWith("/") || text.startsWith("~")) return null;
  const match = PATH_WITH_KEY.exec(text);
  if (!match) return null;
  const [, file, extension] = match;
  if (!file!.includes("/") && !FILE_EXTENSIONS.has(extension!.toLowerCase())) return null;
  return { file: file!, key: match[3] ?? null };
}

/** Every path the paper's prose, tables and captions write as code. */
function pointersIn(document: DocumentGraph): Pointer[] {
  const pointers: Pointer[] = [];
  for (const sentence of document.sentences) {
    if (!POINTER_KINDS.includes(sentence.kind)) continue;
    const spans = [...sentence.text.matchAll(CODE)].map((match) => ({ text: match[2] ?? match[3]!, start: match.index, end: match.index + match[0].length }));
    for (const [index, span] of spans.entries()) {
      const path = asPath(span.text);
      if (path === null) continue;
      let key = path.key;
      const next = spans[index + 1];
      if (key === null && next && KEYED_EXTENSIONS.includes(extensionOf(path.file)) && JOINING_WORDS.test(sentence.text.slice(span.end, next.start)) && KEY_SHAPED.test(next.text) && asPath(next.text) === null) key = next.text;
      pointers.push({ written: key === null ? path.file : `${path.file}:${key}`, file: path.file, key, line: sentence.line });
    }
  }
  return pointers;
}

/** The repo paths a pointer may name: from the repo's top first, then from the paper's folder. */
function candidatesOf(paper: string, file: string): string[] {
  return [...new Set([joined("", file), joined(folderOf(paper), file)].filter((held): held is string => held !== null))];
}

type EvidenceFile = { id: string; file: string; repoPath: string | null; columns: string[]; path: string | null };

function evidenceFiles(paper: string, registry: ClaimRegistry): EvidenceFile[] {
  return registry.evidence.flatMap((entry): EvidenceFile[] => {
    if (entry.query === undefined) return [];
    const parsed = queryOf(entry.query);
    if (!parsed.ok) return [];
    const query = parsed.query;
    const repoPath = joined(folderOf(paper), query.file);
    if ("path" in query) return [{ id: entry.id, file: query.file, repoPath, columns: [], path: query.path }];
    return [{ id: entry.id, file: query.file, repoPath, columns: [...Object.keys(query.where), ...(query.column === undefined ? [] : [query.column])], path: null }];
  });
}

/** The repo paths whose contents deadDataKeys needs, sorted. */
export function pointedPaths(paper: string, registry: ClaimRegistry, document: DocumentGraph): string[] {
  const paths = new Set<string>();
  for (const entry of evidenceFiles(paper, registry)) if (entry.repoPath !== null) paths.add(entry.repoPath);
  for (const pointer of pointersIn(document)) for (const candidate of candidatesOf(paper, pointer.file)) paths.add(candidate);
  return [...paths].sort();
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Why the dotted `path` reaches nothing in `document`, or null when some branch reaches a value; `<name>` matches any one key or item. */
function jsonPathError(document: unknown, path: string): string | null {
  const segments = path.split(".");
  let nodes: unknown[] = [document];
  for (const [depth, segment] of segments.entries()) {
    const any = /^<[^<>]+>$/.test(segment);
    const next = nodes.flatMap((node) => {
      if (Array.isArray(node)) return any ? node : /^\d+$/.test(segment) && Number(segment) < node.length ? [node[Number(segment)]] : [];
      if (!isObject(node)) return [];
      return any ? Object.values(node) : Object.hasOwn(node, segment) ? [node[segment]] : [];
    });
    if (next.length === 0) return `${depth === 0 ? "the top level" : segments.slice(0, depth).join(".")} has no ${any ? "key" : JSON.stringify(segment)}`;
    nodes = next;
  }
  return null;
}

type Parsed = { ok: true; table: CsvTable | null; json: unknown } | { ok: false; reason: string };

/** What a file at a repo path holds for a key: its parsed contents, or why its keys cannot be read. */
function parsedOf(read: DataFileRead, file: string): Parsed {
  if (read.status === "missing") return { ok: false, reason: `${file} is missing at the commit` };
  if (read.status === "unread") return { ok: false, reason: `${file} is not read: ${read.reason}` };
  if (extensionOf(file) === "json") {
    try {
      return { ok: true, table: null, json: JSON.parse(read.text) };
    } catch (error) {
      return { ok: false, reason: `${file} is not valid JSON: ${(error as Error).message}` };
    }
  }
  const csv = readCsv(read.text);
  return csv.ok ? { ok: true, table: csv.table, json: null } : { ok: false, reason: `${file} is not valid CSV: ${csv.reason}` };
}

/** Why `columns` or `path` do not resolve in `parsed`, or null when they do. */
function keyError(parsed: Parsed, file: string, columns: readonly string[], path: string | null): string | null {
  if (!parsed.ok) return parsed.reason;
  if (path !== null) {
    const error = jsonPathError(parsed.json, path);
    return error === null ? null : `the path ${path} in ${file} resolves to nothing: ${error}`;
  }
  const absent = columns.filter((column) => !parsed.table!.header.includes(column));
  if (absent.length === 0) return null;
  return `${file} has no column ${absent.map((column) => JSON.stringify(column)).join(", ")}; its columns are ${parsed.table!.header.join(", ")}`;
}

/**
 * One structural dead_data_key finding per evidence entry whose file, columns or JSON path do not exist
 * at the commit, used by a claim or not, and one per path the paper writes as code that does not; a file
 * not read is named so in the detail when a key needs it. `files` holds what pointedPaths asked for.
 */
export function deadDataKeys(paper: string, registry: ClaimRegistry, document: DocumentGraph, files: ReadonlyMap<string, DataFileRead>): Finding[] {
  const defects = new Defects();
  const readAt = (repoPath: string): DataFileRead => files.get(repoPath) ?? { status: "missing" };
  for (const entry of evidenceFiles(paper, registry)) {
    const read: DataFileRead = entry.repoPath === null ? { status: "missing" } : readAt(entry.repoPath);
    if (read.status === "unread" && entry.columns.length === 0 && entry.path === null) continue;
    const error = keyError(parsedOf(read, entry.file), entry.file, entry.columns, entry.path);
    if (error !== null) defects.add("dead_data_key", entry.id, `the evidence ${entry.id} names a key that does not resolve: ${error}`);
  }
  for (const pointer of pointersIn(document)) {
    const candidates = candidatesOf(paper, pointer.file);
    if (candidates.length === 0) continue;
    const repoPath = candidates.find((candidate) => readAt(candidate).status !== "missing");
    if (repoPath === undefined) {
      defects.add("dead_data_key", pointer.written, `the paper points at ${pointer.file}, which is missing at the commit, from the repo's top or from the paper's folder`, [pointer.line]);
      continue;
    }
    if (pointer.key === null || !KEYED_EXTENSIONS.includes(extensionOf(pointer.file))) continue;
    const json = extensionOf(pointer.file) === "json";
    const error = keyError(parsedOf(readAt(repoPath), pointer.file), pointer.file, json ? [] : [pointer.key], json ? pointer.key : null);
    if (error !== null) defects.add("dead_data_key", pointer.written, `the paper points at ${pointer.written}, which does not resolve: ${error}`, [pointer.line]);
  }
  return defects.all().map(findingOf);
}
