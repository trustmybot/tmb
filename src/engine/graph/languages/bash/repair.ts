// A repair of one gap of tree-sitter-bash 0.25 (trustmybot/tmb#141). bash takes any compound command
// as a function's body (Bash Reference Manual, "Shell Functions"), but the grammar takes only `{ }`,
// `( )`, `[[ ]]`, `(( ))` and `if`. A function whose body is a `for`, `select`, `while`, `until` or
// `case` command is an error in the tree, and the function is lost:
//
//   each() for x in "$@"; do echo "$x"; done
//
// The repair finds each such head, `name()`, `function name` or `function name()` followed by one of
// those keywords, in the grammar's own tokens around an error, and parses the file again with the heads
// left out of the text tree-sitter reads. The body then parses as the command it is, at its own lines
// and columns, and the head is kept beside the tree for the extractor to name the body's function. The
// second tree is kept only when it has no more errors than the first.
import type { Node, Parser, Point, Range, Tree } from 'web-tree-sitter';

/** A function definition whose body the grammar does not take: its name, where it starts, and where its body starts. */
export interface Head {
  name: string;
  startIndex: number;
  start: Point;
  bodyStart: number;
  bodyPoint: Point;
}

const BODY_KEYWORDS = new Set(['for', 'select', 'while', 'until', 'case']);
// bash's reserved words (Bash Reference Manual, "Reserved Words"), which no function head starts with.
const RESERVED = new Set(['if', 'then', 'elif', 'else', 'fi', 'time', 'for', 'in', 'until', 'while', 'do', 'done', 'case', 'esac', 'coproc', 'select', 'function', '{', '}', '[[', ']]', '!']);
// A word with no quote, expansion or operator in it, as a function name is written.
const FUNCTION_NAME = /^[^\s$`'"\\;&|<>(){}]+$/;

const headsOf = new WeakMap<Tree, Map<number, Head>>();

/** The heads a repaired tree was parsed without, by the start of each one's body; empty for any other tree. */
export function repairedHeads(root: Node): ReadonlyMap<number, Head> {
  return headsOf.get(root.tree) ?? new Map();
}

function errorCount(node: Node): number {
  if (!node.hasError) return 0;
  let n = node.isError || node.isMissing ? 1 : 0;
  for (const child of node.children) if (child) n += errorCount(child);
  return n;
}

type Token = { node: Node; inError: boolean };

// The tree's tokens in order, comments and zero-width ones left out, each with whether it lies in an error.
function tokens(node: Node, inError: boolean, out: Token[]): Token[] {
  const err = inError || node.isError || node.isMissing;
  if (node.childCount === 0) {
    if (node.type !== 'comment' && node.endIndex > node.startIndex) out.push({ node, inError: err });
  } else {
    for (const child of node.children) if (child) tokens(child, err, out);
  }
  return out;
}

function headsIn(root: Node): Head[] {
  const found: Head[] = [];
  const toks = tokens(root, false, []);
  toks.forEach((keyword, i) => {
    if (!BODY_KEYWORDS.has(keyword.node.text)) return;
    let at = i - 1;
    const parens = toks[at]?.node.text === ')' && toks[at - 1]?.node.text === '(';
    if (parens) at -= 2;
    const name = toks[at];
    if (!name || !FUNCTION_NAME.test(name.node.text) || RESERVED.has(name.node.text)) return;
    const keywordBefore = toks[at - 1]?.node.text === 'function' ? toks[at - 1] : undefined;
    if (!keywordBefore && !parens) return;
    const head = toks.slice(keywordBefore ? at - 1 : at, i + 1);
    if (!head.some((t) => t.inError)) return;
    const first = head[0]!.node;
    found.push({ name: name.node.text, startIndex: first.startIndex, start: first.startPosition, bodyStart: keyword.node.startIndex, bodyPoint: keyword.node.startPosition });
  });
  return found;
}

// The file's text but the heads, from each head's first token to its body's first.
function outside(heads: readonly Head[]): Range[] {
  const ranges: Range[] = [];
  let from = { index: 0, point: { row: 0, column: 0 } };
  for (const h of [...heads].sort((a, b) => a.bodyStart - b.bodyStart)) {
    ranges.push({ startIndex: from.index, startPosition: from.point, endIndex: h.startIndex, endPosition: h.start });
    from = { index: h.bodyStart, point: h.bodyPoint };
  }
  ranges.push({ startIndex: from.index, startPosition: from.point, endIndex: 0xffffffff, endPosition: { row: 0xffffffff, column: 0xffffffff } });
  return ranges;
}

/** The file's tree, repaired as above when that leaves no more errors, with the text it was parsed from. The caller deletes the tree. */
export function parseRepaired(parser: Parser, src: string): { tree: Tree; src: string } | null {
  const first = parser.parse(src);
  if (!first || !first.rootNode.hasError) return first ? { tree: first, src } : null;
  const original = first.rootNode;
  const found = new Map<number, Head>();
  let tree = first;
  while (tree.rootNode.hasError) {
    const fresh = headsIn(tree.rootNode).filter((h) => !found.has(h.bodyStart));
    if (fresh.length === 0) break;
    for (const h of fresh) found.set(h.bodyStart, h);
    const next = parser.parse(src, null, { includedRanges: outside([...found.values()]) });
    if (!next) break;
    if (tree !== first) tree.delete();
    tree = next;
  }
  if (tree === first) return { tree, src };
  if (errorCount(tree.rootNode) > errorCount(original)) {
    tree.delete();
    return { tree: first, src };
  }
  first.delete();
  headsOf.set(tree, found);
  return { tree, src };
}
