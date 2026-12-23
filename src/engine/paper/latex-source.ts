// A LaTeX paper's files read into one stream of characters, each with its line. \input and \include
// are replaced by the file they name, read through the caller, to any depth; comments are taken out,
// except a claim tag `% claim: id, id`, which stays as one marker character; verbatim and lstlisting
// bodies are skipped. Lines of the paper keep their number; each included file gets a block of lines
// after the paper's, so every line still maps back to its file.
import type { LatexInclude, SourceFile } from "./document.ts";
import { folderOf, joined } from "./pointers.ts";

/** Reads a repo file's text at the reviewed commit, undefined when it is not a file there. */
export type LatexFileReader = (repoPath: string) => string | undefined;

/** A claim tag found in a comment: its ids and the line it sits on. */
export type LatexTag = { ids: string[]; line: number };

/** The paper's text with its includes in place: `lines[i]` is the line of `text[i]`. */
export type LatexStream = {
  text: string;
  lines: number[];
  tags: LatexTag[];
  files: SourceFile[];
  includes: LatexInclude[];
  /** The repo paths read, the paper first. */
  read: string[];
  /** The last line any file read takes up; lines after it are free for the .bib files. */
  lastLine: number;
};

export type LatexStreamResult = { ok: true; stream: LatexStream } | { ok: false; error: { line: number; reason: string } };

/** The first marker character; the tag at index i is the character TAG_BASE + i. */
export const TAG_BASE = 0xe000;
const TAG_LIMIT = 0xf8ff - TAG_BASE;
/** The most characters of source the paper may hold with every include in place: far above a book's few MB. */
const EXPANDED_LIMIT = 16 * 1024 * 1024;
const SKIPPED_ENVIRONMENTS = ["verbatim", "verbatim*", "lstlisting"];
const INCLUDE = /\\(input|include)\s*\{([^}]*)\}/g;
const CLAIM_TAG = /^\s*claim:(.*)$/;

export const isTagMarker = (char: string) => {
  const code = char.charCodeAt(0);
  return code >= TAG_BASE && code <= TAG_BASE + TAG_LIMIT;
};

/** Where a LaTeX path written in the paper points in the repo: relative to the paper's folder, `extension` added when it has none; null when it leaves the repo. */
export function latexPathOf(paper: string, written: string, extension: string): string | null {
  const named = written.trim();
  const base = named.slice(named.lastIndexOf("/") + 1);
  return joined(folderOf(paper), base.lastIndexOf(".") > 0 ? named : `${named}${extension}`);
}

/** `readFile` reading each path once, however often it is asked for. */
export function readOnce(readFile: LatexFileReader): LatexFileReader {
  const texts = new Map<string, string | undefined>();
  return (repoPath) => {
    if (!texts.has(repoPath)) texts.set(repoPath, readFile(repoPath));
    return texts.get(repoPath);
  };
}

/** The index of the first unescaped % in a line, or -1. */
function commentStart(line: string): number {
  for (let at = 0; at < line.length; at++) {
    if (line[at] === "\\") at++;
    else if (line[at] === "%") return at;
  }
  return -1;
}

type Builder = { chars: string[]; lines: number[] };

const tooLarge = (where: string) => `with its includes in place the source passes ${EXPANDED_LIMIT / 1024 / 1024} MiB ${where}: include each file once`;

