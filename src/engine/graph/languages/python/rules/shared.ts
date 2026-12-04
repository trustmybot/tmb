// What two or more rules of the Python code graph share (README.md, "Layout"): the tool's own
// definition turned into nodes, the node a call proven to run a def is a use of, where every binding
// of a called value leads, the `__call__` a called instance runs, the parameter a called name is and
// the candidates a value written as an argument gives, which the parameter rule and a module's may
// edge rule both read. Each takes the rule context first. It imports no rule file, no module and
// never the tool.
import { valueDef } from "../decorators.ts";
import type { Declaration, Def, PyType, Range, Uri } from "../facts.ts";
import { bodyNamedDef, CALLEE_TEXT_MAX, childrenOf, enclosingNamedDef, FIXTURE_NODE, lastNameAt, nestedInFunction, NODE, type ParseNode, scopeBindingNames, scopeOf } from "../syntax.ts";
import type { ToolAnswer } from "../../contract.ts";
import { oneLine } from "../../kit.ts";
import type { MayCandidate, RuleContext } from "./contract.ts";

export const UNRESOLVED: ToolAnswer = { state: "unresolved" };
export const EXTERNAL: ToolAnswer = { state: "external" };
/** The rule of the may edges of dispatch to an override (CODE_GRAPH.md, "Edges on proof"). */
export const OVERRIDE_RULE = "override";

/** The tool's own definition turned into nodes: unresolved for none, external when every declaration is outside the repo, else the one node the repo's declarations are. */
export const answerFrom = (ctx: RuleContext, decls: readonly Declaration[]): ToolAnswer => {
  const { facts } = ctx;
  if (decls.length === 0) return UNRESOLVED;
  const own = decls.filter((d) => facts.inRepo(d.uri));
  if (own.length === 0) return EXTERNAL;
  const nodes = new Set(own.flatMap((d) => facts.nodesOf(d.uri, d.range)));
  return nodes.size === 1 ? { nodes: [[...nodes][0]!] } : UNRESOLVED;
};

/**
 * The one node a function's declarations are as a named symbol: exactly one declaration, in the
 * repo, of a def held by classes alone up to its file's top, that is a node of the graph. A nested
 * function or a lambda (nestedInFunction) is none, as is anything that is not a function.
 */
export const namedFunctionNode = (ctx: RuleContext, decls: readonly Declaration[]): ToolAnswer => {
  const { facts } = ctx;
  if (decls.length !== 1 || !facts.inRepo(decls[0]!.uri)) return UNRESOLVED;
  const declared = facts.declaredAt(decls[0]!.uri, decls[0]!.range);
  if (declared === null || declared.nodeType !== NODE.Function || nestedInFunction(declared)) return UNRESOLVED;
  const indexes = facts.nodesOf(decls[0]!.uri, decls[0]!.range);
  return indexes.length === 1 ? { nodes: [indexes[0]!] } : UNRESOLVED;
};

/**
 * The named symbol one def or lambda of the repo stands for (CODE_GRAPH.md, "Granularity"): the
 * def's own node when it is a named symbol; else the named symbol around it (enclosingNamedDef),
 * since a nested function reaches other code only through it. Null when there is none.
 */
export const namedSymbolOf = (ctx: RuleContext, d: Def): number | null => {
  const named = nestedInFunction(d.def) ? enclosingNamedDef(d.def) : d.def;
  if (named === null || named.nodeType !== NODE.Function) return null;
  return ctx.facts.nodeNamed(ctx.facts.uriOf(d.file), named.d.name as ParseNode);
};

/**
 * The node a call proven to run one def or lambda of the repo is a use of: its named symbol
 * (namedSymbolOf). Null when there is none, or when a nested def's or lambda's named symbol is the
 * one the call itself is written in (callOwner): a function's call of its own local helper is no edge.
 */
