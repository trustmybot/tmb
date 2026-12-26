// A page's HTML as the markdown its vendor writes: the headings, tables, tabs and folded blocks the readers look for,
// and the paragraphs. Only archived copies need it, so one reader serves both forms of a page.
import { decode } from "./google.ts";

/** Code points a page adds to a heading's link, which show nothing. */
const INVISIBLE = /[\u200b\ufeff]/g;
const DROPPED = /<!--[\s\S]*?-->|<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1\s*>/gi;
const TOKEN = /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</gi;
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

export const isHtml = (text: string): boolean => /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype html|html)\b/i.test(text);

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

  for (const [token, slash, tag, attributes = ""] of html.replace(DROPPED, "").matchAll(TOKEN)) {
    const name = tag?.toLowerCase();
    const closes = slash === "/";
    if (name === undefined) text += token;
    else if (name === "s" || name === "del") text += "~~";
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
