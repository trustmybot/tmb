// The reader behind string-escaping.test.ts: the faults of string replacement and of regular
// expressions over HTML that GitHub's code scan (CodeQL) fails a pull request on, found in the
// syntax tree. A pattern is read when it is a string or a regular expression written out in the
// call, or a name the same file sets to one; it is run on short samples rather than taken apart.
//
// As the scan does, it lets replaceAll with a string pass where it escapes without the backslash or
// strips a tag. It follows a value from one replace to the next in a chain, through a name set once
// and through the steps of one block. Where a name's earlier steps are elsewhere, as in a branch or a
// loop, or a function makes the replacement of a backslash, it takes the backslash as escaped.
//
// What it cannot see: a pattern built with `new RegExp`, imported, or passed as a parameter; what a
// function makes of a match; event-handler attributes; which capture group reads a comment's end; and
// a fault in a file that shows none of the signs of WORTH_PARSING.
import ts from "typescript5";

export type Kind = "first match only" | "backslash not escaped" | "one pass" | "tag filter" | "escaped twice" | "replaced by itself";
/** `code` is the call or the regular expression at fault, on one line. */
export type Fault = { line: number; kind: Kind; code: string; instead: string };

const HTML_TEXT = "tests/unit/dashboard/html-text.ts";
const INSTEAD: Record<Kind, string> = {
  "first match only": "replaceAll, or a regular expression with the g flag",
  "backslash not escaped": String.raw`the backslash escaped too, as in replace(/[\\|]/g, "\\$&"); for a regular expression, RegExp.escape(text)`,
  "one pass": `the replace repeated until the text stays the same; in a test, textOf of ${HTML_TEXT}`,
  "tag filter": String.raw`the i flag, any space and attributes in both tags as in /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/i, and --!?> for a comment's end; in a test, inlineScript of ${HTML_TEXT}`,
  "escaped twice": "the escape character (& % \\) escaped first, and unescaped last",
  "replaced by itself": String.raw`the text it should become: "\." is ".", and "\\." is a backslash and a dot`,
};

/** What a replacement that takes only the first match must not be used on. */
const META = new Set([..."'\"\\&<>\n\r\t*|{}[]%$", "..", "/..", "../", "/../"]);
const PERCENT_CODE = /^(?:%[0-9a-f]{2})+$/i;
const WRAPPERS = new Set(["[]", "{}", "()", '""', "''"]);
/** Methods that leave an escaped backslash escaped. */
const KEEPS_ESCAPES = new Set(["replace", "replaceAll", "slice", "substr", "substring", "toLowerCase", "toUpperCase", "trim"]);
/** The character that starts an escape, and what an escape it starts looks like. */
const SCHEMES: [string, RegExp][] = [["&", /^&.+;$/s], ["%", /^%.+$/s], ["\\", /^\\.+$/s]];
/** What one pass must not strip, and how a match of it starts. */
const STRIPPED: [string, string][] = [["<script>", "<script"], ['<style type="x">', "<style"], ['<script src="x">', "<script"], ["<iframe>", "<iframe"], ["<!-- -->", "<!--"], ["../", "../"], ["/../", "/.."]];

const PLAIN = "<script>x</script>";
const DOUBLE_QUOTED = '<script src="x"></script>';
const SINGLE_QUOTED = "<script src='x'></script>";
/** A regular expression that matches every `reads` and no `leaves` is meant for that tag, and must match every `needs`. */
const TAG_CHECKS: { reads: string[]; leaves: string[]; needs: string[] }[] = [
  { reads: ["-->"], leaves: ["--"], needs: ["--!>"] },
  { reads: ["<!-- x -->"], leaves: ["<!- x ->", "<x>", "<script>"], needs: ["<!-- x\n -->"] },
  { reads: [PLAIN], leaves: ["<x>", "<x ></x>"], needs: ["<SCRIPT>x</SCRIPT>"] },
  { reads: [PLAIN, DOUBLE_QUOTED], leaves: ["<x ></x>"], needs: ["<script \n>x</script>", "<script >x\n</script>"] },
  { reads: [PLAIN, DOUBLE_QUOTED], leaves: ["<x>"], needs: [SINGLE_QUOTED] },
  { reads: [PLAIN, SINGLE_QUOTED], leaves: ["<x>"], needs: [DOUBLE_QUOTED, "<script\tsrc='x'></script>"] },
  { reads: ['<script src="x">x</script>'], leaves: ["<x>", "<x ></x>"], needs: ['<script src="x">x</script >', '<script src="x">x</script x="y">', '<script src="x">x</script\t\n y>'] },
];
const forStyle = (samples: string[]) => samples.map((sample) => sample.replaceAll("script", "style").replaceAll("SCRIPT", "STYLE"));
const ALL_TAG_CHECKS = [...TAG_CHECKS, ...TAG_CHECKS.map(({ reads, leaves, needs }) => ({ reads: forStyle(reads), leaves: forStyle(leaves), needs: forStyle(needs) }))];

