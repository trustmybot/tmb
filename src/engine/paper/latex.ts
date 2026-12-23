// The LaTeX reader: a paper's .tex source, its includes and its .bib files in, the same document graph
// as the Markdown reader's out, so every later layer runs unchanged. It reads the subset papers use and
// no more: a macro or environment it has no rule for is kept out of every sentence and listed by name,
// never guessed at. Text macros give their text, inline math stays as written, display math is no
// sentence, and \ref and \cite give the text LaTeX would print, kept out of the numbers.
import type { Caption, DocumentGraph, LatexUnread, ParseFailure, ParseResult, Reference, SentenceKind, SourceFile } from "./document.ts";
import { type CrossReferenceKind, scanInline, splitSentences } from "./inline.ts";
import { bibKeys, isTagMarker, type LatexFileReader, latexPathOf, type LatexStream, readLatexStream, readOnce, TAG_BASE } from "./latex-source.ts";

type Range = { start: number; end: number; next: number };
type Target = { kind: CrossReferenceKind; target: string };
type Marked = { at: number; length: number };
type Block = {
  kind: SentenceKind;
  chars: string[];
  lines: number[];
  cites: (Marked & { keys: string[] })[];
  refs: (Marked & Target)[];
  reference: Reference | null;
};
type Float = { kind: "table" | "figure"; number: number | null };
type Definition = { body: { start: number; end: number } | null };
type Bibliography = { keys: Map<string, number> | null; missing: boolean };

const SECTION_LEVELS: Readonly<Record<string, number>> = { title: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 };
const NUMBERED_LEVELS = 4;
const TEXT_MACROS = new Set([
  "emph", "textbf", "textit", "textsl", "textsc", "textrm", "textsf", "textup", "textmd", "textnormal", "underline", "uline", "mbox", "text", "textsuperscript", "textsubscript", "num",
]);
const CODE_MACROS = new Set(["texttt", "code", "path", "url", "nolinkurl"]);
const DROPPED_ONE = new Set(["vspace", "hspace", "bibliographystyle", "bibliography", "pagestyle", "thispagestyle", "author", "date", "thanks", "cline", "phantom", "hphantom", "vphantom", "usepackage", "documentclass", "RequirePackage", "addbibresource"]);
const OPTIONAL_ONLY = new Set(["footnotemark", "printbibliography"]);
const DROPPED_TWO = new Set(["setlength", "setcounter", "addtocounter", "addtolength"]);
const IGNORED = new Set([
  "centering", "raggedright", "raggedleft", "noindent", "indent", "maketitle", "tableofcontents", "listoffigures", "listoftables", "clearpage", "cleardoublepage", "newpage", "pagebreak",
  "nopagebreak", "smallskip", "medskip", "bigskip", "vfill", "hfill", "tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE", "huge", "Huge", "bfseries",
  "itshape", "ttfamily", "rmfamily", "sffamily", "mdseries", "upshape", "slshape", "scshape", "em", "bf", "it", "rm", "tt", "sc", "sl", "sf", "protect", "relax", "hline", "toprule", "midrule",
  "bottomrule", "nonumber", "notag", "frenchspacing", "sloppy", "and", "null", "strut", "hfil", "vfil",
]);
const SYMBOLS: Readonly<Record<string, string>> = {
  LaTeX: "LaTeX", TeX: "TeX", ldots: "…", dots: "…", textellipsis: "…", textendash: "–", textemdash: "—", textasciitilde: "~", textbackslash: "\\", S: "§", P: "¶", textbar: "|",
  textless: "<", textgreater: ">", times: "×", percent: "%", newline: " ", linebreak: " ", quad: " ", qquad: " ", enspace: " ", textquoteleft: "'", textquoteright: "'", textquotedblleft: '"', textquotedblright: '"',
};
const ESCAPED: Readonly<Record<string, string>> = { "%": "%", "&": "&", $: "$", "#": "#", _: "_", "{": "{", "}": "}", " ": " ", ",": " ", ";": " ", ":": " ", "!": "", "-": "", "/": "", "@": "" };
const ACCENTS = new Set(["'", '"', "^", "`", "~", "=", ".", "c", "v", "u", "H", "k", "r"]);
const CITE_MACROS = new Set([
  "cite", "citep", "citet", "citealp", "citealt", "citeauthor", "citeyear", "citeyearpar", "parencite", "textcite", "autocite", "footcite", "smartcite", "supercite", "Cite", "Citep", "Citet", "Parencite", "Textcite", "Autocite", "nocite",
]);
const REF_MACROS = new Set(["ref", "autoref", "cref", "Cref", "eqref"]);
const REF_NAMES: Readonly<Record<CrossReferenceKind, string>> = { table: "Table", figure: "Figure", section: "Section", equation: "Equation", label: "" };
const BLOCK_ENVIRONMENTS = new Set(["center", "flushleft", "flushright", "quote", "quotation", "itemize", "enumerate", "description", "minipage", "verse"]);
const FLOATS: Readonly<Record<string, "table" | "figure">> = { table: "table", "table*": "table", figure: "figure", "figure*": "figure" };
const TABULARS = new Set(["tabular", "tabular*", "tabularx"]);
const DISPLAY_MATH = new Set(["equation", "align", "gather", "multline", "eqnarray", "flalign", "alignat", "displaymath"]);
const MULTI_ROW_MATH = new Set(["align", "gather", "eqnarray", "flalign", "alignat"]);
const DEFINITIONS = new Set(["newcommand", "renewcommand", "providecommand", "def"]);
const MAX_EXPANSION_DEPTH = 16;
/** The macro expansions one read of a paper makes at most, so a macro that grows as it expands stops. */
const MAX_EXPANSIONS = 100_000;
const LETTER = /[A-Za-z@]/;

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** The reader over one stream; run twice, the first run giving the labels the second resolves. */
class LatexReader {
  readonly document: DocumentGraph = { sections: [], sentences: [], tables: [], figures: [], captions: [], references: [], citations: [], crossReferences: [], numbers: [], claimTags: [] };
  readonly defined = new Map<string, Target>();
  readonly unread = new Map<string, number[]>();
  readonly cited: string[] = [];
  failure: ParseFailure | null = null;
  private readonly text: string;
  private readonly definitions = new Map<string, Definition>();
  private readonly usedTags = new Set<number>();
  private section: number | null = null;
  private block: Block | null = null;
  private footnotes: Block[] = [];
  private float: Float | null = null;
  private sectionTarget: Target = { kind: "section", target: "" };
  private readonly sectionCounters: number[] = [];
  private appendix = false;
  private readonly floatCounts = { table: 0, figure: 0 };
  private equations = 0;
  private inBibliography = false;
  private lineOverride: number | null = null;
  private depth = 0;
  private expansions = 0;

