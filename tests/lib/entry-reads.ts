// Where a source file's SQL reads an entry of the log, and whether that read is safe: some values are packed, so SQL sees a mark in their
// place. A read is safe only in the one form this knows; every other form counts as unsafe, so a new one fails until somebody looks at it.
import ts from "typescript5";

export type EntryRead =
  /** One field by its name: `json_extract(data, '$.state')`. `field` is a name, or `${NAME}` for a constant's value. */
  | { form: "field"; field: string; sql: string }
  /** Only whether an entry has the field: `json_type(data, '$.body') IS NOT NULL`. Packing keeps the answer, as the mark holds the field's place. */
  | { form: "presence"; field: string; sql: string }
  /** Any other read of `data`. */
  | { form: "data"; sql: string }
  /** Every column of the log, or of a table this cannot tell. */
  | { form: "whole"; sql: string };

const FIELD_NAME = String.raw`([A-Za-z_]\w*|\$\{\w+\})`;
const COLUMN = String.raw`(?:\w+\.|\$\{\w+\}\.)?data\b`;
/** One function, one column and one path, which starts with a plain name and holds no quote, or `->` with such a name. */
const SAFE = new RegExp(String.raw`\bjson_(?:extract|type)\(\s*${COLUMN}\s*,\s*'\$\.${FIELD_NAME}(?:[.[][^'"]*)?'\s*\)|(?<![\w.])${COLUMN}\s*->>?\s*'(?:\$\.)?${FIELD_NAME}'`, "g");
/** `json_type` of one field by its plain name, compared with NULL alone. A path into the field is no such read: a mark has nothing inside it. */
const PRESENCE = new RegExp(String.raw`\bjson_type\(\s*${COLUMN}\s*,\s*'\$\.([A-Za-z_]\w*)'\s*\)\s+IS\s+(?:NOT\s+)?NULL\b`, "g");
/** `data` as a column: with a table before it, or as an argument, a selected column or an operand. */
const QUALIFIED = /(?:\b\w+|\$\{\w+\})\.["`[]?data\b(?!\()/;
const BARE = /(?<![\w.$:@/-])["`[]?data\b(?![\w(:/-])/;
/** SQL or a part of it, by the capitals it is written in here; a whole SELECT in any case. */
const isSql = (text: string): boolean => /\b(?:SELECT|FROM|JOIN|WHERE|UPDATE|INSERT|json_\w+\()/.test(text) || /^\s*select\s[\s\S]*\sfrom\s/i.test(text);
const READS_BARE = /\bjson_\w+\(\s*["`[]?data\b|(?<![\w.$:@/-])["`[]?data["`\]]?\s*(?:->|\|\||=|<>|!=|(?:NOT\s+)?(?:LIKE|GLOB|REGEXP|MATCH|IN|IS|BETWEEN)\b)/;
/** The write of an entry, whose column list is no read. */
const WRITTEN_COLUMNS = /\bINSERT INTO events \([^)]*\)/g;

/** The texts of a source file's strings, each `${...}` of a template as it is written. */
function stringsOf(source: string): string[] {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const strings: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.push(node.text);
    // A string inside a `${...}` is visited on its own too.
    else if (ts.isTemplateExpression(node)) strings.push([node.head.text, ...node.templateSpans.map(({ expression, literal }) => `\${${expression.getText(file)}}${literal.text}`)].join(""));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return strings;
}

/** The SELECT whose columns `rest` begins with: those columns as written, and what follows them with its parentheses emptied. */
function selectIn(rest: string): { columns: string; from: string } {
  let depth = 0;
  let own = "";
  let columns: string | undefined;
  for (const [at, char] of [...rest].entries()) {
    if (char === ")") depth--;
    if (depth < 0) break;
    if (depth === 0) {
      own += char;
      if (columns === undefined && /\bFROM$/i.test(own)) columns = [...rest].slice(0, at).join("");
      if (/(?:\b(?:UNION|INTERSECT|EXCEPT)|;)$/i.test(own)) break;
    }
    if (char === "(") depth++;
  }
  return { columns: columns ?? rest, from: columns === undefined ? "" : own.slice(own.search(/\bFROM\b/i)) };
}

/** Whether this SQL selects `*` from the log or from a table it does not name, or a `${...}` from the log. */
function takesWholeEntries(sql: string): boolean {
  if (!isSql(sql)) return false;
  const aliases = new Set(["e", "events", ...[...sql.matchAll(/\bevents\s+(?:AS\s+)?(\w+)/gi)].map((match) => match[1]!)]);
  if ([...sql.matchAll(/\b(\w+)\.\*/g)].some((match) => aliases.has(match[1]!))) return true;
  return [...sql.matchAll(/\bSELECT\b/gi)].some((match) => {
    const { columns, from } = selectIn(sql.slice(match.index + match[0].length));
    const fromLog = /\bevents\b/i.test(from);
    if (/(?:^\s*(?:DISTINCT\s|ALL\s)?|,)\s*\*/i.test(columns) && (fromLog || from === "" || /\b(?:FROM|JOIN)\s+["`[]?\$\{/i.test(from))) return true;
    return fromLog && columns.includes("${");
  });
}

/** Every read of an entry's `data`, or of a whole entry, in a source file's SQL. */
export function entryReadsIn(source: string): EntryRead[] {
  return stringsOf(source).flatMap((sql): EntryRead[] => {
    const present = [...sql.matchAll(PRESENCE)].map((match): EntryRead => ({ form: "presence", field: match[1]!, sql }));
    const others = sql.replace(PRESENCE, "");
    const fields = [...present, ...[...others.matchAll(SAFE)].map((match): EntryRead => ({ form: "field", field: (match[1] ?? match[2])!, sql }))];
    const rest = others.replace(SAFE, "").replace(WRITTEN_COLUMNS, "");
    const readsData = (isSql(sql) || fields.length > 0 ? QUALIFIED.test(rest) : /\b(?:e|events)\.data\b/.test(rest)) || (/\bevents\b/.test(rest) && isSql(rest) && BARE.test(rest)) || READS_BARE.test(rest);
    return [...fields, ...(readsData ? [{ form: "data", sql } as const] : []), ...(takesWholeEntries(rest) ? [{ form: "whole", sql } as const] : [])];
  });
}
