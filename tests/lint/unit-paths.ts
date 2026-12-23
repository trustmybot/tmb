// The paths a unit test builds into another module's source, for test-boundaries.test.ts. It reads
// the source text as TypeScript syntax and folds constant path expressions: string literals,
// templates, `+`, `path.join` and `path.resolve`, `import.meta.dir`, the constants of the same
// file, and REPO_ROOT, SRC, CLI_ENTRY and TMB_COMMAND of tests/lib/paths.ts.
//
// What it cannot see: a path built from a value only the run knows (a parameter, a loop variable, a
// function's result, `process.cwd()`) past the part it can fold; a path through a helper in
// tests/lib other than paths.ts, or through a constant imported from another file; segments joined
// by a method such as `.join("/")`; a path written from the repo's root ("src/…") that is not
// given to one of the calls OPENS names, as such a string is data in a test of the code graph or
// the dashboard. Static and dynamic imports of a literal are dependency-cruiser's.
import path from "node:path";
import ts from "typescript5";
import { REPO_ROOT, SRC } from "../lib/paths.ts";

/** What tests/lib/paths.ts exports that names a place in the repo. */
const LIB_PATHS = new Map([["REPO_ROOT", REPO_ROOT], ["SRC", SRC], ["CLI_ENTRY", path.join(SRC, "cli", "index.ts")], ["TMB_COMMAND", path.join(SRC, "cli", "index.ts")]]);

/** The calls that read, load or start the file a string names, from the folder the tests run in: the repo's root. */
const OPENS = /(^|\.)(readFileSync|readFile|readdirSync|existsSync|statSync|spawn|spawnSync|execFileSync|import)$|^Bun\.file$/;

export type Reach = { line: number; module: string; path: string };

/**
 * Where the test file `file` (relative to the repo's root), whose text is `source`, builds a path
 * into src/ outside src/`own`; one reach per line and module.
 */
export function pathReaches(file: string, source: string, own: string): Reach[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const folder = path.join(REPO_ROOT, path.dirname(file));

  const constants = new Map<string, ts.Expression>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) constants.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const folding = new Set<ts.Node>();
  /** The string `node` is at run time, or as much of the front of a path as can be told. */
  const fold = (node: ts.Node): string | undefined => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return fold(node.expression);
    if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)) return node.name.text.startsWith("dir") ? folder : undefined;
    if (ts.isIdentifier(node)) {
      const value = constants.get(node.text);
      if (!value) return LIB_PATHS.get(node.text);
      if (folding.has(value)) return undefined;
      folding.add(value);
      const folded = fold(value);
      folding.delete(value);
      return folded;
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const part = fold(span.expression);
        if (part === undefined) return text;
        text += part + span.literal.text;
      }
      return text;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = fold(node.left);
      return left === undefined ? undefined : left + (fold(node.right) ?? "");
    }
    if (ts.isCallExpression(node) && /^(path\.)?(join|resolve)$/.test(node.expression.getText(tree))) {
      const parts: string[] = [];
      for (const argument of node.arguments) {
        const part = fold(argument);
        if (part === undefined) break;
        parts.push(part);
      }
      if (parts.length === 0) return undefined;
      return node.expression.getText(tree).endsWith("resolve") ? path.resolve(folder, ...parts) : path.join(...parts);
    }
    return undefined;
  };

  /** Whether `node` is what a call reads, loads or starts, alone or in a list: there a path from the repo's root is one. */
  const isOpened = (node: ts.Node): boolean => {
    const argument = ts.isArrayLiteralExpression(node.parent) ? node.parent : node;
    return ts.isCallExpression(argument.parent) && OPENS.test(argument.parent.expression.getText(tree));
  };

  /** The repo path `value`, the string of `node`, names, if it is one in src/. */
  const inSource = (node: ts.Node, value: string): string | undefined => {
    let target: string;
    if (path.isAbsolute(value)) target = path.normalize(value);
    else if (value.startsWith("../") || value.startsWith("./")) target = path.resolve(folder, value);
    else if (value.startsWith("src/") && isOpened(node)) target = path.join(REPO_ROOT, value);
    else return undefined;
    return target === SRC || target.startsWith(SRC + path.sep) ? path.relative(REPO_ROOT, target).split(path.sep).join("/") : undefined;
  };

  const found = new Map<string, Reach>();
  const visit = (node: ts.Node): void => {
    // Imports and exports are dependency-cruiser's, and a type may come from any module.
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportTypeNode(node)) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(node.arguments[0]!)) return;
    const isName = ts.isIdentifier(node) && ((ts.isVariableDeclaration(node.parent) && node.parent.name === node) || (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node));
    const value = !isName && (ts.isExpression(node) || ts.isStringLiteralLike(node)) ? fold(node) : undefined;
    const reached = value === undefined ? undefined : inSource(node, value);
    // "src" alone is how a path into one module starts, so it reaches none itself.
    const module = reached?.split("/")[1];
    if (reached && module !== undefined && module !== own) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      found.set(`${line} ${module}`, { line, module, path: reached });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...found.values()].sort((a, b) => a.line - b.line || a.module.localeCompare(b.module));
}
