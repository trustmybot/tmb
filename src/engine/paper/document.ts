// The document parser: a paper's Markdown source in, its document graph out, read by line with no
// reading of meaning. Fenced code and HTML comments are not prose; a comment of the form
// <!-- claim: id, id --> is a claim tag on the sentence it ends. Every node keeps its 1-based line.
import { type CrossReferenceKind, type NumberFormat, scanInline, splitSentences } from "./inline.ts";

export type SentenceKind = "prose" | "heading" | "caption" | "table" | "reference";

/** The sentence kinds that are the paper's own words: every one but a reference entry. */
export const TEXT_KINDS: readonly SentenceKind[] = ["prose", "heading", "caption", "table"];

export type Section = { level: number; title: string; line: number };
/** A sentence, in the section at index `section` of the sections, or null before the first heading. */
export type Sentence = { text: string; line: number; section: number | null; kind: SentenceKind; claims: string[] };
export type Table = { line: number; endLine: number; rows: string[][] };
export type Figure = { line: number; alt: string; src: string };
export type Caption = { kind: "table" | "figure"; number: number; line: number; text: string };
/** A reference list entry; `key` is its citation key when the paper is LaTeX. */
export type Reference = { number: number; line: number; text: string; key?: string };
/** A citation, in the sentence at index `sentence`, null when no sentence holds it; `keys` are the keys a LaTeX \cite names. */
export type Citation = { line: number; text: string; numbers: number[]; sentence: number | null; keys?: string[] };
/** A cross-reference in prose to a table, figure or section, in the sentence at index `sentence`. */
export type CrossReference = { kind: CrossReferenceKind; target: string; line: number; text: string; sentence: number | null };
/** A number as written, with its value and format; `sentence` is the index of the sentence holding it, null when no sentence holds it. */
export type PaperNumber = { text: string; value: number; format: NumberFormat; inInterval: boolean; line: number; sentence: number | null };
/** A claim tag naming `id`, on the sentence at index `sentence`; `at` is where it sits in the sentence's text, its length when it follows the sentence. */
export type ClaimTag = { id: string; line: number; sentence: number; at: number };

/** Lines `from` to `to` of a LaTeX paper's document graph are lines `from - offset` to `to - offset` of `file`. */
export type SourceFile = { file: string; from: number; to: number; offset: number };
/** An \input or \include not read: its file is not in the repo at the commit, or includes itself through `chain`. */
export type LatexInclude = { file: string; line: number; problem: "missing" | "cycle"; chain: string[] };
/** A LaTeX macro or environment the reader has no rule for, kept out of every sentence, with the line of each use. */
export type LatexUnread = { name: string; lines: number[] };
/**
 * What a LaTeX paper's reading adds: the included files and the .bib files read with their lines, the includes
 * not read, the constructs not read, and whether a bibliography the paper names is missing, so its keys go unchecked.
 */
export type LatexSource = { files: SourceFile[]; read: string[]; includes: LatexInclude[]; unread: LatexUnread[]; bibliographyMissing: boolean };

export type DocumentGraph = {
  sections: Section[];
  sentences: Sentence[];
  tables: Table[];
  figures: Figure[];
  captions: Caption[];
  references: Reference[];
  citations: Citation[];
  crossReferences: CrossReference[];
  numbers: PaperNumber[];
  claimTags: ClaimTag[];
  /** Present when the paper was read from LaTeX. */
  latex?: LatexSource;
};

/** Why the source gives no document graph, and the line the problem starts at. */
export type ParseFailure = { line: number; reason: string };
export type ParseResult = { ok: true; document: DocumentGraph } | { ok: false; error: ParseFailure };

type PendingTag = { ids: string[]; line: number; column: number };
type SourceLine = { text: string; code: boolean; tags: PendingTag[] };
type Block = { kind: SentenceKind; lines: { line: number; text: string; tags: PendingTag[] }[]; reference: Reference | null };

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const COMMENT_OPEN = "<!--";
const COMMENT_CLOSE = "-->";
const CLAIM_TAG = /^<!--\s*claim:([\s\S]*?)-->$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
/** The start of a Markdown table row. */
export const TABLE_ROW = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/;
const IMAGE_LINE = /^\s*!\[([^\]]*)\]\(([^)\s]*)[^)]*\)\s*$/;
const CAPTION = /^\s*\*\*(Table|Figure)\s+(\d+)\.\*\*/;
const REFERENCE_ENTRY = /^\s*(?:\[(\d+)\]|(\d+)\.)\s+/;
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/;
const QUOTE_MARKER = /^\s*>\s?/;
const SECTION_NUMBER = /^\s*(?:\d+(?:\.\d+)*\.?)\s+/;
const REFERENCES_TITLE = /^references$/i;

