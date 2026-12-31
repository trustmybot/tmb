// A page's HTML as the markdown its vendor writes: the headings, tables, tabs and folded blocks the readers look for,
// and the paragraphs. Only archived copies need it, so one reader serves both forms of a page. A page comes from outside,
// so it is read token by token from left to right, in time linear in its length whatever it holds, and no part of it is
// deleted first: what is left on both sides of a deleted piece can form a new tag.
import { decode } from "./google.ts";

/** Code points a page adds to a heading's link, which show nothing. */
const INVISIBLE = /[\u200b\ufeff]/g;
/** Elements whose content is no text of the page. Sticky, as those below, so each is tried at one place only. */
const HIDDEN = /<(script|style|svg|template|noscript)(?![a-z0-9-])/iy;
const TAG_NAME = /<(\/?)([a-z][a-z0-9-]*)/iy;
/** A "<" that starts a tag or a comment, or would with what comes after the next "<". */
const MARKUP_START = /<(?=\/?[a-z]|!--|(?:\/|!-?)?<)/iy;
const FIRST_TAG = /<(?:!doctype html|html)\b/iy;
const SPACE = /\s*/y;
export const COMMENT = "<!--";
const COMMENT_END = /--!?>/g;
/** Tags that stand inside a line of text; any other one ends the line. */
const INLINE = new Set(["a", "b", "strong", "em", "i", "span", "code", "s", "del", "sup", "sub", "small", "button"]);

/** A whole value of an attribute in quotes. */
const QUOTED_VALUE = /=\s*(?:"[^"]*"|'[^']*')/g;
/**
 * The most columns or rows a cell may span. The saved pages use up to 6, and a table of prices has no use for a hundred;
 * without a limit, a few characters would ask for any number of cells.
 */
export const MAX_SPAN = 100;

type Cell = { text: string; colspan: number; rowspan: number };

const attribute = (attributes: string, name: string): string | null => new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "i").exec(attributes)?.[1] ?? null;
/** How many columns or rows a cell spans, 1 when it does not say; more than the limit throws. A markdown page writes the number in braces. */
export function spanOf(attributes: string, side: "colspan" | "rowspan"): number {
  const span = Number(new RegExp(`(?:^|\\s)${side}=["{](\\d+)`, "i").exec(attributes)?.[1] ?? 1);
  if (span > MAX_SPAN) throw new Error(`cannot read a table: a cell spans ${span} ${side === "colspan" ? "columns" : "rows"}, more than ${MAX_SPAN}`);
  return Math.max(1, span);
}

/** The text with its numbered entities decoded as well: each once, as decode does. */
const plain = (text: string): string =>
  decode(text.replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (entity, hex?: string, digits?: string) => {
    const point = hex ? parseInt(hex, 16) : Number(digits);
    return point === 0x26 || point > 0x10ffff ? entity : String.fromCodePoint(point);
  }).replace(/&nbsp;/g, " "));
const oneLine = (text: string): string => plain(text).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();

const matchAt = (sticky: RegExp, text: string, at: number): RegExpExecArray | null => {
  sticky.lastIndex = at;
  return sticky.exec(text);
};

/** Where the comment that opens here ends, as in a browser, or -1 when it never closes. */
function commentEnd(html: string, at: number): number {
  // "<!-->" and "<!--->" are whole comments.
  const isEmpty = html.startsWith(">", at + COMMENT.length) || html.startsWith("->", at + COMMENT.length);
  COMMENT_END.lastIndex = at + (isEmpty ? 2 : COMMENT.length);
  return COMMENT_END.test(html) ? COMMENT_END.lastIndex : -1;
}

/** The first end tag of this name from here on, as a browser finds it: in any case, with spaces or attributes. Null when there is no whole one. */
function endTag(html: string, name: string, from: number): { start: number; end: number } | null {
  const closing = new RegExp(`</${name}(?=[\\s/>])`, "gi");
  closing.lastIndex = from;
  const start = closing.exec(html)?.index;
  const end = start === undefined ? 0 : html.indexOf(">", closing.lastIndex) + 1;
  return start === undefined || end === 0 ? null : { start, end };
}

/**
 * A text, a tag, or a comment or hidden element as one part, with its place in the page. `cut` is set on the "<" of a tag
 * or a comment that never closes, and names it.
 */
type Token = { start: number; end: number } & ({ text: string; cut?: string } | { hidden: string } | { name: string; closes: boolean; attributes: string });

