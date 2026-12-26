// A page's HTML as the markdown its vendor writes: the headings, tables, tabs and folded blocks the readers look for,
// and the paragraphs. Only archived copies need it, so one reader serves both forms of a page. A page comes from outside,
// so it is read token by token from left to right, in time linear in its length whatever it holds, and no part of it is
// deleted first: what is left on both sides of a deleted piece can form a new tag.
import { decode } from "./google.ts";

/** Code points a page adds to a heading's link, which show nothing. */
const INVISIBLE = /[\u200b\ufeff]/g;
/** Elements whose content is no text of the page. */
const HIDDEN = new Set(["script", "style", "svg", "template", "noscript"]);
/** Sticky, so each is tried at one place only. */
const TAG = /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/iy;
const TAG_START = /<\/?[a-z]/iy;
/** The start of a tag or a comment that another "<" cuts short. As text, it could form a tag with what comes after that one. */
const CUT_START = /<(?:\/|!-?)?(?=<)/y;
const FIRST_TAG = /<(?:!doctype html|html)\b/iy;
const SPACE = /\s*/y;
const COMMENT = "<!--";
const COMMENT_END = "-->";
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

type Token = { text: string } | { name: string; closes: boolean; attributes: string };

/**
 * The page's text and tags in order, without its comments and the content of the hidden elements. As a browser reads it,
 * a comment or a tag that never closes takes in the rest of the page. A hidden element that never closes hides nothing.
 */
function* tokensOf(html: string): Generator<Token> {
  /** The hidden elements that no longer close from here on, so their end is looked for once. */
  const unclosed = new Set<string>();
  let at = 0;
  while (at < html.length) {
    if (html[at] !== "<") {
      const next = html.indexOf("<", at);
      const end = next < 0 ? html.length : next;
      yield { text: html.slice(at, end) };
      at = end;
    } else if (html.startsWith(COMMENT, at)) {
      const end = html.indexOf(COMMENT_END, at + COMMENT.length);
      if (end < 0) return;
      at = end + COMMENT_END.length;
    } else if (matchAt(TAG_START, html, at)) {
      const tag = matchAt(TAG, html, at);
      if (!tag) return;
      at += tag[0].length;
      const name = tag[2]!.toLowerCase();
      const closes = tag[1] === "/";
      if (HIDDEN.has(name) && !closes && !unclosed.has(name)) {
        const closing = new RegExp(`</${name}\\s*>`, "gi");
        closing.lastIndex = at;
        if (closing.test(html)) {
          at = closing.lastIndex;
          continue;
        }
        unclosed.add(name);
      }
      yield { name, closes, attributes: tag[3]! };
    } else if (matchAt(CUT_START, html, at)) {
      at = CUT_START.lastIndex;
    } else {
      yield { text: "<" };
      at++;
    }
  }
}

/** The elements of one of these names, each from its opening tag to its first closing one. One that has no end is left out. */
export function elementsOf(html: string, names: readonly string[]): { name: string; attributes: string; content: string }[] {
  const found: { name: string; attributes: string; content: string }[] = [];
  const opening = new RegExp(`<(${names.join("|")})(?=[\\s>])`, "g");
  const unclosed = new Set<string>();
  for (let start = opening.exec(html); start; start = opening.exec(html)) {
    const name = start[1]!;
    if (unclosed.has(name)) continue;
    const inside = html.indexOf(">", opening.lastIndex) + 1;
    const end = html.indexOf(`</${name}>`, inside);
    if (inside === 0 || end < 0) {
      unclosed.add(name);
      continue;
    }
    found.push({ name, attributes: html.slice(opening.lastIndex, inside - 1), content: html.slice(inside, end) });
    opening.lastIndex = end;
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
    const end = text.indexOf(COMMENT_END, at + COMMENT.length);
    if (end < 0) return false;
    at = afterSpace(end + COMMENT_END.length);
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