export const usedNode = (ctx: RuleContext, d: Def): number | null => {
  const node = namedSymbolOf(ctx, d);
  return node !== null && nestedInFunction(d.def) && node === ctx.callOwner() ? null : node;
};

/**
 * The one node a function's declarations are: exactly one declaration, in the repo, of a def,
 * as the node a call of it is a use of (usedNode): a named symbol's own node, or the named symbol
 * around a nested def. Anything that is not a def is none.
 */
export const functionNode = (ctx: RuleContext, decls: readonly Declaration[]): ToolAnswer => {
  const { facts } = ctx;
  if (decls.length !== 1 || !facts.inRepo(decls[0]!.uri)) return UNRESOLVED;
  const declared = facts.declaredAt(decls[0]!.uri, decls[0]!.range);
  if (declared === null || declared.nodeType !== NODE.Function) return UNRESOLVED;
  if (!nestedInFunction(declared)) return namedFunctionNode(ctx, decls);
  const node = usedNode(ctx, { file: facts.fileOf(decls[0]!.uri), def: declared });
  return node === null ? UNRESOLVED : { nodes: [node] };
};

/** Whether a callee's declarations are the repo's and name no node, such as a variable, a parameter or an attribute: a value, whose type is asked. */
export const calleeIsValue = (ctx: RuleContext, decls: readonly Declaration[]): boolean => {
  const own = decls.filter((d) => ctx.facts.inRepo(d.uri));
  return own.length > 0 && own.every((d) => ctx.facts.nodesOf(d.uri, d.range).length === 0);
};

/** How many aliases, `f = g` then `h = f`, the bindings of a called value are followed through before it stays unresolved. */
export const MAX_ALIAS_STEPS = 4;

/** An alias step `f = recv.m` of a called value's bindings: where it is written, its receiver, and the declarations pyright's definition gives `m` there. */
type AliasStep = { uri: Uri; receiver: ParseNode; decls: { uri: Uri; range: Range }[] };
/**
 * Where the bindings of a called value lead (boundFunction): one function node, one class declaration, or outside the repo.
 * A class is `written` when every alias step to it binds a module-level variable to the class's name as a call may write
 * it (writtenAsClass), so no subclass or caller can bind another class there: only then may its construction add the
 * `__init__` it runs (constructionInit). A function is `byValue` when every binding reaches it through a call read to give one
 * def or lambda (valueDef), never through a declaration of the def itself.
 */
export type Bound =
  | { kind: "function"; node: number; reachedBy: (AliasStep | null | "declared")[]; byValue: boolean }
  | { kind: "class"; key: string; decl: { uri: Uri; range: Range }; written: boolean }
  | { kind: "external" };

/**
 * The value a declaration binds when it is a plain assignment of a single target, `x = <expr>`,
 * `self.x = <expr>` or `x: T = <expr>`, whose right-hand side is a name or a member access; null
 * for any other declaration: a parameter, a `for` or `with` target, an unpacking, an augmented
 * assignment, a declaration with no value, or a value of another shape. A variable declaration's
 * range is its target's name, the member's name for `self.x` (pyright's binder).
 */
const aliasedValue = (ctx: RuleContext, uri: Uri, range: Range): ParseNode | null => {
  const value = ctx.facts.assignedValue(uri, range);
  return value !== null && (value.nodeType === NODE.Name || value.nodeType === NODE.MemberAccess) ? value : null;
};