  constructor(
    private readonly stream: LatexStream,
    private readonly labels: ReadonlyMap<string, Target>,
  ) {
    this.text = stream.text;
  }

  read(): void {
    this.collectDefinitions();
    const begin = /\\begin\s*\{document\}/.exec(this.text);
    if (begin === null) {
      this.convert(0, this.text.length);
    } else {
      const bodyStart = begin.index + begin[0].length;
      const end = /\\end\s*\{document\}/.exec(this.text.slice(bodyStart));
      const title = /\\title\s*(?=[[{])/.exec(this.text.slice(0, begin.index));
      if (title !== null) this.command("title", false, title.index, title.index + title[0].length, begin.index);
      this.convert(bodyStart, end === null ? this.text.length : bodyStart + end.index);
    }
    this.flush();
  }

  private lineOf(at: number): number {
    return this.lineOverride ?? this.stream.lines[Math.min(at, this.stream.lines.length - 1)] ?? 1;
  }

  private fail(at: number, reason: string): void {
    this.failure ??= { line: this.lineOf(at), reason };
  }

  // --- reading arguments ----------------------------------------------------------------------

  /** The position after spaces, tabs and one line end that starts no paragraph. */
  private skipSpace(at: number, to: number): number {
    let next = at;
    while (next < to && (this.text[next] === " " || this.text[next] === "\t")) next++;
    if (next < to && this.text[next] === "\n" && this.paragraphEnd(next, to) === null) {
      next++;
      while (next < to && (this.text[next] === " " || this.text[next] === "\t")) next++;
    }
    return next;
  }

  /** The position after a blank line starting at the line end `at`, or null when the next line holds text. */
  private paragraphEnd(at: number, to: number): number | null {
    let next = at + 1;
    while (next < to && (this.text[next] === " " || this.text[next] === "\t" || this.text[next] === "\r")) next++;
    if (next >= to || this.text[next] !== "\n") return null;
    while (next < to && /\s/.test(this.text[next]!)) next++;
    return next;
  }

  /** The index of the character closing the group opened at `open`, braces escaped by a backslash skipped. */
  private closing(open: number, to: number, opener: string, closer: string): number {
    let depth = 0;
    for (let at = open; at < to; at++) {
      const char = this.text[at];
      if (char === "\\") at++;
      else if (char === opener) depth++;
      else if (char === closer && --depth === 0) return at;
    }
    this.fail(open, `the ${opener} opened here is never closed with ${closer}`);
    return to;
  }

  private optional(at: number, to: number): Range | null {
    const start = this.skipSpace(at, to);
    if (this.text[start] !== "[") return null;
    const close = this.closing(start, to, "[", "]");
    return { start: start + 1, end: close, next: Math.min(close + 1, to) };
  }

  private required(at: number, to: number): Range {
    const start = this.skipSpace(at, to);
    if (start >= to) return { start, end: start, next: start };
    if (this.text[start] === "{") {
      const close = this.closing(start, to, "{", "}");
      return { start: start + 1, end: close, next: Math.min(close + 1, to) };
    }
    if (this.text[start] === "\\") {
      let end = start + 1;
      if (LETTER.test(this.text[end] ?? "")) while (end < to && LETTER.test(this.text[end]!)) end++;
      else end++;
      return { start, end, next: end };
    }
    return { start, end: start + 1, next: start + 1 };
  }

  /** Every bracket or brace group right after `at`, skipped; their claim tags are kept. */
  private skipGroups(at: number, to: number): number {
    let next = at;
    for (;;) {
      const start = this.skipSpace(next, to);
      const char = this.text[start];
      if (char !== "{" && char !== "[") return next;
      const close = this.closing(start, to, char, char === "{" ? "}" : "]");
      this.keepTags(start, close);
      next = Math.min(close + 1, to);
    }
  }

  private raw(range: { start: number; end: number }): string {
    return this.text.slice(range.start, range.end).trim();
  }

  // --- definitions ----------------------------------------------------------------------------

  /** A \newcommand, \renewcommand, \providecommand or \def at `at`: the name, its body when it takes no arguments, and where it ends. */
  private definition(kind: string, after: number, to: number): { name: string; body: Definition["body"]; next: number } {
    if (kind === "def") {
      const name = this.required(after, to);
      const brace = this.text.indexOf("{", name.next);
      if (brace < 0) return { name: this.raw(name).replace(/^\\/, ""), body: null, next: name.next };
      const params = this.text.slice(name.next, brace).trim();
      const close = this.closing(brace, to, "{", "}");
      return { name: this.raw(name).replace(/^\\/, ""), body: params === "" ? { start: brace + 1, end: close } : null, next: Math.min(close + 1, to) };
    }
    const name = this.required(after, to);
    const count = this.optional(name.next, to);
    const fallback = count === null ? null : this.optional(count.next, to);
    const body = this.required((fallback ?? count ?? name).next, to);
    const takesArguments = count !== null && Number(this.raw(count)) > 0;
    return { name: this.raw(name).replace(/^\\/, ""), body: takesArguments ? null : { start: body.start, end: body.end }, next: body.next };
  }

  private collectDefinitions(): void {
    for (const match of this.text.matchAll(/\\(newcommand|renewcommand|providecommand|def)(?![A-Za-z@])\*?/g)) {
      const { name, body } = this.definition(match[1]!, match.index + match[0].length, this.text.length);
      if (name !== "") this.definitions.set(name, { body });
    }
  }

  // --- output ---------------------------------------------------------------------------------

  private open(kind: SentenceKind, reference: Reference | null = null): Block {
    this.flush();
    this.block = { kind, chars: [], lines: [], cites: [], refs: [], reference };
    return this.block;
  }

  private emit(text: string, at: number): void {
    if (this.block === null) {
      if (text.trim() === "") return;
      this.block = { kind: this.inBibliography ? "reference" : "prose", chars: [], lines: [], cites: [], refs: [], reference: null };
    }
    const line = this.lineOf(at);
    for (let index = 0; index < text.length; index++) {
      this.block.chars.push(text[index]!);
      this.block.lines.push(line);
    }
  }

  /** Emits text that stands for a citation or a cross-reference, and returns where it starts in the block. */
  private emitMarked(text: string, at: number): Marked {
    this.emit(text === "" ? " " : text, at);
    const block = this.block!;
    return { at: block.chars.length - Math.max(text.length, 1), length: Math.max(text.length, 1) };
  }

  private tag(marker: string, at: number): void {
    const index = marker.charCodeAt(0) - TAG_BASE;
    if (this.usedTags.has(index)) return;
    this.usedTags.add(index);
    if (this.block !== null) {
      this.block.chars.push(marker);
      this.block.lines.push(this.stream.tags[index]!.line);
      return;
    }
    this.tagLastSentence(index);
  }

  /** The claim tags inside skipped text, each tagging the sentence it ends as if the text were not there. */
  private keepTags(from: number, to: number): void {
    for (let at = from; at < to; at++) if (isTagMarker(this.text[at]!)) this.tag(this.text[at]!, at);
  }

  private tagLastSentence(index: number): void {
    const tag = this.stream.tags[index]!;
    const sentence = this.document.sentences.length - 1;
    if (sentence < 0) {
      this.failure ??= { line: tag.line, reason: `the claim tag at line ${tag.line} follows no sentence: put it at the end of the sentence it tags` };
      return;
    }
    for (const id of tag.ids) {
      this.document.claimTags.push({ id, line: tag.line, sentence, at: this.document.sentences[sentence]!.text.length });
      this.document.sentences[sentence]!.claims.push(id);
    }
  }

  private flush(): void {
    const block = this.block;
    this.block = null;
    if (block !== null) this.finish(block);
    const notes = this.footnotes;
    this.footnotes = [];
    for (const note of notes) this.finish(note);
  }

  private finish(block: Block): void {
    const markers: { offset: number; index: number }[] = [];
    const shown = block.chars.map((char, offset) => {
      if (!isTagMarker(char)) return char;
      markers.push({ offset, index: char.charCodeAt(0) - TAG_BASE });
      return " ";
    });
    const text = shown.join("");
    const scanned = [...shown];
    for (const marked of [...block.cites, ...block.refs]) for (let at = marked.at; at < marked.at + marked.length; at++) scanned[at] = " ";
    const lineAt = (offset: number) => block.lines[Math.min(offset, block.lines.length - 1)] ?? 1;
    if (block.reference !== null) block.reference.text = collapse(text);
    const first = this.document.sentences.length;
    const sentences = splitSentences(text);
    for (const sentence of sentences) this.document.sentences.push({ text: sentence.text, line: lineAt(sentence.start), section: this.section, kind: block.kind, claims: [] });
    const sentenceAt = (offset: number) => {
      const found = sentences.findLastIndex((sentence) => sentence.start <= offset);
      return found < 0 ? null : first + found;
    };
    const inline = scanInline(scanned.join(""), false);
    for (const cite of block.cites) this.document.citations.push({ line: lineAt(cite.at), text: text.slice(cite.at, cite.at + cite.length), numbers: [], keys: cite.keys, sentence: sentenceAt(cite.at) });
    const references = [
      ...block.refs.map((ref) => ({ offset: ref.at, kind: ref.kind, target: ref.target, text: text.slice(ref.at, ref.at + ref.length) })),
      ...inline.crossReferences,
    ].sort((a, b) => a.offset - b.offset);
    for (const reference of references) this.document.crossReferences.push({ kind: reference.kind, target: reference.target, line: lineAt(reference.offset), text: reference.text, sentence: sentenceAt(reference.offset) });
    for (const number of inline.numbers) {
      this.document.numbers.push({ text: number.text, value: number.value, format: number.format, inInterval: number.inInterval, line: lineAt(number.offset), sentence: sentenceAt(number.offset) });
    }
    for (const marker of markers) {
      const sentence = sentences.findLastIndex((held) => held.start < marker.offset);
      if (sentence < 0) {
        this.tagLastSentence(marker.index);
        continue;
      }
      const tag = this.stream.tags[marker.index]!;
      const held = sentences[sentence]!;
      const at = Math.min(text.slice(held.start, marker.offset).replace(/\s+/g, " ").length, held.text.length);
      for (const id of tag.ids) {
        this.document.claimTags.push({ id, line: tag.line, sentence: first + sentence, at });
        this.document.sentences[first + sentence]!.claims.push(id);
      }
    }
  }

  /** Converts `range` into a block of `kind` on its own, flushed, and returns the block's text. */
  private captured(kind: SentenceKind, range: { start: number; end: number }): string {
    const block = this.open(kind);
    this.convert(range.start, range.end);
    const text = collapse(block.chars.filter((char) => !isTagMarker(char)).join(""));
    this.flush();
    return text;
  }

  private markUnread(name: string, at: number): void {
    this.unread.set(name, [...(this.unread.get(name) ?? []), this.lineOf(at)]);
  }

  // --- conversion -----------------------------------------------------------------------------

  private convert(from: number, to: number): void {
    let at = from;
    while (at < to && this.failure === null) {
      const char = this.text[at]!;
      if (char === "\\") at = this.macro(at, to);
      else if (char === "{") {
        const close = this.closing(at, to, "{", "}");
        this.convert(at + 1, close);
        at = Math.min(close + 1, to);
      } else if (char === "}") at++;
      else if (char === "$") at = this.dollarMath(at, to);
      else if (char === "\n") {
        const next = this.paragraphEnd(at, to);
        if (next === null) {
          this.emit(" ", at);
          at++;
        } else {
          this.flush();
          at = next;
        }
      } else if (isTagMarker(char)) {
        this.tag(char, at);
        at++;
      } else if (char === "~" || char === "&") {
        this.emit(" ", at);
        at++;
      } else if (char === "-") {
        const dashes = this.text.startsWith("---", at) ? 3 : this.text.startsWith("--", at) ? 2 : 1;
        this.emit(dashes === 3 ? "—" : dashes === 2 ? "–" : "-", at);
        at += dashes;
      } else if (char === "`" || char === "'") {
        const double = this.text[at + 1] === char;
        this.emit(double ? '"' : "'", at);
        at += double ? 2 : 1;
      } else {
        this.emit(char, at);
        at++;
      }
    }
  }

  /** Inline math between single dollars kept as written; display math between double dollars skipped. */
  private dollarMath(at: number, to: number): number {
    const display = this.text[at + 1] === "$";
    const close = display ? this.text.indexOf("$$", at + 2) : this.unescaped("$", at + 1, to);
    if (close < 0 || close >= to) {
      this.fail(at, `the math opened with ${display ? "$$" : "$"} here is never closed`);
      return to;
    }
    if (display) this.displayMath(at + 2, close, false, false);
    else this.inlineMath(at + 1, close);
    return close + (display ? 2 : 1);
  }

  private unescaped(needle: string, from: number, to: number): number {
    for (let at = from; at < to; at++) {
      if (this.text[at] === "\\") at++;
      else if (this.text.startsWith(needle, at)) return at;
    }
    return -1;
  }

  private inlineMath(start: number, end: number): void {
    for (let at = start; at < end; at++) {
      const char = this.text[at]!;
      if (isTagMarker(char)) this.tag(char, at);
      else this.emit(char === "\n" ? " " : char, at);
    }
  }

  /** Display math is no sentence: its numbered rows count equations, its labels name them, and its claim tags are kept. */
  private displayMath(start: number, end: number, numbered: boolean, multiRow: boolean): void {
    const rows = multiRow ? this.split(start, end, "\\\\") : [{ start, end }];
    for (const row of rows) {
      const body = this.text.slice(row.start, row.end);
      const rowNumbered = numbered && !/\\no(?:number|tag)(?![A-Za-z])/.test(body) && (rows.length === 1 || body.trim() !== "");
      if (rowNumbered) this.equations++;
      for (const label of body.matchAll(/\\label\s*\{([^}]*)\}/g)) this.define(label[1]!.trim(), rowNumbered ? { kind: "equation", target: String(this.equations) } : this.sectionTarget);
    }
    this.keepTags(start, end);
    if (this.block !== null) this.emit(" ", start);
  }

  /** The parts of a range split at a separator outside braces, a backslash escape skipped. */
  private split(start: number, end: number, separator: "\\\\" | "&"): { start: number; end: number }[] {
    const parts: { start: number; end: number }[] = [];
    let depth = 0;
    let from = start;
    for (let at = start; at < end; at++) {
      const char = this.text[at];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === "\\") {
        if (depth === 0 && separator === "\\\\" && this.text[at + 1] === "\\") {
          parts.push({ start: from, end: at });
          from = at + 2;
        }
        at++;
      } else if (depth === 0 && separator === "&" && char === "&") {
        parts.push({ start: from, end: at });
        from = at + 1;
      }
    }
    parts.push({ start: from, end });
    return parts;
  }