function blankPrefix(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  return match ? " ".repeat(match[0].length) + text.slice(match[0].length) : text;
}

/** Each line with its comments blanked and its claim tags taken out, and whether it is fenced code. */
function readLines(source: string): { ok: true; lines: SourceLine[] } | { ok: false; error: ParseFailure } {
  const lines: SourceLine[] = [];
  let fence: { marker: string; line: number } | null = null;
  let comment: { line: number } | null = null;
  const raw = source.split(/\r?\n/);
  for (const [index, line] of raw.entries()) {
    const number = index + 1;
    if (fence) {
      if (line.trim().startsWith(fence.marker) && line.trim().replace(/[`~]/g, "") === "") fence = null;
      lines.push({ text: "", code: true, tags: [] });
      continue;
    }
    if (!comment) {
      const opens = FENCE.exec(line);
      if (opens) {
        fence = { marker: opens[1]!, line: number };
        lines.push({ text: "", code: true, tags: [] });
        continue;
      }
    }
    let text = "";
    const tags: PendingTag[] = [];
    let at = 0;
    while (at < line.length) {
      if (comment) {
        const close = line.indexOf(COMMENT_CLOSE, at);
        if (close < 0) {
          text += " ".repeat(line.length - at);
          at = line.length;
          break;
        }
        text += " ".repeat(close + COMMENT_CLOSE.length - at);
        at = close + COMMENT_CLOSE.length;
        comment = null;
        continue;
      }
      const open = line.indexOf(COMMENT_OPEN, at);
      if (open < 0) {
        text += line.slice(at);
        break;
      }
      text += line.slice(at, open);
      const close = line.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
      if (close < 0) {
        comment = { line: number };
        text += " ".repeat(line.length - open);
        at = line.length;
        break;
      }
      const whole = line.slice(open, close + COMMENT_CLOSE.length);
      const tag = CLAIM_TAG.exec(whole);
      if (tag) {
        const ids = tag[1]!.split(",").map((id) => id.trim());
        if (ids.some((id) => id === "")) return { ok: false, error: { line: number, reason: `the claim tag ${JSON.stringify(whole)} has an empty id: write <!-- claim: <id> -->, ids comma-separated` } };
        tags.push({ ids, line: number, column: open });
      }
      text += " ".repeat(whole.length);
      at = close + COMMENT_CLOSE.length;
    }
    lines.push({ text, code: false, tags });
  }
  if (fence) return { ok: false, error: { line: fence.line, reason: `the code fence ${fence.marker} opened at line ${fence.line} is never closed: close it with ${fence.marker}` } };
  if (comment) return { ok: false, error: { line: comment.line, reason: `the HTML comment opened at line ${comment.line} is never closed: close it with -->` } };
  return { ok: true, lines };
}

function cellsOf(row: string): string[] {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

/** Parses a paper's Markdown source into its document graph, or says why it cannot. */
export function parseDocument(source: string): ParseResult {
  const read = readLines(source);
  if (!read.ok) return read;
  const document: DocumentGraph = { sections: [], sentences: [], tables: [], figures: [], captions: [], references: [], citations: [], crossReferences: [], numbers: [], claimTags: [] };
  let section: number | null = null;
  let referencesLevel: number | null = null;
  let block: Block | null = null;
  let table: Table | null = null;

  const tagLastSentence = (tags: PendingTag[]): ParseFailure | null => {
    for (const tag of tags) {
      const sentence = document.sentences.length - 1;
      if (sentence < 0) return { line: tag.line, reason: `the claim tag at line ${tag.line} follows no sentence: put it at the end of the sentence it tags` };
      for (const id of tag.ids) {
        document.claimTags.push({ id, line: tag.line, sentence, at: document.sentences[sentence]!.text.length });
        document.sentences[sentence]!.claims.push(id);
      }
    }
    return null;
  };

  const flush = (): ParseFailure | null => {
    const current = block;
    block = null;
    if (!current) return null;
    let joined = "";
    const starts: number[] = [];
    const tags: { offset: number; tag: PendingTag }[] = [];
    for (const piece of current.lines) {
      starts.push(joined.length);
      for (const tag of piece.tags) tags.push({ offset: joined.length + tag.column, tag });
      joined += `${piece.text}\n`;
    }
    const lineAt = (offset: number) => {
      let index = 0;
      while (index + 1 < starts.length && starts[index + 1]! <= offset) index++;
      return current.lines[index]!.line;
    };
    if (current.reference) current.reference.text = joined.replace(/\s+/g, " ").trim();
    const inline = scanInline(joined, current.kind !== "reference");
    const firstSentence = document.sentences.length;
    const sentences = splitSentences(joined);
    for (const sentence of sentences) document.sentences.push({ text: sentence.text, line: lineAt(sentence.start), section, kind: current.kind, claims: [] });
    const sentenceAt = (offset: number) => {
      const found = sentences.findLastIndex((sentence) => sentence.start <= offset);
      return found < 0 ? null : firstSentence + found;
    };
    for (const citation of inline.citations) document.citations.push({ line: lineAt(citation.offset), text: citation.text, numbers: citation.numbers, sentence: sentenceAt(citation.offset) });
    for (const reference of inline.crossReferences) {
      document.crossReferences.push({ kind: reference.kind, target: reference.target, line: lineAt(reference.offset), text: reference.text, sentence: sentenceAt(reference.offset) });
    }
    for (const number of inline.numbers) {
      document.numbers.push({ text: number.text, value: number.value, format: number.format, inInterval: number.inInterval, line: lineAt(number.offset), sentence: sentenceAt(number.offset) });
    }
    for (const { offset, tag } of tags) {
      const sentence = sentences.findLastIndex((held) => held.start < offset);
      if (sentence < 0) {
        const failure = tagLastSentence([tag]);
        if (failure) return failure;
        continue;
      }
      const held = sentences[sentence]!;
      const at = Math.min(joined.slice(held.start, offset).replace(/\s+/g, " ").length, held.text.length);
      for (const id of tag.ids) {
        document.claimTags.push({ id, line: tag.line, sentence: firstSentence + sentence, at });
        document.sentences[firstSentence + sentence]!.claims.push(id);
      }
    }
    return null;
  };

  const open = (kind: SentenceKind, line: number, text: string, tags: PendingTag[], reference: Reference | null = null): ParseFailure | null => {
    const failure = flush();
    block = { kind, lines: [{ line, text, tags }], reference };
    return failure;
  };

  for (const [index, source] of read.lines.entries()) {
    const line = index + 1;
    const { text, tags } = source;
    let failure: ParseFailure | null = null;
    if (!TABLE_ROW.test(text) || source.code) table = null;
    const heading = source.code ? null : HEADING.exec(text);
    const inReferences = referencesLevel !== null;
    if (source.code || text.trim() === "") {
      failure = flush() ?? tagLastSentence(tags);
    } else if (heading) {
      const level = heading[1]!.length;
      const title = heading[2]!.trim();
      document.sections.push({ level, title, line });
      section = document.sections.length - 1;
      if (referencesLevel !== null && level <= referencesLevel) referencesLevel = null;
      if (REFERENCES_TITLE.test(title.replace(SECTION_NUMBER, ""))) referencesLevel = level;
      const titleStart = text.length - text.trimStart().length + heading[1]!.length;
      failure = open("heading", line, " ".repeat(titleStart) + blankPrefix(text.slice(titleStart), SECTION_NUMBER), tags) ?? flush();
    } else if (TABLE_ROW.test(text)) {
      failure = flush();
      if (!table) {
        table = { line, endLine: line, rows: [] };
        document.tables.push(table);
      }
      table.endLine = line;
      if (!TABLE_SEPARATOR.test(text)) {
        table.rows.push(cellsOf(text));
        failure ??= open("table", line, text, tags) ?? flush();
      } else failure ??= tagLastSentence(tags);
    } else if (IMAGE_LINE.test(text)) {
      const image = IMAGE_LINE.exec(text)!;
      document.figures.push({ line, alt: image[1]!, src: image[2]! });
      failure = flush() ?? tagLastSentence(tags);
    } else if (CAPTION.test(text)) {
      const caption = CAPTION.exec(text)!;
      document.captions.push({ kind: caption[1]!.toLowerCase() as "table" | "figure", number: Number(caption[2]), line, text: text.trim() });
      failure = open(inReferences ? "reference" : "caption", line, blankPrefix(text, CAPTION), tags);
    } else if (inReferences && REFERENCE_ENTRY.test(text)) {
      const entry = REFERENCE_ENTRY.exec(text)!;
      const reference: Reference = { number: Number(entry[1] ?? entry[2]), line, text: "" };
      document.references.push(reference);
      failure = open("reference", line, blankPrefix(text, REFERENCE_ENTRY), tags, reference);
    } else if (LIST_MARKER.test(text)) {
      failure = open(inReferences ? "reference" : "prose", line, blankPrefix(text, LIST_MARKER), tags);
    } else {
      const unquoted = blankPrefix(text, QUOTE_MARKER);
      if (block) (block as Block).lines.push({ line, text: unquoted, tags });
      else failure = open(inReferences ? "reference" : "prose", line, unquoted, tags);
    }
    if (failure) return { ok: false, error: failure };
  }
  const failure = flush();
  if (failure) return { ok: false, error: failure };
  return { ok: true, document };
}