/** Whether a declaration binds a plain name of its module's own scope, `K = ...` at the top of a file, not an attribute or a name of a def or class. */
const moduleLevelName = (ctx: RuleContext, d: { uri: Uri; range: Range }): boolean => {
  const name = ctx.facts.nameAt(d.uri, d.range);
  if (name === null || (name.parent?.nodeType === NODE.MemberAccess && name.parent.d.member === name)) return false;
  return scopeOf(name)?.nodeType === NODE.Module;
};
/**
 * Whether an expression names what it calls as only a class's own name can: an attribute of a
 * module, `m.C` (pyright's type of `m` is a module), or a name whose one binding in the scope
 * Python looks it up in, reachable or not (onlyBinding), is a class statement, an import, or an
 * assignment at module level, a variable the called-value rule proves bound to the class; or a
 * name whose several bindings there all lead to the same class (bindingsAgreeOnClass). A name
 * bound there also another way, such as `cls = self.runner_class` beside `from .testing import
 * Runner as cls`, a parameter or a local variable, and an attribute of anything else, an instance,
 * a class, `self` or `cls`, is a place a subclass or a caller may bind another class.
 */
export const writtenAsClass = (ctx: RuleContext, uri: Uri, e: ParseNode): boolean => {
  const { facts } = ctx;
  if (e.nodeType === NODE.Name) {
    const binding = facts.onlyBinding(e);
    if (binding === null) return bindingsAgreeOnClass(ctx, uri, facts.lookedUpBindings(e) ?? []);
    if (binding.nodeType === NODE.Class || binding.nodeType === FIXTURE_NODE.ImportAs || binding.nodeType === FIXTURE_NODE.ImportFromAs) return true;
    return binding.nodeType === FIXTURE_NODE.Assignment && scopeOf(binding)?.nodeType === NODE.Module;
  }
  if (e.nodeType !== NODE.MemberAccess) return false;
  const type = facts.typeOf(e.d.leftExpr as ParseNode);
  return type !== undefined && facts.isModuleType(type);
};
/** Whether a declaration is the name a class statement or an import binds: `class C`, `from m import C`, `from m import X as C`, `import m as C`. */
export const classOrImportBinding = (ctx: RuleContext, uri: Uri, range: Range): boolean => ctx.facts.declaredAt(uri, range)?.nodeType === NODE.Class || importBinding(ctx, uri, range);
/** Whether a declaration is the name an import binds: `from m import C`, `from m import X as C`, `import m as C`. */
const importBinding = (ctx: RuleContext, uri: Uri, range: Range): boolean => {
  const name = ctx.facts.nameAt(uri, range);
  const statement = name?.parent;
  if (statement?.nodeType === FIXTURE_NODE.ImportFromAs) return (statement.d.alias ?? statement.d.name) === name;
  return statement?.nodeType === FIXTURE_NODE.ImportAs && statement.d.alias === name;
};
/**
 * Whether several bindings of a name in one scope (lookedUpBindings) all lead to the same class:
 * each a class statement or an import (classOrImportBinding), and every one leading, by pyright's
 * definition followed as the called-value rule follows aliases (boundFunction), to one class of
 * the repo, through a binding a call may write as the class's own name (Bound's `written`), as
 * `from .console import Console` under `if TYPE_CHECKING:` and again under `if __name__ ==
 * "__main__":`. Two imports of different classes, as under `try:` and `except ImportError:`,
 * do not.
 */
const bindingsAgreeOnClass = (ctx: RuleContext, uri: Uri, entries: readonly { name: ParseNode }[]): boolean => {
  if (entries.length < 2) return false;
  const decls = entries.map((e) => ctx.facts.declOf(uri, e.name));
  if (!decls.every((d) => classOrImportBinding(ctx, d.uri, d.range))) return false;
  const bound = boundFunction(ctx, decls, MAX_ALIAS_STEPS, null);
  return bound?.kind === "class" && bound.written;
};
/**
 * Where every binding of a called value leads: each declaration pyright's definition provider
 * names, and every binding the syntax shows in the scopes they live in and the scope the use is
 * looked up in (syntaxBindings), reachable or not. A declaration of a function that functionNode
 * takes is that function node; a declaration of a class is that class; a declaration outside the
 * repo is external; a plain alias (aliasedValue) leads where the definition of its right-hand side
 * leads, each step proven the same way, for at most `steps` aliases. Null when any binding is of
 * another shape, one no declaration stands for, or the bindings lead to different places. A
 * function binding carries, per declaration, the alias step that reached the function: a member
 * access `recv.m` as its receiver and that step's declarations, null for a plain name, and
 * "declared" for a declaration that is the function itself.
 */