/** `source` and `flags` of a regular expression as it is written. */
function regexParts(node: ts.RegularExpressionLiteral): { source: string; flags: string } {
  const end = node.text.lastIndexOf("/");
  return { source: node.text.slice(1, end), flags: node.text.slice(end + 1) };
}

/** It, to be run on one sample at a time. */
const patternOf = ({ source, flags }: { source: string; flags: string }) => new RegExp(source, flags.replace(/[gy]/g, ""));

const CONTROL: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
const unescaped = (text: string) => text.replace(/\\(.)/gs, (_, char: string) => CONTROL[char] ?? char);

/** The strings a regular expression matches when it is only a choice of fixed strings, such as /[.*]/ or /&lt;|</; else null. */
function fixedStrings(source: string): string[] | null {
  const inner = /^\((?:\?:)?([^()]*)\)$/.exec(source)?.[1] ?? source;
  const found: string[] = [];
  for (const choice of inner.match(/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^|])+/gs) ?? []) {
    if (/^(?:\\[^\w]|\\[nrt]|[^\\^$.*+?()[\]{}|])+$/.test(choice)) found.push(unescaped(choice));
    else if (/^\[(?!\^)-?(?:\\[^\w]|\\[nrt]|[^\\\]-])+-?\]$/.test(choice)) found.push(...unescaped(choice.slice(1, -1)));
    else return null;
  }
  return found;
}

type Replace = { call: ts.CallExpression; receiver: ts.Expression; global: boolean; regex: { source: string; flags: string } | null; fixed: string[] | null; to: string | null };

