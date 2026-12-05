// SQL (CODE_GRAPH.md, "Data sources"): the tables a statement reads and writes, from the SQL parser
// tmb carries (parser.ts), in an .sql file and in a string in code, which the other languages hand
// to sqlInCode. Whatever a statement names as a table is a table, by the last part of its name; a
// name the code does not state resolves to the store alone. Code that runs in the store (a trigger,
// a function, a procedure) is a function node where it is written. A statement of an .sql file the
// parser cannot read gives no edge and is counted; when its head creates such code, the node is
// made from the head alone, with no edge. The write of a statement that creates its table is marked
// on the edge (CREATING_WRITE), so the graph says where a table is defined.
import { type Collector, CREATING_WRITE, type LanguageModule, NODE_LABELS } from '../contract.ts';
import { md5 } from '../kit.ts';
import { readSql, type SqlRef, type SqlRoutine, type SqlStatement } from './parser.ts';

/**
 * The word a language puts in a string where code interpolates a value, so the statement still
 * parses: as a value it is a name like any other, and as a table's name it says the name is not
 * stated.
 */
export const SQL_HOLE = 'tmb_hole_';

/**
 * The first words of the statements that read or write a table, as SQL writes them. A string in
 * code is given to the parser only when it starts with one, in any letter case.
 */
const STATEMENT_STARTS: ReadonlySet<string> = new Set([
  'SELECT',
  'WITH',
  'VALUES',
  'INSERT',
  'REPLACE',
  'UPDATE',
  'DELETE',
  'MERGE',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'COPY',
]);

/** SQL's name as a language, which a node names as its own when SQL is written inside another language's string. */
const SQL_LANGUAGE = 'sql';

/** The kinds of data source SQL reaches: a table by its name, and the store alone when the code states no table's name. */
export const SQL_DATA = { table: 'table', store: 'database' } as const;

/** Whether a string starts like a statement that reads or writes a table. */
export function startsLikeStatement(text: string): boolean {
  const first = /^\s*([A-Za-z]+)\b/.exec(text)?.[1];
  return first !== undefined && STATEMENT_STARTS.has(first.toUpperCase());
}

/** A ref's edge; a creating write stores CREATING_WRITE as the edge's hint. */
function addEdge(out: Collector, src: number, ref: SqlRef, line: number): void {
  const kind = ref.op === 'read' ? 'reads_data' : 'writes_data';
  const hint = ref.op === 'write' && ref.creates === true ? CREATING_WRITE : null;
  if (ref.at.to === 'table') out.dataLink(src, kind, SQL_DATA.table, ref.at.name, line, hint);
  else out.dataLink(src, kind, SQL_DATA.store, '', line, hint);
}

/**
 * Code that runs in the store, written in the statement at `line` to `end`: a function node in
 * `owner`, whose signature says what it is (`trigger name`, `function name`, `procedure name`), keyed
 * by its kind, name and line so overloads of one name are apart. Its body's edges start at it, and a
 * trigger's edge to the table it fires on. No call of another language resolves to it: the store
 * runs a trigger on its table's event, and calls between SQL routines are not read.
 */
function addRoutine(out: Collector, owner: number, routine: SqlRoutine, line: number, end: number, lang?: string): void {
  const id = out.symbol(
    {
      kind: NODE_LABELS.function,
      qualified_name: routine.name,
      signature: `${routine.kind} ${routine.name}`,
      doc: '',
      start_line: line,
      end_line: end,
      body_hash: md5(JSON.stringify(routine)),
      exported: 0,
      parent: owner,
      reach: 'none',
      ...(lang === undefined ? {} : { lang }),
    },
    `${routine.kind}\u0000${routine.name}\u0000${line}`,
  );
  if (routine.on?.to === 'table') out.dataLink(id, 'triggers_on', SQL_DATA.table, routine.on.name, line);
  for (const ref of routine.refs) addEdge(out, id, ref, line);
}

/**
 * One read statement's edges, from `owner`; `lineOf` turns its lines into the file's. `lang` is the
 * language its nodes name as their own: SQL in another language's string, none in an .sql file.
 */