export const boundFunction = (ctx: RuleContext, given: readonly { uri: Uri; range: Range }[], steps: number, use: { uri: Uri; node: ParseNode } | null, following: ReadonlySet<string> = new Set()): Bound | null => {
  const { facts } = ctx;
  const read = facts.syntaxBindings(given, use);
  if (!read.complete) return null;
  // An import being followed, met again, gives only what the other bindings give: it adds nothing.
  const seen = new Set<string>(following);
  const decls = [...given, ...read.decls].filter((d) => {
    const key = facts.declKey(d);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let found: Bound | null = null;
  for (const d of decls) {
    const bound = boundBy(ctx, d, steps, following);
    found = bound === null ? null : found === null ? bound : sameBound(found, bound);
    if (found === null) return null;
  }
  return found;
};
/** Two bindings of one called value as one: the same function, with both its alias steps; the same class; or both external. Null when they differ. */
const sameBound = (a: Bound, b: Bound): Bound | null => {
  if (a.kind === "function") return b.kind === "function" && a.node === b.node ? { kind: "function", node: a.node, reachedBy: [...a.reachedBy, ...b.reachedBy], byValue: a.byValue && b.byValue } : null;
  if (a.kind === "class") return b.kind === "class" && a.key === b.key ? { ...a, written: a.written && b.written } : null;
  return b.kind === "external" ? a : null;
};
const boundBy = (ctx: RuleContext, d: { uri: Uri; range: Range }, steps: number, following: ReadonlySet<string>): Bound | null => {
  const { facts } = ctx;
  if (!facts.inRepo(d.uri)) return { kind: "external" };
  const declared = facts.declaredAt(d.uri, d.range);
  if (declared?.nodeType === NODE.Class) return { kind: "class", key: `${d.uri.getFilePath()}:${declared.start}`, decl: d, written: true };
  if (declared !== null) {
    const fn = functionNode(ctx, [d]);
    return "nodes" in fn ? { kind: "function", node: fn.nodes[0]!, reachedBy: ["declared"], byValue: false } : null;
  }
  // A variable bound to a call proven to give one def or lambda of the repo (valueDef) holds it.
  const assigned = facts.assignedValue(d.uri, d.range);
  if (assigned?.nodeType === NODE.Call) {
    const owner = scopeOf(assigned);
    const held = owner === undefined ? null : valueDef({ file: facts.fileOf(d.uri), def: owner }, assigned, facts);
    const node = held === null ? null : usedNode(ctx, held);
    return node === null ? null : { kind: "function", node, reachedBy: ["declared"], byValue: true };
  }
  if (steps === 0) return null;
  // An import leads where pyright's definition of the name it binds leads; only a class is taken so.
  if (importBinding(ctx, d.uri, d.range)) {
    const bound = boundFunction(ctx, facts.definitionsAt(d.uri, d.range.start), steps - 1, null, new Set([...following, facts.declKey(d)]));
    return bound?.kind === "class" ? bound : null;
  }
  const value = aliasedValue(ctx, d.uri, d.range);
  const at = value === null ? null : lastNameAt(value);
  if (at === null) return null;
  const position = facts.positionAt(d.uri, at);
  const stepDecls = facts.definitionsAt(d.uri, position);
  const bound = boundFunction(ctx, stepDecls, steps - 1, { uri: d.uri, node: value! });
  if (bound?.kind === "class") return { ...bound, written: bound.written && moduleLevelName(ctx, d) && writtenAsClass(ctx, d.uri, value!) };
  if (bound?.kind !== "function") return bound;
  // The step that reached the function itself is this one: a member access is its receiver here.
  const here: AliasStep | null = value!.nodeType === NODE.MemberAccess ? { uri: d.uri, receiver: value!.d.leftExpr as ParseNode, decls: stepDecls } : null;
  return { ...bound, reachedBy: bound.reachedBy.map((by) => (by === "declared" ? here : by)) };
};

/** A function node reached by a called value's bindings, with the may edges each alias step `recv.m` gets there, as the direct call `recv.m()` gets them (overridesOf). */
export const boundAnswer = (ctx: RuleContext, bound: Extract<Bound, { kind: "function" }>): ToolAnswer => {
  const may = new Set<number>();
  for (const step of bound.reachedBy) {
    if (step === null || step === "declared") continue;
    for (const node of ctx.overridesOf(ctx.facts.fileOf(step.uri), step.receiver, step.decls, bound.node)) may.add(node);
  }
  const [first, ...more] = [...may];
  return first === undefined ? { nodes: [bound.node] } : { nodes: [bound.node], may: [{ rule: OVERRIDE_RULE, nodes: [first, ...more] }] };
};

/**
 * What a called instance of a type runs, the `__call__` its class gives through its method
 * resolution order, as a must edge: a function node of the repo (functionNode), its `@overload`
 * stubs read as the one implementation after them (heldCall); "outside" when every declaration
 * of it is outside the repo, for the caller to prove external. Unresolved when no class gives it,
 * when a class any callable satisfies gives it (anyCallableSatisfies), or for any other declaration.
 */
export const instanceCall = (ctx: RuleContext, type: PyType): ToolAnswer | "outside" => {
  const { facts } = ctx;
  const declared = facts.callDeclarations(type);
  if (declared === null) return UNRESOLVED;
  if (declared.length === 0 || declared.some((d) => d === undefined)) return UNRESOLVED;
  const called = declared.flatMap((d) => facts.sourcesOf(d!));
  if (called.length > 0 && called.every((d) => !facts.inRepo(d.uri))) return "outside";
  return functionNode(ctx, heldCall(ctx, called));
};
/**
 * A class's `__call__` declarations as the one function a call of its instance runs: of several,
 * the one heldDeclaration takes, the implementation that comes last after `@overload` stubs of
 * the same class body, when every binding of `__call__` the syntax shows there is one of them
 * (syntaxBindings); else the declarations as given, which functionNode refuses when they are more than one.
 */
const heldCall = (ctx: RuleContext, called: { uri: Uri; range: Range }[]): { uri: Uri; range: Range }[] => {
  if (called.length <= 1) return called;
  const read = ctx.facts.syntaxBindings(called, null);
  const held = read.complete ? ctx.facts.heldDeclaration([...called, ...read.decls]) : null;
  return held === null ? called : [held];
};

/**
 * The inner call of a call whose callee is a call, `f(…)(x)` or `m.f(…)(x)`, with the inner
 * call's callee, a name or a dotted name ending in `name`; null for any other shape. `row` is the
 * call's name as the built-in parser recorded it, its callee's text on one line, and must be the
 * inner call's whole text, never cut short, so the answer is this outer call's.
 */
export const innerCallOf = (text: string, name: ParseNode, row: string): { callee: ParseNode; inner: ParseNode } | null => {
  let callee = name;
  while (callee.parent?.nodeType === NODE.MemberAccess && callee.parent.d.leftExpr === callee) callee = callee.parent;
  const inner = callee.parent;
  if (inner?.nodeType !== NODE.Call || inner.d.leftExpr !== callee) return null;
  const outer = inner.parent;
  if (outer?.nodeType !== NODE.Call || outer.d.leftExpr !== inner) return null;
  const written = oneLine(text.slice(inner.start, inner.start + inner.length));
  return written.length > CALLEE_TEXT_MAX || written !== row ? null : { callee, inner };
};

/** pyright's category of a plain parameter (`ParamCategory.Simple`), as pyright 1.1.414 numbers it. */
export const SIMPLE_PARAMETER = 0;
/** A parameter a call of a bare name reads (parameterOf): its def and the def's node, its syntax and place, and its name. */
export type Parameter = { file: string; uri: Uri; fn: ParseNode; node: number; param: ParseNode; index: number; name: string };

/** Each node of the repo that is a def or a class, by "Node labels", not a variable: what a parameter's may edge may go to. Read once per context, on the first call of a parameter. */
const defNodesRead = new WeakMap<RuleContext, Set<number>>();
export const isDefNode = (ctx: RuleContext, index: number): boolean => {
  let defNodes = defNodesRead.get(ctx);
  if (defNodes === undefined) {
    const { facts } = ctx;
    const found = new Set<number>();
    defNodes = found;
    for (const file of ctx.input.files.keys()) {
      const uri = facts.uriOf(file);
      const tree = facts.tree(file);
      if (tree === undefined) continue;
      const visit = (n: ParseNode): void => {
        if (n.nodeType === NODE.Function || n.nodeType === NODE.Class) {
          const node = facts.nodeNamed(uri, n.d.name as ParseNode);
          if (node !== null) found.add(node);
        }
        for (const child of childrenOf(n)) visit(child);
      };
      visit(tree);
    }
    defNodesRead.set(ctx, defNodes);
  }
  return defNodes.has(index);
};

/** The methods a construction `C(...)` runs with what it builds first: the new instance, or the class. */
const CONSTRUCTORS: ReadonlySet<string> = new Set(["__init__", "__new__"]);
/**
 * What an answer's nodes run when called: the def or class they name, first after a variable that
 * holds it, and for a class the `__init__` or `__new__` the construction rule put after it (null
 * for none). Null when they name no def or class.
 */
export const calledDef = (ctx: RuleContext, nodes: readonly number[]): { node: number; init: number | null } | null => {
  const node = nodes.find((n) => isDefNode(ctx, n));
  if (node === undefined) return null;
  const init = nodes[nodes.indexOf(node) + 1];
  return { node, init: init !== undefined && CONSTRUCTORS.has(ctx.input.nodes[init]!.name) && isDefNode(ctx, init) ? init : null };
};

/** Whether a def is a method that takes its receiver: a def in a class body, not a `staticmethod`. */
export const takesReceiver = (ctx: RuleContext, file: string, fn: ParseNode): boolean =>
  scopeOf(fn)?.nodeType === NODE.Class &&
  !((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => ctx.facts.isStandard(file, d.d.expr as ParseNode, "builtins.staticmethod"));

/**
 * The parameter a called name is, for the parameter rule (CODE_GRAPH.md, "Edges on proof"): the
 * one declaration pyright gives for the name is a plain parameter `p` of a def F of the repo that
 * is a node, never `*args` or `**kwargs`, never the receiver of a method; no `global` or
 * `nonlocal` in F or a def inside it names `p`; and `use`, the call or the call site the name is
 * read at, still reads the value F was given (givenAtUse). Null for anything else.
 */
export const parameterOf = (ctx: RuleContext, uri: Uri, name: ParseNode, use: ParseNode): Parameter | null => {
  const { facts } = ctx;
  // pyright's definition gives every binding of the name in its scope; one is the parameter.
  const decls = facts.definitionsAt(uri, facts.positionAt(uri, name.start));
  if (decls.length === 0 || !decls.every((d) => facts.inRepo(d.uri) && d.uri.getFilePath() === decls[0]!.uri.getFilePath())) return null;
  const declUri = decls[0]!.uri;
  const names = decls.map((d) => facts.nameAt(declUri, d.range));
  const declared = names.find((n) => n?.parent?.nodeType === FIXTURE_NODE.Parameter) ?? null;
  const param = declared?.parent;
  const fn = param?.parent;
  if (param?.nodeType !== FIXTURE_NODE.Parameter || param.d.name !== declared || param.d.category !== SIMPLE_PARAMETER || fn?.nodeType !== NODE.Function) return null;
  const params = fn.d.params as ParseNode[];
  const index = params.indexOf(param);
  const file = facts.fileOf(declUri);
  if (index === 0 && takesReceiver(ctx, file, fn)) return null;
  const written = declared!.d.value as string;
  const others = scopeBindingNames(fn).filter((b) => b.name.d.value === written && b.node !== param);
  if (!names.every((n) => n === declared || others.some((b) => b.name === n))) return null;
  if (facts.declaredOutside(fn, written) || !givenAtUse(fn, others, use)) return null;
  const node = facts.nodeNamed(declUri, fn.d.name as ParseNode);
  return node === null ? null : { file, uri: declUri, fn, node, param, index, name: written };
};

/**
 * Whether a use of a parameter `p` of F reads the value F was given, by F's other bindings of `p`
 * in its own scope (`others`): none; or each a binding, never `del p`, made after the use ends
 * (boundAfter), while the use runs where F's body reaches it, not in a def, lambda, class or
 * generator expression that may run later, and no loop around the use in F's body, a `for`, a
 * `while` or a list, set or dict comprehension, holds one of them. `def f(value): value =
 * value()` reads the value given; `cb = wrap(cb); cb()` and `while True: p(); p = other` do not.
 */
const givenAtUse = (fn: ParseNode, others: readonly { name: ParseNode; node: ParseNode | null }[], use: ParseNode): boolean => {
  if (others.length === 0) return true;
  if (!others.every((b) => boundAfter(b, use))) return false;
  const loops: ParseNode[] = [];
  for (let n = use.parent; n !== fn; n = n.parent) {
    if (n === undefined || n.nodeType === NODE.Function || n.nodeType === NODE.Lambda || n.nodeType === NODE.Class) return false;
    if (n.nodeType === NODE.Comprehension) {
      // Only a comprehension written in brackets runs at once; a generator expression runs when it is read.
      const eager = n.parent?.nodeType === FIXTURE_NODE.List || n.parent?.nodeType === FIXTURE_NODE.Set || n.parent?.nodeType === FIXTURE_NODE.Dictionary;
      if (!eager) return false;
      loops.push(n);
    }
    if (n.nodeType === FIXTURE_NODE.For || n.nodeType === FIXTURE_NODE.While) loops.push(n);
  }
  return !loops.some((loop) => others.some((b) => b.name.start >= loop.start && b.name.start < loop.start + loop.length));
};

/** Whether `a` holds `b`, by their places in one file. */
const holds = (a: ParseNode, b: ParseNode): boolean => b.start >= a.start && b.start + b.length <= a.start + a.length;
/**
 * Whether a binding of a name is made after a use ends: written after it, or the binding of an
 * assignment, a walrus or a `with ... as` whose value holds the use, since Python binds the
 * target once the value is computed (`value = value()`). `del` is no binding made after.
 */
const boundAfter = (b: { name: ParseNode; node: ParseNode | null }, use: ParseNode): boolean => {
  if (b.node === null) return false;
  if (b.name.start >= use.start + use.length) return true;
  const value = b.node.nodeType === FIXTURE_NODE.WithItem ? b.node.d.expr : b.node.d.rightExpr;
  const valueFirst = b.node.nodeType === FIXTURE_NODE.Assignment || b.node.nodeType === FIXTURE_NODE.AugmentedAssignment || b.node.nodeType === FIXTURE_NODE.AssignmentExpression || b.node.nodeType === FIXTURE_NODE.WithItem;
  return valueFirst && value !== undefined && holds(value as ParseNode, use);
};

/** A def nested in a function that a name is, by the one declaration pyright's definition gives it there; null for anything else. */
const nestedDefNamed = (ctx: RuleContext, uri: Uri, name: ParseNode): Def | null => {
  const { facts } = ctx;
  const decls = facts.definitionsAt(uri, facts.positionAt(uri, name.start));
  if (decls.length !== 1 || !facts.inRepo(decls[0]!.uri)) return null;
  const declared = facts.declaredAt(decls[0]!.uri, decls[0]!.range);
  return declared?.nodeType === NODE.Function && nestedInFunction(declared) ? { file: facts.fileOf(decls[0]!.uri), def: declared } : null;
};


/**
 * The may edge candidates a value written in the code gives, as the parameter rule reads an
 * argument (CODE_GRAPH.md, "Edges on proof"): a def or class written by its name below a bare
 * decorator gives itself; a lambda, or the name of a def nested in a function, gives the named
 * symbol whose body evaluates it (valueSymbolOf), none at a module's top; a name or an attribute gives the first
 * def or class of the repo that answerAt reads it to, as if it were called where it is written, so a
 * variable bound to a function gives the function and a class gives itself, not its `__init__`.
 * Anything else gives nothing: a call, `functools.partial(...)`, a literal, a subscript. A name
 * `parameterValue` takes, a parameter the caller follows its own way, gives what it returns; it
 * returns null for a name it does not take.
 * A call of the value runs the def or class it names itself, so that candidate comes with the value
 * as its CalledValue, a class with the `__init__` or `__new__` its construction runs; the named
 * symbol around a lambda or a nested def is not what the call runs, and comes with none.
 */
export const valueCandidates = (ctx: RuleContext, file: string, uri: Uri, value: ParseNode, parameterValue: (name: ParseNode) => readonly MayCandidate[] | null): readonly MayCandidate[] => {
  const declared = value.parent;
  if (value.nodeType === NODE.Name && (declared?.nodeType === NODE.Function || declared?.nodeType === NODE.Class) && declared.d.name === value) {
    const node = ctx.facts.nodeNamed(uri, value);
    const answer = node === null ? null : ctx.constructionInit({ nodes: [node] });
    const ran = answer !== null && "nodes" in answer ? calledDef(ctx, answer.nodes) : null;
    return ran === null ? [] : [{ node: ran.node, called: { file, uri, value, init: ran.init } }];
  }
  // A lambda is the named symbol around it, the graph's node for what it runs.
  if (value.nodeType === NODE.Lambda) return rolledUp(valueSymbolOf(ctx, { file, def: value }));
  if (value.nodeType !== NODE.Name && value.nodeType !== NODE.MemberAccess) return [];
  if (value.nodeType === NODE.Name) {
    const followed = parameterValue(value);
    if (followed !== null) return followed;
    const nested = nestedDefNamed(ctx, uri, value);
    if (nested !== null) return rolledUp(valueSymbolOf(ctx, nested));
  }
  // answerAt reads it by the named symbol it is written in, the one around `value`.
  const name = value.nodeType === NODE.MemberAccess ? (value.d.member as ParseNode) : value;
  const answer = ctx.answerAt(file, uri, name, value);
  const ran = "nodes" in answer ? calledDef(ctx, answer.nodes) : null;
  return ran === null ? [] : [{ node: ran.node, called: { file, uri, value, init: ran.init } }];
};
/** The named symbol around a lambda or a nested def as a candidate: a call of the value runs the lambda or the def, not it. */
const rolledUp = (node: number | null): MayCandidate[] => (node === null ? [] : [{ node, called: null }]);
/**
 * The named symbol a lambda or nested def written as a value stands for as a may edge candidate:
 * the one whose body evaluates it (bodyNamedDef), so one written in a def's decorator, default or
 * annotation, or a class's decorator or bases, is the scope around that def or class's. Null when
 * there is none. Only the value reading takes it; who owns a call stays namedSymbolOf's and callOwner's.
 */
const valueSymbolOf = (ctx: RuleContext, d: Def): number | null => {
  const named = bodyNamedDef(d.def);
  return named === null ? null : ctx.facts.nodeNamed(ctx.facts.uriOf(d.file), named.d.name as ParseNode);
};