  private macro(at: number, to: number): number {
    const next = this.text[at + 1];
    if (next === undefined || at + 1 >= to) return to;
    if (!LETTER.test(next)) return this.symbol(next, at, to);
    let end = at + 1;
    while (end < to && LETTER.test(this.text[end]!)) end++;
    const name = this.text.slice(at + 1, end);
    const star = this.text[end] === "*";
    return this.command(name, star, at, star ? end + 1 : end, to);
  }

  private symbol(char: string, at: number, to: number): number {
    if (char === "\\") {
      this.emit(" ", at);
      let next = at + 2;
      if (this.text[next] === "*") next++;
      return this.optional(next, to)?.next ?? next;
    }
    if (char === "(") {
      const close = this.text.indexOf("\\)", at + 2);
      if (close < 0 || close >= to) {
        this.fail(at, "the math opened with \\( here is never closed with \\)");
        return to;
      }
      this.inlineMath(at + 2, close);
      return close + 2;
    }
    if (char === "[") {
      const close = this.text.indexOf("\\]", at + 2);
      if (close < 0 || close >= to) {
        this.fail(at, "the math opened with \\[ here is never closed with \\]");
        return to;
      }
      this.displayMath(at + 2, close, false, false);
      return close + 2;
    }
    if (char in ESCAPED) {
      this.emit(ESCAPED[char]!, at);
      return at + 2;
    }
    if (ACCENTS.has(char)) {
      const base = this.required(at + 2, to);
      this.convert(base.start, base.end);
      return base.next;
    }
    if (isTagMarker(char)) {
      this.tag(char, at + 1);
      return at + 2;
    }
    this.markUnread(`\\${char}`, at);
    return at + 2;
  }

