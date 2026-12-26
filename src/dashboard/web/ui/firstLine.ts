import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type MarkdownNode = { type: string; value?: string; alt?: string | null; children?: MarkdownNode[] };

/** Nodes the page draws nothing for in the place they stand. */
const NOT_DRAWN: ReadonlySet<string> = new Set(['html', 'definition', 'footnoteDefinition', 'footnoteReference', 'thematicBreak']);
/** Blocks whose children each start a line of their own; a table's rows do, its cells stand side by side. */
const HOLDS_LINES: ReadonlySet<string> = new Set(['root', 'blockquote', 'list', 'listItem', 'table']);

function textOf(node: MarkdownNode): string {
  if (NOT_DRAWN.has(node.type)) return '';
  if (node.type === 'break') return '\n';
  if (node.children) return node.children.map(textOf).join(node.type === 'tableRow' ? ' ' : '');
  return node.value ?? node.alt ?? '';
}

type Line = { text: string; isHeading: boolean };

function linesOf(node: MarkdownNode): Line[] {
  if (HOLDS_LINES.has(node.type)) return (node.children ?? []).flatMap(linesOf);
  return textOf(node).split('\n').map((text) => ({ text: text.trim(), isHeading: node.type === 'heading' })).filter(({ text }) => text !== '');
}

/** The first line of a Markdown text as plain text, with none of its marks; after a heading, the line under it too. Empty when the text shows nothing. */
export function firstLine(markdown: string): string {
  let lines: Line[] = [];
  const read = () => (tree: MarkdownNode) => {
    lines = linesOf(tree);
  };
  ReactMarkdown({ children: markdown, remarkPlugins: [remarkGfm, read] });
  const [first, second] = lines;
  if (first === undefined) return '';
  return first.isHeading && second !== undefined && !second.isHeading ? `${first.text}: ${second.text}` : first.text;
}