function addStatement(out: Collector, owner: number, statement: SqlStatement, lineOf: (line: number) => number, lang?: string): void {
  const line = lineOf(statement.line);
  const end = lineOf(statement.end);
  for (const ref of statement.refs ?? []) addEdge(out, owner, ref, line);
  for (const routine of statement.routines ?? []) addRoutine(out, owner, routine, line, end, lang);
}

/**
 * The tables of the SQL in a string of code, with edges from `owner`. `text` is the string's value,
 * each interpolated value replaced by SQL_HOLE; `first` and `last` are the lines the string spans
 * in the file. The string does not say its dialect: every dialect is tried, and a statement counts
 * when every dialect that parses it names the same tables. One that does not gives nothing and is
 * not counted, since a string that starts like a statement may be a label.
 */
export function sqlInCode(text: string, owner: number, first: number, last: number, out: Collector): void {
  if (!startsLikeStatement(text)) return;
  const lineOf = (line: number) => Math.min(last, first + line - 1);
  for (const statement of readSql(text, SQL_HOLE)) if (statement.read) addStatement(out, owner, statement, lineOf, SQL_LANGUAGE);
}

/** A string of code as SQL reads it: its value, and the line of the file each line of the value starts on. */
export interface CodeString {
  text: string;
  lineOf: (line: number) => number;
}

/** Whether a statement was read and gives an edge or a node. */
const gives = (statement: SqlStatement): boolean => statement.read && (statement.refs?.length ?? 0) + (statement.routines?.length ?? 0) > 0;

/**
 * Where each statement is in the file: its first line, then its order among the statements that
 * start on that line, so two statements are apart even on one line.
 */
function placed(statements: readonly SqlStatement[], lineOf: (line: number) => number): [number, number][] {
  let line = 0;
  let order = 0;
  return statements.map((s) => {
    const at = lineOf(s.line);
    order = at === line ? order + 1 : 0;
    line = at;
    return [at, order];
  });
}

const atOrBefore = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]);

/**
 * The tables of a string of code whose constants a language filled in, with edges from `owner`, as
 * sqlInCode reads one: `filled` is the string with its constants' values, `holed` the same string
 * with every interpolation SQL_HOLE, each with the file lines its value's lines start on. Each
 * statement of `filled` that gives an edge or a node gives it. A statement of the string as written,
 * one of `holed`, to which no such statement belongs is read from `holed`, as before its constants
 * were read, so a constant that breaks one statement costs no other its edges. A statement of
 * `filled` belongs to the last statement of `holed` placed at or before it, so the statements a hole
 * holds belong to the statement the hole is written in.
 */
export function sqlInFilledCode(filled: CodeString, holed: CodeString, owner: number, out: Collector): void {
  const statementsOf = (s: CodeString): SqlStatement[] => (startsLikeStatement(s.text) ? readSql(s.text, SQL_HOLE) : []);
  const read = statementsOf(filled);
  const written = holed.text === filled.text ? read : statementsOf(holed);
  const writtenAt = placed(written, holed.lineOf);
  const kept = new Set<number>();
  let w = 0;
  for (const [i, at] of placed(read, filled.lineOf).entries()) {
    const statement = read[i]!;
    if (!gives(statement)) continue;
    addStatement(out, owner, statement, filled.lineOf, SQL_LANGUAGE);
    while (w + 1 < writtenAt.length && atOrBefore(writtenAt[w + 1]!, at)) w++;
    kept.add(w);
  }
  written.forEach((statement, i) => {
    if (statement.read && !kept.has(i)) addStatement(out, owner, statement, holed.lineOf, SQL_LANGUAGE);
  });
}

export const sql: LanguageModule = {
  name: SQL_LANGUAGE,
  linguist: ['SQL'],
  endings: ['.sql'],
  // Linguist's names for the dialects of Postgres, SQL Server, Oracle and DB2, which its rules tell apart in an `.sql` file.
  dialects: ['PLpgSQL', 'TSQL', 'PLSQL', 'SQLPL'],
  comment: 'hash',
  extract: (file, out) => {
    for (const statement of readSql(file.src, '')) {
      if (statement.read) addStatement(out, file.module, statement, (line) => line);
      else {
        out.statementsNotRead++;
        // Only in an .sql file: a string of code that merely starts with CREATE may be a label.
        if (statement.head !== undefined) addRoutine(out, file.module, statement.head, statement.line, statement.end);
      }
    }
  },
};