  private command(name: string, star: boolean, at: number, after: number, to: number): number {
    const defined = this.definitions.get(name);
    if (DEFINITIONS.has(name)) return this.definition(name, after, to).next;
    if (defined !== undefined) return this.expand(name, defined, at, after, to);
    if (name in SECTION_LEVELS) return this.heading(name, star, at, after, to);
    if (TEXT_MACROS.has(name) || CODE_MACROS.has(name)) {
      const range = this.required(this.optional(after, to)?.next ?? after, to);
      const code = CODE_MACROS.has(name);
      if (code) this.emit("`", at);
      if (code) this.inlineMath(range.start, range.end);
      else this.convert(range.start, range.end);
      if (code) this.emit("`", range.end);
      return range.next;
    }
    if (name === "verb" || name === "lstinline") return this.verb(at, after, to);
    if (name === "href") {
      const target = this.required(after, to);
      const shown = this.required(target.next, to);
      this.convert(shown.start, shown.end);
      return shown.next;
    }
    if (name === "enquote") {
      const range = this.required(after, to);
      this.emit('"', at);
      this.convert(range.start, range.end);
      this.emit('"', range.end);
      return range.next;
    }
    if (name === "ensuremath") {
      const range = this.required(after, to);
      this.inlineMath(range.start, range.end);
      return range.next;
    }
    if (name === "multicolumn" || name === "multirow") {
      const first = this.required(after, to);
      const second = this.required(this.optional(first.next, to)?.next ?? first.next, to);
      const shown = this.required(this.optional(second.next, to)?.next ?? second.next, to);
      this.convert(shown.start, shown.end);
      return shown.next;
    }
    if (name === "cmidrule") {
      let next = this.optional(after, to)?.next ?? after;
      const paren = this.skipSpace(next, to);
      if (this.text[paren] === "(") next = this.text.indexOf(")", paren) + 1 || next;
      return this.required(next, to).next;
    }
    if (DROPPED_ONE.has(name)) {
      const range = this.required(this.optional(after, to)?.next ?? after, to);
      this.keepTags(range.start, range.end);
      return range.next;
    }
    if (OPTIONAL_ONLY.has(name)) return this.optional(after, to)?.next ?? after;
    if (name === "appendix") {
      this.appendix = true;
      this.sectionCounters.length = 0;
      return this.skipSpace(after, to);
    }
    if (DROPPED_TWO.has(name)) return this.required(this.required(after, to).next, to).next;
    if (name === "par") {
      this.flush();
      return after;
    }
    if (name in SYMBOLS) {
      this.emit(SYMBOLS[name]!, at);
      return this.skipSpace(after, to);
    }
    if (IGNORED.has(name)) return this.skipSpace(after, to);
    if (name === "label") {
      const key = this.required(after, to);
      this.define(this.raw(key), this.float?.number != null ? { kind: this.float.kind, target: String(this.float.number) } : this.sectionTarget);
      return key.next;
    }
    if (REF_MACROS.has(name)) return this.reference(name, at, this.required(after, to));
    if (CITE_MACROS.has(name)) return this.citation(name, at, after, to);
    if (name === "footnote" || name === "footnotetext") return this.footnote(after, to);
    if (name === "caption") return this.caption(at, after, to);
    if (name === "includegraphics") {
      const source = this.required(this.optional(after, to)?.next ?? after, to);
      this.document.figures.push({ line: this.lineOf(at), alt: "", src: this.raw(source) });
      return source.next;
    }
    if (name === "item") {
      this.flush();
      const label = this.optional(after, to);
      if (label !== null) this.convert(label.start, label.end);
      return label?.next ?? after;
    }
    if (name === "bibitem") {
      const key = this.required(this.optional(after, to)?.next ?? after, to);
      const reference: Reference = { number: this.document.references.length + 1, line: this.lineOf(at), text: "", key: this.raw(key) };
      this.document.references.push(reference);
      this.open("reference", reference);
      return key.next;
    }
    if (name === "begin") return this.environment(at, after, to);
    if (name === "end") return this.required(after, to).next;
    this.markUnread(`\\${name}`, at);
    return this.skipGroups(after, to);
  }

