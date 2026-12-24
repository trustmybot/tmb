// The reader behind one-definition.test.ts: the top-level UPPER_CASE constants of src/ and the
// value of each that is written out. It reads source texts, so the test can hand it a made-up copy.
import path from "node:path";
import ts from "typescript5";

/** Source text by path from the repo's top, with "/" separators. */
export type Sources = ReadonlyMap<string, string>;

export type Copy = { name: string; files: string[] };

// A step's values are frozen with the step, so a later step repeats them rather than sharing them.
const FROZEN = /^src\/engine\/record\/(upgrade-|schema-v)/;
// The page may not load the engine or the dashboard's server, so it is compared only with itself.
const PAGE = "src/dashboard/web/";
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;

type Module = {
  constants: Map<string, ts.Expression>;
  imports: Map<string, { from: string; name: string }>;
  reExports: { from: string; names: Map<string, string> | null }[];
};

function readModule(file: string, text: string): Module {
  const module: Module = { constants: new Map(), imports: new Map(), reExports: [] };
  const target = (specifier: ts.Expression): string => path.posix.join(path.posix.dirname(file), (specifier as ts.StringLiteral).text);
  for (const statement of ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true).statements) {
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.Const) !== 0) {
      for (const declared of statement.declarationList.declarations) {
        if (ts.isIdentifier(declared.name) && declared.initializer !== undefined) module.constants.set(declared.name.text, declared.initializer);
      }
    } else if (ts.isImportDeclaration(statement)) {
      const named = statement.importClause?.namedBindings;
      if (named === undefined || !ts.isNamedImports(named)) continue;
      for (const element of named.elements) {
        module.imports.set(element.name.text, { from: target(statement.moduleSpecifier), name: (element.propertyName ?? element.name).text });
      }
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined) {
      const clause = statement.exportClause;
      const names = clause !== undefined && ts.isNamedExports(clause) ? new Map(clause.elements.map((element) => [element.name.text, (element.propertyName ?? element.name).text])) : null;
      module.reExports.push({ from: target(statement.moduleSpecifier), names });
    }
  }
  return module;
}

/** A written-out value in one spelling, or undefined when the expression is computed at run time. */
type Value = string | number | boolean | null | Value[] | { [key: string]: Value };

function evaluator(modules: ReadonlyMap<string, Module>) {
  const seen = new Set<ts.Expression>();

  function named(file: string, name: string): Value | undefined {
    const module = modules.get(file);
    if (module === undefined) return undefined;
    const own = module.constants.get(name);
    if (own !== undefined) {
      if (seen.has(own)) return undefined;
      seen.add(own);
      const value = evaluate(file, own);
      seen.delete(own);
      return value;
    }
    const imported = module.imports.get(name);
    if (imported !== undefined) return named(imported.from, imported.name);
    for (const { from, names } of module.reExports) {
      const original = names === null ? name : names.get(name);
      const value = original === undefined ? undefined : named(from, original);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  function evaluate(file: string, node: ts.Expression): Value | undefined {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) return evaluate(file, node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isRegularExpressionLiteral(node)) return { regexp: node.text };
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node)) return named(file, node.text);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      const value = evaluate(file, node.operand);
      return typeof value === "number" ? -value : undefined;
    }
    if (ts.isBinaryExpression(node)) {
      const left = evaluate(file, node.left);
      const right = evaluate(file, node.right);
      const operator = node.operatorToken.kind;
      if (typeof left === "number" && typeof right === "number") {
        if (operator === ts.SyntaxKind.AsteriskToken) return left * right;
        if (operator === ts.SyntaxKind.PlusToken) return left + right;
        if (operator === ts.SyntaxKind.MinusToken) return left - right;
        if (operator === ts.SyntaxKind.SlashToken) return left / right;
      }
      return typeof left === "string" && typeof right === "string" && operator === ts.SyntaxKind.PlusToken ? left + right : undefined;
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const value = evaluate(file, span.expression);
        if (typeof value !== "string" && typeof value !== "number") return undefined;
        text += `${value}${span.literal.text}`;
      }
      return text;
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items: Value[] = [];
      for (const element of node.elements) {
        const value = evaluate(file, ts.isSpreadElement(element) ? element.expression : element);
        if (value === undefined || (ts.isSpreadElement(element) && !Array.isArray(value))) return undefined;
        if (ts.isSpreadElement(element)) items.push(...(value as Value[]));
        else items.push(value);
      }
      return items;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const entries: [string, Value][] = [];
      for (const property of node.properties) {
        if (ts.isShorthandPropertyAssignment(property)) {
          const value = named(file, property.name.text);
          if (value === undefined) return undefined;
          entries.push([property.name.text, value]);
        } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) || ts.isNumericLiteral(property.name))) {
          const value = evaluate(file, property.initializer);
          if (value === undefined) return undefined;
          entries.push([property.name.text, value]);
        } else return undefined;
      }
      // By key, so the order the properties are written in does not make two values differ.
      return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "Set" || node.expression.text === "Map")) {
      const [argument] = node.arguments ?? [];
      const value = argument === undefined ? undefined : evaluate(file, argument);
      return value === undefined ? undefined : { [node.expression.text]: value };
    }
    return undefined;
  }

  return evaluate;
}

/** The constants defined with one name and one value in two files or more, sorted by name. */
export function copiedConstants(sources: Sources): Copy[] {
  const modules = new Map([...sources].map(([file, text]) => [file, readModule(file, text)]));
  const evaluate = evaluator(modules);
  const found = new Map<string, Copy>();
  for (const [file, module] of [...modules].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (FROZEN.test(file)) continue;
    for (const [name, node] of module.constants) {
      // `const A = B` names a definition made elsewhere: it repeats no value.
      if (!CONSTANT_NAME.test(name) || ts.isIdentifier(node)) continue;
      const value = evaluate(file, node);
      if (value === undefined) continue;
      const key = JSON.stringify([name, file.startsWith(PAGE), value]);
      const copy = found.get(key) ?? { name, files: [] };
      copy.files.push(file);
      found.set(key, copy);
    }
  }
  return [...found.values()].filter((copy) => copy.files.length > 1).sort((a, b) => (a.name < b.name ? -1 : 1));
}