/** The error for a tag or a comment whose end cannot be told, so neither can which text it hides. */
export const unknownEnd = (html: string, at: number): Error => new Error(`cannot tell where a tag ends: ${html.slice(at, at + 80)}`);

/**
 * For each place in a tag, outside its quotes: where the ">" is that ends the tag, or -1 when there is none before the
 * next "<" outside quotes. Read once, from the end.
 */
function tagEnds(html: string): Int32Array {
  const ends = new Int32Array(html.length + 1).fill(-1);
  /** Where the next quote of each kind is. */
  const next: Record<string, number> = { '"': -1, "'": -1 };
  for (let at = html.length - 1; at >= 0; at--) {
    const char = html[at]!;
    const closing = next[char];
    if (char === ">") ends[at] = at;
    else if (char === "<") continue;
    else if (closing === undefined) ends[at] = ends[at + 1]!;
    else {
      if (closing >= 0) ends[at] = ends[closing + 1]!;
      next[char] = at;
    }
  }
  return ends;
}

/**
 * The page's parts in order. A comment, a tag or a hidden element that never closes is text, so a price reader sees it; a
 * space after its "<" keeps it from forming a tag with what follows. A tag that a stray quote carries over another one throws.
 */
export function* tokensOf(html: string): Generator<Token> {
  const ends = tagEnds(html);
  /** The comments and hidden elements that no longer close from here on, so their end is looked for once. */
  const unclosed = new Set<string>();
  /** Where the part that starts here and is not shown ends, or -1 when none starts here. */
  const hiddenEnd = (at: number): number => {
    const name = html.startsWith(COMMENT, at) ? COMMENT : matchAt(HIDDEN, html, at)?.[1]!.toLowerCase();
    if (name === undefined || unclosed.has(name)) return -1;
    // Only an svg can close itself; a "/" at the end of another one's tag says nothing.
    const tagEnd = name === "svg" ? ends[at + 1 + name.length]! : -1;
    if (tagEnd >= 0 && html[tagEnd - 1] === "/") return tagEnd + 1;
    const end = name === COMMENT ? commentEnd(html, at) : (endTag(html, name, at + 1 + name.length)?.end ?? -1);
    if (end < 0) unclosed.add(name);
    return end;
  };
  let at = 0;
  while (at < html.length) {
    if (html[at] !== "<") {
      const next = html.indexOf("<", at);
      const end = next < 0 ? html.length : next;
      yield { start: at, end, text: html.slice(at, end) };
      at = end;
      continue;
    }
    const shownFrom = hiddenEnd(at);
    if (shownFrom >= 0) {
      yield { start: at, end: shownFrom, hidden: html.startsWith(COMMENT, at) ? COMMENT : "element" };
      at = shownFrom;
      continue;
    }
    const tag = matchAt(TAG_NAME, html, at);
    const attributesFrom = at + (tag?.[0].length ?? 0);
    const end = tag ? ends[attributesFrom]! : -1;
    if (tag && end >= 0) {
      const attributes = html.slice(attributesFrom, end);
      if (/[<>]/.test(attributes) && /[<>]/.test(attributes.replace(QUOTED_VALUE, ""))) throw unknownEnd(html, at);
      yield { start: at, end: end + 1, name: tag[2]!.toLowerCase(), closes: tag[1] === "/", attributes };
      at = end + 1;
    } else {
      const cut = html.startsWith(COMMENT, at) ? COMMENT : tag?.[2]!.toLowerCase();
      yield { start: at, end: at + 1, text: matchAt(MARKUP_START, html, at) ? "< " : "<", cut };
      at++;
    }
  }
}

/**
 * The elements of one of these names (lower case), each from its opening tag to its first closing one, outside comments,
 * attributes and hidden elements. One that has no end, or another of them inside, throws; so does a tag of theirs that never closes.
 */
export function elementsOf(html: string, names: readonly string[]): { name: string; attributes: string; content: string }[] {
  const found: { name: string; attributes: string; content: string }[] = [];
  let open: { name: string; attributes: string; start: number; inside: number } | null = null;
  const withoutEnd = (at: number): Error => new Error(`cannot tell where an element ends: ${html.slice(at, at + 80)}`);
  for (const token of tokensOf(html)) {
    if ("hidden" in token) continue;
    if ("text" in token) {
      if (token.cut !== undefined && names.includes(token.cut)) throw unknownEnd(html, token.start);
      continue;
    }
    const { name, closes, attributes, start, end } = token;
    if (!names.includes(name)) continue;
    if (!closes) {
      if (open) throw withoutEnd(open.start);
      open = { name, attributes, start, inside: end };
    } else if (open?.name === name) {
      found.push({ name, attributes: open.attributes, content: html.slice(open.inside, start) });
      open = null;
    }
  }
  if (open) throw withoutEnd(open.start);
  return found;
}