  private expand(name: string, definition: Definition, at: number, after: number, to: number): number {
    if (definition.body === null) {
      this.markUnread(`\\${name}`, at);
      return this.skipGroups(after, to);
    }
    if (this.depth >= MAX_EXPANSION_DEPTH || this.expansions >= MAX_EXPANSIONS) {
      if (this.unread.get(`\\${name}`)?.at(-1) !== this.lineOf(at)) this.markUnread(`\\${name}`, at);
      return this.skipGroups(after, to);
    }
    this.expansions++;
    const line = this.lineOverride;
    this.lineOverride = this.lineOf(at);
    this.depth++;
    this.convert(definition.body.start, definition.body.end);
    this.depth--;
    this.lineOverride = line;
    return this.skipSpace(after, to);
  }

  private verb(at: number, after: number, to: number): number {
    const delimiter = this.text[after];
    if (delimiter === undefined || after >= to) return to;
    const closer = delimiter === "{" ? "}" : delimiter;
    const close = this.text.indexOf(closer, after + 1);
    if (close < 0 || close >= to) {
      this.fail(at, `the inline code opened with ${delimiter} here is never closed`);
      return to;
    }
    this.emit("`", at);
    this.inlineMath(after + 1, close);
    this.emit("`", close);
    return close + 1;
  }

