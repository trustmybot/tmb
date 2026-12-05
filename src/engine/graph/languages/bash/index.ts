// bash and sh, read through tree-sitter: functions, the commands they run and the files they source.
import bashWasm from 'tree-sitter-bash/tree-sitter-bash.wasm' with { type: 'file' };
import { basename } from 'node:path';
import type { Node } from 'web-tree-sitter';
import { type Collector, type LanguageModule, NODE_LABELS } from '../contract.ts';
import { docOf, named, normalizedHash, spliced, syntaxTree } from '../kit.ts';
import { SQL_HOLE, sqlInCode } from '../sql/index.ts';
import { parseRepaired, repairedHeads } from './repair.ts';

// What the shell puts in a string or a here-document when it runs (Bash Reference Manual, "Shell
// Expansions"): each is a value the code does not state.
const EXPANSIONS = new Set(['expansion', 'simple_expansion', 'command_substitution', 'arithmetic_expansion', 'process_substitution']);

// A string's value as SQL reads it (CODE_GRAPH.md, "Data sources"): a double-quoted string or a
// here-document with each expansion as SQL_HOLE, a single-quoted string as written.
function stringValue(node: Node): string {
  if (node.type === 'raw_string') return node.text.slice(1, -1);
  const quoted = node.type === 'string' ? 1 : 0;
  return spliced(node, quoted, node.text.length - quoted, (c) => (EXPANSIONS.has(c.type) ? SQL_HOLE : null));
}

const SH_BUILTINS = new Set(
  'echo printf local export declare readonly return exit set unset shift cd test [ [[ true false read eval exec trap wait source . if then else fi for do done while case esac cat grep sed awk tr cut head tail sort uniq wc mkdir rm cp mv ln chmod touch date sleep command type jq git basename dirname xargs find tee env mktemp pwd kill ps sqlite3 node bash sh python3 curl gh'.split(
    ' ',
  ),
);

function stripQuotes(s: string): string {
  return s.replace(/^["']|["']$/g, '');
}

// bash has one flat function namespace: a function defined anywhere, even inside another, is a
// function of the whole shell once its definition runs (Bash Reference Manual, "Shell Functions"),
// so every function's parent is its file. The edges written in its body are its own.
function extractBash(root: Node, out: Collector, moduleSymbol: number): void {
  const heads = new Map(repairedHeads(root));
  const fn = (name: string, startLine: number, node: Node): number =>
    out.symbol({
      kind: NODE_LABELS.function,
      qualified_name: name,
      signature: `${name}()`,
      doc: docOf(node),
      start_line: startLine,
      end_line: node.endPosition.row + 1,
      body_hash: normalizedHash(node),
      exported: 1,
      parent: moduleSymbol,
    });
  const visit = (node: Node, scope: number): void => {
    let inner = scope;
    const t = node.type;
    const head = t === 'program' ? undefined : heads.get(node.startIndex);
    if (head) {
      // The body of a function whose head the repair left out: its outermost node.
      heads.delete(node.startIndex);
      inner = fn(head.name, head.start.row + 1, node);
    }
    if (t === 'function_definition') {
      const n = node.childForFieldName('name')?.text;
      if (n) inner = fn(n, node.startPosition.row + 1, node);
    } else if (t === 'command') {
      const nameNode = node.childForFieldName('name');
      const name = nameNode?.text;
      const args = named(node)
        .filter((c) => c.type !== 'command_name')
        .map((c) => stripQuotes(c.text));
      const line = node.startPosition.row + 1;
      if (name === 'source' || name === '.') {
        if (args[0]) out.edge(scope, 'sources', basename(args[0]), line);
      } else if (name && /\.sh$/.test(name)) out.edge(scope, 'runs', basename(name), line);
      else if ((name === 'bash' || name === 'sh') && args[0] && /\.sh$/.test(args[0])) {
        out.edge(scope, 'runs', basename(args[0]), line);
      } else if (name && /^[A-Za-z_][\w-]*$/.test(name) && !SH_BUILTINS.has(name)) {
        // Placed where the command's name is written, as every call is.
        out.edge(scope, 'calls', name, line, null, undefined, undefined, undefined, nameNode!.startIndex);
      }
    } else if (t === 'string' || t === 'raw_string' || t === 'heredoc_body') {
      sqlInCode(stringValue(node), scope, node.startPosition.row + 1, node.endPosition.row + 1, out);
    }
    for (const c of named(node)) visit(c, inner);
  };
  visit(root, moduleSymbol);
}

export const bash: LanguageModule = {
  name: 'bash',
  linguist: ['Shell'],
  endings: ['.sh', '.bash'],
  grammar: bashWasm,
  comment: 'hash',
  parse: parseRepaired,
  extract: (file, out) => extractBash(syntaxTree(file), out, file.module),
};
