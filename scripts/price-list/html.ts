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
const COMMENT = "<!--";
const COMMENT_END = /--!?>/g;
/** Tags that stand inside a line of text; any other one ends the line. */
const INLINE = new Set(["a", "b", "strong", "em", "i", "span", "code", "s", "del", "sup", "sub", "small", "button"]);

type Cell = { text: string; colspan: number; rowspan: number };

const attribute = (attributes: string, name: string): string | null => new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "i").exec(attributes)?.[1] ?? null;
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
  COMMENT_END.lastIndex = at + COMMENT.length;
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

type Token = { text: string } | { name: string; closes: boolean; attributes: string };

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
 * The page's text and tags in order, without its comments and the content of the hidden elements. A comment, a tag or a
 * hidden element that never closes is text, so a price reader sees it; a space after its "<" keeps it from forming a tag
 * with what follows.
 */
function* tokensOf(html: string): Generator<Token> {
  const ends = tagEnds(html);
  /** The comments and hidden elements that no longer close from here on, so their end is looked for once. */
  const unclosed = new Set<string>();
  /** Where the part that starts here and is not shown ends, or -1 when none starts here. */
  const hiddenEnd = (at: number): number => {
    const name = html.startsWith(COMMENT, at) ? COMMENT : matchAt(HIDDEN, html, at)?.[1]!.toLowerCase();
    if (name === undefined || unclosed.has(name)) return -1;
    const end = name === COMMENT ? commentEnd(html, at) : (endTag(html, name, at + 1 + name.length)?.end ?? -1);
    if (end < 0) unclosed.add(name);
    return end;
  };
  let at = 0;
  while (at < html.length) {
    if (html[at] !== "<") {
      const next = html.indexOf("<", at);
      const end = next < 0 ? html.length : next;
      yield { text: html.slice(at, end) };
      at = end;
      continue;
    }
    const shownFrom = hiddenEnd(at);
    if (shownFrom >= 0) {
      at = shownFrom;
      continue;
    }
    const tag = matchAt(TAG_NAME, html, at);
    const attributesFrom = at + (tag?.[0].length ?? 0);
    const end = tag ? ends[attributesFrom]! : -1;
    if (tag && end >= 0) {
      yield { name: tag[2]!.toLowerCase(), closes: tag[1] === "/", attributes: html.slice(attributesFrom, end) };
      at = end + 1;
    } else {
      yield { text: matchAt(MARKUP_START, html, at) ? "< " : "<" };
      at++;
    }
  }
}

/** The elements of one of these names, each from its opening tag to its first closing one. One that has no end is left out; a tag of theirs that another tag cuts short throws. */
export function elementsOf(html: string, names: readonly string[]): { name: string; attributes: string; content: string }[] {
  const found: { name: string; attributes: string; content: string }[] = [];
  const opening = new RegExp(`<(${names.join("|")})(?=[\\s>])`, "g");
  const unclosed = new Set<string>();
  for (let start = opening.exec(html); start; start = opening.exec(html)) {
    const name = start[1]!;
    if (unclosed.has(name)) continue;
    const inside = html.indexOf(">", opening.lastIndex) + 1;
    const closing = inside === 0 ? null : endTag(html, name, inside);
    if (!closing) {
      unclosed.add(name);
      continue;
    }
    const attributes = html.slice(opening.lastIndex, inside - 1);
    if (attributes.includes("<")) throw new Error(`cannot tell where a tag ends: <${name}${attributes.slice(0, 80)}`);
    const endText = html.slice(closing.start, closing.end);
    if (endText.includes("<", 1)) throw new Error(`cannot tell where a tag ends: ${endText.slice(0, 80)}`);
    found.push({ name, attributes, content: html.slice(inside, closing.start) });
    opening.lastIndex = closing.end;
  }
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
  const span = (attributes: string, name: string): number => Math.max(1, Number(attribute(attributes, name) ?? 1) || 1);

  for (const token of tokensOf(html)) {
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
        cells?.push({ text: "", colspan: span(attributes, "colspan"), rowspan: span(attributes, "rowspan") });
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