  private heading(name: string, star: boolean, at: number, after: number, to: number): number {
    const short = this.optional(after, to);
    const title = this.required(short?.next ?? after, to);
    const level = SECTION_LEVELS[name]!;
    let number = "";
    if (!star && level >= 2 && level <= NUMBERED_LEVELS) {
      const depth = level - 2;
      this.sectionCounters.length = depth + 1;
      this.sectionCounters[depth] = (this.sectionCounters[depth] ?? 0) + 1;
      for (let index = 0; index < depth; index++) this.sectionCounters[index] ??= 0;
      const [top, ...rest] = this.sectionCounters;
      number = [this.appendix ? String.fromCharCode(64 + top!) : String(top), ...rest].join(".");
    }
    this.flush();
    this.document.sections.push({ level, title: "", line: this.lineOf(at) });
    const index = this.document.sections.length - 1;
    this.section = index;
    this.sectionTarget = { kind: "section", target: number };
    this.document.sections[index]!.title = this.captured("heading", title);
    return title.next;
  }

  private define(key: string, target: Target): void {
    if (!this.defined.has(key)) this.defined.set(key, target);
  }

  private reference(name: string, at: number, keys: Range): number {
    const written = this.raw(keys).split(",").map((key) => key.trim()).filter((key) => key !== "");
    written.forEach((key, index) => {
      if (index > 0) this.emit(", ", at);
      const target = this.labels.get(key);
      const resolved: Target = target ?? { kind: "label", target: key };
      const number = target === undefined ? "??" : name === "eqref" ? `(${target.target})` : target.target;
      const named = (name === "autoref" || name === "cref" || name === "Cref") && target !== undefined && target.target !== "" ? `${REF_NAMES[target.kind]} ${number}` : number;
      const marked = this.emitMarked(named, at);
      this.block!.refs.push({ ...marked, ...resolved });
    });
    return keys.next;
  }

  private citation(name: string, at: number, after: number, to: number): number {
    const first = this.optional(after, to);
    const second = first === null ? null : this.optional(first.next, to);
    const keys = this.required((second ?? first)?.next ?? after, to);
    const written = this.raw(keys).split(",").map((key) => key.trim()).filter((key) => key !== "");
    for (const key of written) if (!this.cited.includes(key)) this.cited.push(key);
    if (name === "nocite") return keys.next;
    const marked = this.emitMarked(`[${written.join(", ")}]`, at);
    this.block!.cites.push({ ...marked, keys: written });
    return keys.next;
  }

  private footnote(after: number, to: number): number {
    const text = this.required(this.optional(after, to)?.next ?? after, to);
    const host = this.block;
    const pending = this.footnotes;
    this.block = null;
    this.footnotes = [];
    this.convert(text.start, text.end);
    const note = this.block as Block | null;
    this.block = host;
    this.footnotes = [...pending, ...(note === null ? [] : [note]), ...this.footnotes];
    if (host === null) this.flush();
    return text.next;
  }