export function readLatexStream(paper: string, readFile: LatexFileReader): LatexStreamResult {
  const main = readFile(paper);
  if (main === undefined) return { ok: false, error: { line: 0, reason: `the paper ${paper} is not a file at the commit` } };
  const out: Builder = { chars: [], lines: [] };
  const tags: LatexTag[] = [];
  const files: SourceFile[] = [];
  const includes: LatexInclude[] = [];
  const read: string[] = [paper];
  const mainLines = main.split(/\r?\n/);
  let nextBase = mainLines.length;
  let skipping: string | null = null;
  // Each inclusion counts its file's whole source, comments too, and one more, so empty files count.
  let expanded = main.length;

  const emit = (text: string, line: number) => {
    for (let at = 0; at < text.length; at++) {
      out.chars.push(text[at]!);
      out.lines.push(line);
    }
  };

  /** Emits a line's text, cutting out the skipped environments and reading each include in its place. */
  const emitSkipping = (text: string, line: number, onInclude: (written: string, line: number) => void) => {
    let rest = text;
    while (rest !== "") {
      if (skipping !== null) {
        const close = rest.indexOf(`\\end{${skipping}}`);
        if (close < 0) return;
        rest = rest.slice(close + `\\end{${skipping}}`.length);
        skipping = null;
        continue;
      }
      const opens = SKIPPED_ENVIRONMENTS.map((name) => ({ name, at: rest.indexOf(`\\begin{${name}}`) })).filter((open) => open.at >= 0).sort((a, b) => a.at - b.at)[0];
      const before = opens === undefined ? rest : rest.slice(0, opens.at);
      let at = 0;
      for (const match of before.matchAll(INCLUDE)) {
        emit(before.slice(at, match.index), line);
        onInclude(match[2]!, line);
        at = match.index + match[0].length;
      }
      emit(before.slice(at), line);
      if (opens === undefined) return;
      emit(" ", line);
      skipping = opens.name;
      rest = rest.slice(opens.at + `\\begin{${opens.name}}`.length);
    }
  };

  const readFileLines = (file: string, sourceLines: string[], base: number, stack: string[]): { line: number; reason: string } | null => {
    for (const [index, raw] of sourceLines.entries()) {
      const line = base + index + 1;
      const inSkipped = skipping !== null;
      const cut = inSkipped ? -1 : commentStart(raw);
      const content = cut < 0 ? raw : raw.slice(0, cut);
      let failure: { line: number; reason: string } | null = null;
      emitSkipping(content, line, (written, at) => {
        failure ??= include(written, at, stack);
      });
      if (failure) return failure;
      if (cut >= 0) {
        const tag = CLAIM_TAG.exec(raw.slice(cut + 1));
        if (tag) {
          const ids = tag[1]!.split(",").map((id) => id.trim());
          if (ids.some((id) => id === "")) return { line, reason: `the claim tag ${JSON.stringify(raw.slice(cut).trim())} in ${file} has an empty id: write % claim: <id>, ids comma-separated` };
          if (tags.length > TAG_LIMIT) return { line, reason: `the paper holds more than ${TAG_LIMIT} claim tags` };
          emit(String.fromCharCode(TAG_BASE + tags.length), line);
          tags.push({ ids, line });
        }
        if (content.trim() === "" && !inSkipped) continue;
      }
      emit("\n", line);
    }
    return null;
  };

  const include = (written: string, line: number, stack: string[]): { line: number; reason: string } | null => {
    const file = latexPathOf(paper, written, ".tex");
    if (file === null) {
      includes.push({ file: written.trim(), line, problem: "missing", chain: [...stack, written.trim()] });
      return null;
    }
    if (stack.includes(file)) {
      includes.push({ file, line, problem: "cycle", chain: [...stack.slice(stack.indexOf(file)), file] });
      return null;
    }
    const text = readFile(file);
    if (text === undefined) {
      includes.push({ file, line, problem: "missing", chain: [...stack, file] });
      return null;
    }
    expanded += text.length + 1;
    if (expanded > EXPANDED_LIMIT) return { line, reason: tooLarge(`at the \\input of ${file}`) };
    if (!read.includes(file)) read.push(file);
    const fileLines = text.split(/\r?\n/);
    const base = nextBase;
    nextBase += fileLines.length;
    files.push({ file, from: base + 1, to: base + fileLines.length, offset: base });
    const outerSkipping = skipping;
    skipping = null;
    const failure = readFileLines(file, fileLines, base, [...stack, file]);
    skipping = outerSkipping;
    emit(" ", line);
    return failure;
  };

  if (expanded > EXPANDED_LIMIT) return { ok: false, error: { line: 0, reason: tooLarge(`in ${paper}`) } };
  const failure = readFileLines(paper, mainLines, 0, [paper]);
  if (failure) return { ok: false, error: failure };
  return { ok: true, stream: { text: out.chars.join(""), lines: out.lines, tags, files, includes, read, lastLine: nextBase } };
}

const BIB_ENTRY = /@(\w+)\s*[{(]\s*([^,\s]+)\s*,/g;
const NOT_ENTRIES = new Set(["comment", "string", "preamble"]);

/** The entry keys of a .bib file with the line of each, in file order. */
export function bibKeys(text: string): { key: string; line: number }[] {
  const keys: { key: string; line: number }[] = [];
  let line = 1;
  let counted = 0;
  for (const match of text.matchAll(BIB_ENTRY)) {
    for (; counted < match.index; counted++) if (text.charCodeAt(counted) === 0x0a) line++;
    if (NOT_ENTRIES.has(match[1]!.toLowerCase())) continue;
    keys.push({ key: match[2]!, line });
  }
  return keys;
}