/** A table's rows with a cell that spans several written in each of them, as the markdown pages do. */
function spread(rows: readonly Cell[][]): string[][] {
  const grid: string[][] = rows.map(() => []);
  rows.forEach((cells, r) => {
    let column = 0;
    for (const { text, colspan, rowspan } of cells) {
      while (grid[r]![column] !== undefined) column++;
      for (let down = 0; down < rowspan && r + down < rows.length; down++) for (let right = 0; right < colspan; right++) grid[r + down]![column + right] = text;
      column += colspan;
    }
  });
  return grid;
}

/** Whether the first tag, after any comments, is that of an HTML page. */
export function isHtml(text: string): boolean {
  const afterSpace = (from: number): number => from + matchAt(SPACE, text, from)![0].length;
  let at = afterSpace(0);
  while (text.startsWith(COMMENT, at)) {
    const end = commentEnd(text, at);
    if (end < 0) return false;
    at = afterSpace(end);
  }
  return matchAt(FIRST_TAG, text, at) !== null;
}

/** A page in either form as markdown. */
export const asMarkdown = (text: string): string => (isHtml(text) ? htmlToMarkdown(text) : text);

export function htmlToMarkdown(html: string): string {
  const lines: string[] = [];
  const tabNames = new Map<string, string>();
  let text = "";
  /** How many folded blocks and tabs the text is in, each a block quote; and for each open div, whether it is a tab. */
  let nested = 0;
  const divs: boolean[] = [];
  let rows: Cell[][] | null = null;
  let tab: string | null = null;
  const put = (line: string): void => void lines.push(`${"> ".repeat(nested)}${line}`);
  const endLine = (mark = ""): void => {
    const line = oneLine(text);
    text = "";
    if (line !== "") put(`${mark}${line}`);
  };

  for (const token of tokensOf(html)) {
    if ("hidden" in token) continue;
    if ("text" in token) {
      text += token.text;
      continue;
    }
    const { name, closes, attributes } = token;
    if (name === "s" || name === "del") text += "~~";
    else if (name === "code") text += "`";
    else if (name === "br" || (name === "a" && !closes)) text += " ";
    else if (rows) {
      const cells = rows.at(-1);
      if (name === "tr" && !closes) rows.push([]);
      else if ((name === "td" || name === "th") && !closes) {
        text = "";
        cells?.push({ text: "", colspan: spanOf(attributes, "colspan"), rowspan: spanOf(attributes, "rowspan") });
      } else if (name === "td" || name === "th") {
        const cell = cells?.at(-1);
        if (cell) cell.text = oneLine(text).replaceAll("|", "\\|");
        text = "";
      } else if (name === "table" && closes) {
        const [head, ...body] = spread(rows.filter((row) => row.length > 0));
        rows = null;
        text = "";
        if (head) for (const row of [head, head.map(() => "---"), ...body]) put(`| ${row.join(" | ")} |`);
        put("");
      } else if (!INLINE.has(name)) text += " ";
    } else if (name === "table") {
      endLine();
      rows = [];
    } else if (/^h[1-6]$/.test(name)) endLine(closes ? `${"#".repeat(Number(name[1]))} ` : "");
    else if (name === "li" && !closes && attribute(attributes, "role") === "tab") {
      endLine();
      tab = attribute(attributes, "id");
    } else if (name === "li" && closes && tab !== null) {
      tabNames.set(tab, oneLine(text));
      text = "";
      tab = null;
    } else if (tab === null && !INLINE.has(name)) {
      endLine();
      if (name === "details") nested = Math.max(0, nested + (closes ? -1 : 1));
      if (!closes && /-accordion-title$/.test(attribute(attributes, "id") ?? "")) text = "[accordion] ";
      const panel = !closes && attribute(attributes, "role") === "tabpanel" ? tabNames.get(attribute(attributes, "aria-labelledby") ?? "") : undefined;
      if (name === "div" && !closes) divs.push(panel !== undefined);
      if (name === "div" && closes && divs.pop()) nested = Math.max(0, nested - 1);
      if (panel !== undefined) {
        nested++;
        put(`[tab] ${panel}`);
      }
    }
  }
  endLine();
  return `${lines.join("\n")}\n`;
}