/** The signs of a fault in a file's text. Only a file with one is parsed, which takes most of the test's time. */
const WORTH_PARSING = [
  // A replace whose pattern is a name.
  /\.replace(?:All)?\(\s*[\w$]+,/,
  // A replace of the first match of a mark or a path's dots, as a string or a regular expression without repeats.
  /\.replace\(\s*["'`](?:\\.|[^\w\s\\]|\/?\.\.\/?)["'`],/,
  /\.replace\(\s*\/(?:\\\W|\\[nrt]|[^\\\n/+*?^$.]){1,20}\/(?![a-z]*g)/,
  // A replacement that starts an escape, or that strips a "<" or "..".
  /\.replace(?:All)?\([^\n]*?,\s*["'`](?:\\[^nrt]|[%&])/,
  /\.replace(?:All)?\(\s*\/[^\n]*[<.][^\n]*,\s*(?:""|'')/,
  // A regular expression with a script or style tag or a comment's mark.
  /\/[^\n]*(?:--!?>|<!-|<[^\s>]{0,40}(?:script|style))[^\n]*\/[a-z]*[\s.,;)\]]/i,
];

const isScope = (node: ts.Node) =>
  ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node) || ts.isCaseBlock(node) || ts.isCatchClause(node) || ts.isIterationStatement(node, false) || ts.isFunctionLike(node);

type Declared = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;

/** The faults of `source`, the text of `file`, in the order they are written. */
export function escapingFaults(file: string, source: string): Fault[] {
  if (!WORTH_PARSING.some((sign) => sign.test(source))) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const calls: ts.CallExpression[] = [];
  const regexes: ts.RegularExpressionLiteral[] = [];
  const declared = new Map<ts.Node, Map<string, Declared>>();
  /** The assignments to a name or a property, by its text, in the order they are written. */
  const assigned = new Map<string, ts.BinaryExpression[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    else if (ts.isRegularExpressionLiteral(node)) regexes.push(node);
    else if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      let scope: ts.Node = node.parent;
      while (!isScope(scope)) scope = scope.parent;
      declared.set(scope, (declared.get(scope) ?? new Map<string, Declared>()).set(node.name.text, node));
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const name = node.left.getText(tree);
      assigned.set(name, [...(assigned.get(name) ?? []), node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  const declarationOf = (name: ts.Node): Declared | undefined => {
    for (let scope = name.parent; scope !== undefined; scope = scope.parent) {
      const found = declared.get(scope)?.get(name.getText(tree));
      if (found) return found;
    }
    return undefined;
  };

  /** What the name or property `use` was last set to; undefined when nothing here sets it, and "elsewhere" when a step outside its block may have. */
  const valueOf = (use: ts.Node): ts.Expression | "elsewhere" | undefined => {
    const declaration = declarationOf(use);
    const first = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer ? declaration : undefined;
    const steps = (assigned.get(use.getText(tree)) ?? []).filter((step) => declarationOf(step.left) === declaration);
    if (steps.length === 0) return first?.initializer;
    let statement = use;
    while (!ts.isBlock(statement.parent) && !ts.isSourceFile(statement.parent) && !ts.isCaseOrDefaultClause(statement.parent)) {
      statement = statement.parent;
      if (ts.isFunctionLike(statement)) return "elsewhere";
    }
    const last = [...(first ? [first] : []), ...steps].filter((step) => step.end <= statement.pos).at(-1);
    if (last === undefined) return "elsewhere";
    if (ts.isVariableDeclaration(last)) return last.parent.parent.parent === statement.parent ? last.initializer : "elsewhere";
    const isStep = last.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isExpressionStatement(last.parent) && last.parent.parent === statement.parent;
    return isStep ? last.right : "elsewhere";
  };

  const isName = (node: ts.Node) => ts.isIdentifier(node) || ts.isPropertyAccessExpression(node);
  /** What `node` stands for, through the names set to it. */
  const resolved = (node: ts.Expression): ts.Expression => {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return resolved(node.expression);
    const value = isName(node) ? valueOf(node) : undefined;
    return value === undefined || value === "elsewhere" ? node : resolved(value);
  };

  const readReplace = (node: ts.Node): Replace | null => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.arguments.length !== 2) return null;
    const method = node.expression.name.text;
    if (method !== "replace" && method !== "replaceAll") return null;
    const pattern = resolved(node.arguments[0]!);
    const to = resolved(node.arguments[1]!);
    const regex = ts.isRegularExpressionLiteral(pattern) ? regexParts(pattern) : null;
    if (regex === null && !ts.isStringLiteralLike(pattern)) return null;
    return {
      call: node,
      receiver: node.expression.expression,
      global: method === "replaceAll" || (regex?.flags.includes("g") ?? false),
      regex,
      fixed: regex ? fixedStrings(regex.source) : [(pattern as ts.StringLiteralLike).text],
      to: ts.isStringLiteralLike(to) ? to.text : null,
    };
  };

  const replaces = new Map<ts.Node, Replace>();
  for (const call of calls) {
    const replace = readReplace(call);
    if (replace) replaces.set(call, replace);
  }
  const before = (replace: Replace) => replaces.get(resolved(replace.receiver));
  const followed = new Map<Replace, Replace>();
  for (const replace of replaces.values()) {
    const earlier = before(replace);
    if (earlier) followed.set(earlier, replace);
  }

  const faults: Fault[] = [];
  const add = (kind: Kind, start: ts.Node, end = start) => {
    const from = start.getStart(tree);
    faults.push({ line: tree.getLineAndCharacterOfPosition(from).line + 1, kind, code: source.slice(from, end.getEnd()).replace(/\s+/g, " "), instead: INSTEAD[kind] });
  };
  /** From the method's name on, not from the start of the chain it is called on. */
  const addReplace = (kind: Kind, { call }: Replace) => add(kind, (call.expression as ts.PropertyAccessExpression).name, call);

  /** What each fixed string becomes, when both are written out. */
  const pairs = ({ fixed, to }: Replace): [string, string][] => (fixed === null || to === null ? [] : fixed.map((from) => [from, to.replace(/\$[&1]/g, () => from)]));

  /** Whether it is run again on its own result: `text = text.replace(…)` in a loop. */
  const isRepeated = ({ call, receiver }: Replace): boolean => {
    let node: ts.Node = call;
    while (ts.isCallExpression(node.parent) || ts.isPropertyAccessExpression(node.parent)) node = node.parent;
    const set = node.parent;
    if (!ts.isBinaryExpression(set) || set.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    let root = receiver;
    while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root)) root = root.expression;
    if (root.getText(tree) !== set.left.getText(tree)) return false;
    for (let up: ts.Node = set; up !== tree && !ts.isFunctionLike(up); up = up.parent) if (ts.isIterationStatement(up, false)) return true;
    return false;
  };

  const takesFirstOnly = (replace: Replace): boolean => {
    const { global, fixed, to } = replace;
    if (global || fixed === null || isRepeated(replace)) return false;
    if (!fixed.some((from) => META.has(from) || PERCENT_CODE.test(from)) && !PERCENT_CODE.test(to ?? "")) return false;
    const [earlier, later] = [before(replace), followed.get(replace)];
    if (to !== "") return true;
    if (!earlier && !later && ["\n", "%", "$"].includes(fixed[0]!)) return false;
    // `replace("[", "").replace("]", "")` takes the wrapping off.
    const wraps = (left?: Replace, right?: Replace) => left?.to === "" && right?.to === "" && !left.global && !right.global && WRAPPERS.has(`${left.fixed}${right.fixed}`);
    return !wraps(earlier, replace) && !wraps(replace, later);
  };

  const addsBackslash = ({ global, to, fixed }: Replace) => global && to !== null && (/^\\\$[&1-9]/.test(to) || (fixed ?? []).some((from) => to === `\\${from}`));
  const hasBackslashEscaped = (value: ts.Expression): boolean => {
    const node = resolved(value);
    if (isName(node) && valueOf(node) === "elsewhere") return true;
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
    if (node.expression.getText(tree) === "JSON.stringify") return true;
    const replace = replaces.get(node);
    if (replace && addsBackslash(replace) && (replace.fixed?.includes("\\") ?? true)) return true;
    if (replace?.global && replace.regex && replace.to === null && patternOf(replace.regex).test("\\")) return true;
    return KEEPS_ESCAPES.has(node.expression.name.text) && hasBackslashEscaped(node.expression.expression);
  };

  const stripsInOnePass = (replace: Replace): boolean => {
    const { global, regex, fixed, to } = replace;
    if (!global || regex === null || to !== "" || isRepeated(replace)) return false;
    // One fixed text, such as React's "<!-- -->", is a known mark and not every tag or comment.
    if (fixed !== null) return STRIPPED.some(([, start]) => fixed.includes(start));
    const named = unescaped(regex.source.replace(/\(\?<?[=!]/g, ""));
    if (/[\^$]/.test(regex.source.replace(/\\.|\[(?:\\.|[^\]\\])*\]/gs, ""))) return false;
    const pattern = patternOf(regex);
    // A repeated class, such as /[./]+/, takes each character by itself, so nothing is left to join.
    const leavesPart = (start: string) => [...start].some((char) => !pattern.test(char));
    return STRIPPED.some(([sample, start]) => [...new Set(start.replace(/[^<./]/g, ""))].every((char) => named.includes(char)) && pattern.exec(sample)?.[0].startsWith(start) && leavesPart(start));
  };

  for (const replace of replaces.values()) {
    if (takesFirstOnly(replace)) addReplace("first match only", replace);
    if (addsBackslash(replace) && replace.regex !== null && replace.fixed !== null && !replace.fixed.includes("\\") && !hasBackslashEscaped(replace.receiver)) addReplace("backslash not escaped", replace);
    if (stripsInOnePass(replace)) addReplace("one pass", replace);
    if (replace.fixed?.length === 1 && replace.fixed[0] === replace.to && !replace.regex?.flags.includes("i")) addReplace("replaced by itself", replace);
    if (!replace.global) continue;
    for (const [mark, escape] of SCHEMES) {
      const escapes = (r: Replace) => pairs(r).some(([from, to]) => from.length === 1 && escape.test(to));
      const unescapes = (r: Replace) => pairs(r).some(([from, to]) => to.length === 1 && escape.test(from));
      for (let earlier = before(replace); earlier?.global; earlier = before(earlier)) {
        if (escapes(earlier) && pairs(replace).some(([from, to]) => from === mark && escape.test(to))) addReplace("escaped twice", replace);
        if (unescapes(replace) && pairs(earlier).some(([from, to]) => to === mark && escape.test(from))) addReplace("escaped twice", earlier);
        if (escapes(earlier) || unescapes(earlier)) break;
      }
    }
  }

  for (const node of regexes) {
    const parts = regexParts(node);
    const named = unescaped(parts.source.replace(/\(\?<(?:[=!]|\w+>)/g, ""));
    if (!named.includes("-->") && !(named.includes("<") && named.includes(">"))) continue;
    const pattern = patternOf(parts);
    const matches = (sample: string) => pattern.test(sample);
    if (ALL_TAG_CHECKS.some(({ reads, leaves, needs }) => reads.every(matches) && !leaves.some(matches) && !needs.every(matches))) add("tag filter", node);
  }
  return faults.sort((a, b) => a.line - b.line);
}