  private caption(at: number, after: number, to: number): number {
    const short = this.optional(after, to);
    const text = this.required(short?.next ?? after, to);
    const float = this.float;
    if (float === null) {
      this.markUnread("\\caption", at);
      this.keepTags(text.start, text.end);
      return text.next;
    }
    float.number = ++this.floatCounts[float.kind];
    const number = float.number;
    const caption: Caption = { kind: float.kind, number, line: this.lineOf(at), text: "" };
    this.document.captions.push(caption);
    const shown = this.captured("caption", text);
    caption.text = `${REF_NAMES[float.kind]} ${number}. ${shown}`;
    return text.next;
  }

  private environment(at: number, after: number, to: number): number {
    const named = this.required(after, to);
    const name = this.raw(named);
    const end = this.environmentEnd(name, named.next, to);
    if (end === null) {
      this.fail(at, `the environment ${name} opened here is never closed with \\end{${name}}`);
      return to;
    }
    const body = { start: named.next, end: end.start };
    const base = name.replace(/\*$/, "");
    if (name === "document") this.convert(body.start, body.end);
    else if (name === "abstract") {
      this.flush();
      this.document.sections.push({ level: 2, title: "Abstract", line: this.lineOf(at) });
      this.section = this.document.sections.length - 1;
      this.open("heading");
      this.emit("Abstract", at);
      this.flush();
      this.convert(body.start, body.end);
      this.flush();
    } else if (BLOCK_ENVIRONMENTS.has(name)) {
      this.flush();
      const width = name === "minipage" ? this.required(this.optional(body.start, body.end)?.next ?? body.start, body.end).next : body.start;
      this.convert(width, body.end);
      this.flush();
    } else if (name in FLOATS) {
      this.flush();
      const outer = this.float;
      this.float = { kind: FLOATS[name]!, number: null };
      this.convert(this.optional(body.start, body.end)?.next ?? body.start, body.end);
      this.flush();
      this.float = outer;
    } else if (TABULARS.has(name)) this.tabular(name, at, body, end.next);
    else if (DISPLAY_MATH.has(base)) {
      const columns = base === "alignat" ? this.required(body.start, body.end).next : body.start;
      this.displayMath(columns, body.end, !name.endsWith("*") && base !== "displaymath", MULTI_ROW_MATH.has(base));
    } else if (name === "thebibliography") {
      this.flush();
      this.inBibliography = true;
      this.convert(this.required(body.start, body.end).next, body.end);
      this.flush();
      this.inBibliography = false;
    } else {
      this.markUnread(`\\begin{${name}}`, at);
      this.keepTags(body.start, body.end);
    }
    return end.next;
  }

  /** Where the \end closing the environment `name` begins and ends, nested environments of the same name skipped. */
  private environmentEnd(name: string, from: number, to: number): { start: number; next: number } | null {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`\\\\(begin|end)\\s*\\{${escaped}\\}`, "g");
    pattern.lastIndex = from;
    let depth = 1;
    for (let match = pattern.exec(this.text); match !== null && match.index < to; match = pattern.exec(this.text)) {
      depth += match[1] === "begin" ? 1 : -1;
      if (depth === 0) return { start: match.index, next: match.index + match[0].length };
    }
    return null;
  }

  private tabular(name: string, at: number, body: { start: number; end: number }, endAt: number): void {
    this.flush();
    let next = body.start;
    if (name !== "tabular") next = this.required(next, body.end).next;
    next = this.optional(next, body.end)?.next ?? next;
    next = this.required(next, body.end).next;
    const table = { line: this.lineOf(at), endLine: this.lineOf(endAt - 1), rows: [] as string[][] };
    this.document.tables.push(table);
    for (const row of this.split(next, body.end, "\\\\")) {
      const spacing = this.optional(row.start, row.end);
      const start = spacing !== null && this.text.slice(row.start, spacing.start - 1).trim() === "" ? spacing.next : row.start;
      const block = this.open("table");
      const cells: string[] = [];
      this.emit("| ", row.start);
      for (const cell of this.split(start, row.end, "&")) {
        const from = block.chars.length;
        this.convert(cell.start, cell.end);
        if (this.block !== block) break;
        cells.push(collapse(block.chars.slice(from).filter((char) => !isTagMarker(char)).join("")));
        this.emit(" |", cell.end);
        this.emit(" ", cell.end);
      }
      if (cells.every((cell) => cell === "") && this.block === block) {
        const tags = block.chars.filter(isTagMarker);
        this.block = null;
        for (const marker of tags) {
          this.usedTags.delete(marker.charCodeAt(0) - TAG_BASE);
          this.tag(marker, row.start);
        }
        continue;
      }
      const shown = block.chars.findIndex((char, index) => index >= 2 && !/[\s|]/.test(char) && !isTagMarker(char));
      if (shown >= 0) block.lines.fill(block.lines[shown]!, 0, 2);
      table.rows.push(cells);
      this.flush();
    }
  }
}

/** The bibliography files a paper names with \bibliography or \addbibresource, each as written and as a repo path, null when it leaves the repo. */
function bibliographyFiles(paper: string, text: string): { written: string; file: string | null; at: number }[] {
  const names: { written: string; at: number }[] = [];
  for (const match of text.matchAll(/\\bibliography\s*\{([^}]*)\}/g)) for (const name of match[1]!.split(",")) if (name.trim() !== "") names.push({ written: name.trim(), at: match.index });
  for (const match of text.matchAll(/\\addbibresource\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) names.push({ written: match[1]!.trim(), at: match.index });
  return names.map((name) => ({ ...name, file: latexPathOf(paper, name.written, ".bib") }));
}

