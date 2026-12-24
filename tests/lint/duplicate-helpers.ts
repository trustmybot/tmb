// The test helpers written twice, for duplicate-helpers.test.ts. It reads the source as TypeScript
// syntax, takes each top-level function (a declaration, or a const that holds an arrow function or a
// function expression) and compares the tokens of the bodies, so whitespace, comments, the
// function's name and its parameter list do not count.
//
// What it cannot see: a near copy, whose body differs in any token (a renamed variable, another
// message, a missing semicolon or trailing comma); a function nested in a `describe` block or
// another function; a method of a class or an object; a helper made by a call, such as
// `const f = curry(g)`; and repeated setup that is not a function.
import ts from "typescript5";

/**
 * A body of fewer tokens is left out. Such a body is one short expression, such as
 * `({ projectDir: project })` or a path join over the file's own variables, where the call of a
 * shared helper is no shorter than the copy it replaces.
 */
export const MIN_TOKENS = 25;

export type Source = { file: string; source: string };
/** One body that more than one file holds: where each copy is, as `file#name`, sorted. */
export type Copies = string[];
/** Copies that stay, and why. */
export type Exception = { copies: Copies; reason: string };

/** The leaf tokens of `node`, joined; comments are not nodes of the tree, or are JSDoc, left out here. */
function tokens(node: ts.Node, tree: ts.SourceFile): string[] {
  if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return [];
  const children = node.getChildren(tree);
  if (children.length > 0) return children.flatMap((child) => tokens(child, tree));
  const text = node.getText(tree);
  return text === "" ? [] : [text];
}

/** The top-level functions of a file, by name, with their bodies. */
function functions(tree: ts.SourceFile): [string, ts.Node][] {
  return tree.statements.flatMap((statement): [string, ts.Node][] => {
    if (ts.isFunctionDeclaration(statement)) return statement.body ? [[statement.name?.text ?? "default", statement.body]] : [];
    if (!ts.isVariableStatement(statement)) return [];
    return statement.declarationList.declarations.flatMap(({ name, initializer }): [string, ts.Node][] =>
      initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) ? [[name.getText(tree), initializer.body]] : [],
    );
  });
}

/** Each body of at least MIN_TOKENS tokens that two or more of `sources` hold. */
export function duplicateHelpers(sources: Source[]): Copies[] {
  const bodies = new Map<string, { file: string; name: string }[]>();
  for (const { file, source } of sources) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const [name, body] of functions(tree)) {
      const found = tokens(body, tree);
      if (found.length < MIN_TOKENS) continue;
      const key = found.join(" ");
      bodies.set(key, [...(bodies.get(key) ?? []), { file, name }]);
    }
  }
  return [...bodies.values()]
    .filter((places) => new Set(places.map((place) => place.file)).size > 1)
    .map((places) => places.map((place) => `${place.file}#${place.name}`).sort())
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
}

/** The copies no exception covers, and the exceptions that no longer name exactly the copies of one body. */
export function againstExceptions(found: Copies[], exceptions: Exception[]): { unlisted: Copies[]; stale: Exception[] } {
  const same = (a: Copies, b: Copies) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
  return {
    unlisted: found.filter((copies) => !exceptions.some((exception) => same(exception.copies, copies))),
    stale: exceptions.filter((exception) => !found.some((copies) => same(exception.copies, copies))),
  };
}