/**
 * Parses a LaTeX paper into its document graph, reading its \input and \include files and its .bib files
 * through `readGitFile`, each once, or says why it cannot. Lines of the paper keep their number; the lines of every other
 * file read follow, and `latex.files` maps them back to their file.
 */
export function parseLatex(paper: string, readGitFile: LatexFileReader): ParseResult {
  const readFile = readOnce(readGitFile);
  const streamed = readLatexStream(paper, readFile);
  if (!streamed.ok) return streamed;
  const stream = streamed.stream;
  const located = (failure: ParseFailure): ParseResult => {
    const file = stream.files.find((source) => failure.line >= source.from && failure.line <= source.to);
    return { ok: false, error: file === undefined ? failure : { line: failure.line, reason: `in ${file.file} at line ${failure.line - file.offset}, ${failure.reason}` } };
  };
  const first = new LatexReader(stream, new Map());
  first.read();
  if (first.failure !== null) return located(first.failure);
  const reader = new LatexReader(stream, first.defined);
  reader.read();
  if (reader.failure !== null) return located(reader.failure);
  const document = reader.document;

  const files: SourceFile[] = [...stream.files];
  const read = [...stream.read];
  const includes = [...stream.includes];
  let bibliography: Bibliography = { keys: null, missing: false };
  let nextLine = stream.lastLine;
  for (const { written, file, at } of bibliographyFiles(paper, stream.text)) {
    const text = file === null ? undefined : readFile(file);
    if (file === null || text === undefined) {
      includes.push({ file: file ?? written, line: stream.lines[at] ?? 1, problem: "missing", chain: [paper, file ?? written] });
      bibliography = { ...bibliography, missing: true };
      continue;
    }
    if (read.includes(file)) continue;
    read.push(file);
    const count = text.split(/\r?\n/).length;
    files.push({ file, from: nextLine + 1, to: nextLine + count, offset: nextLine });
    const keys = bibliography.keys ?? new Map<string, number>();
    for (const entry of bibKeys(text)) if (!keys.has(entry.key)) keys.set(entry.key, nextLine + entry.line);
    bibliography = { ...bibliography, keys };
    nextLine += count;
  }

  if (bibliography.keys !== null) {
    const listed = reader.cited.includes("*") ? [...bibliography.keys.keys()] : reader.cited.filter((key) => bibliography.keys!.has(key));
    for (const key of listed) document.references.push({ number: document.references.length + 1, line: bibliography.keys.get(key)!, text: key, key });
  }
  const numbers = new Map(document.references.flatMap((reference) => (reference.key === undefined ? [] : [[reference.key, reference.number] as const])));
  for (const citation of document.citations) citation.numbers = (citation.keys ?? []).flatMap((key) => (numbers.has(key) ? [numbers.get(key)!] : []));

  const unread: LatexUnread[] = [...reader.unread].map(([name, lines]) => ({ name, lines }));
  document.latex = { files, read, includes, unread, bibliographyMissing: bibliography.missing };
  return { ok: true, document };
}

/** The file and line within it of a line of a document graph: the paper's own line unless a LaTeX include or .bib file holds it. */
export function sourceLineOf(document: DocumentGraph, paper: string, line: number): { file: string; line: number } {
  const file = document.latex?.files.find((source) => line >= source.from && line <= source.to);
  return file === undefined ? { file: paper, line } : { file: file.file, line: line - file.offset };
}

const LOCATED_TEXT_KEYS = new Set(["detail", "reason", "reasons"]);

/**
 * `value` with every line of a LaTeX paper's document graph in it written as the line of its own file:
 * a `line` gets a `file` beside it when another file than the paper holds it, `lines` get `files` naming the
 * file of each, and "line N" in a detail or a reason becomes "line file:N". Unchanged when the paper read no
 * other file, as a Markdown paper never does.
 */
export function withSourceFiles<T>(value: T, document: DocumentGraph, paper: string): T {
  if (document.latex === undefined || document.latex.files.length === 0) return value;
  const locate = (line: number) => sourceLineOf(document, paper, line);
  const text = (written: string) =>
    written.replace(/\bline (\d+)\b/g, (whole, line: string) => {
      const source = locate(Number(line));
      return source.file === paper ? whole : `line ${source.file}:${source.line}`;
    });
  const walk = (item: unknown, key: string | null): unknown => {
    if (typeof item === "string") return key !== null && LOCATED_TEXT_KEYS.has(key) ? text(item) : item;
    if (Array.isArray(item)) return item.map((element) => walk(element, key));
    if (item === null || typeof item !== "object") return item;
    const out: Record<string, unknown> = {};
    for (const [field, held] of Object.entries(item)) {
      if (field === "line" && typeof held === "number") {
        const source = locate(held);
        out.line = source.line;
        if (source.file !== paper) out.file = source.file;
      } else if (field === "lines" && Array.isArray(held) && held.every((line) => typeof line === "number")) {
        const sources = held.map(locate);
        out.lines = sources.map((source) => source.line);
        if (sources.some((source) => source.file !== paper)) out.files = sources.map((source) => source.file);
      } else out[field] = walk(held, field);
    }
    return out;
  };
  return walk(value, null) as T;
}
