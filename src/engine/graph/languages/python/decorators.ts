// What a decorator does to a call (CODE_GRAPH.md, "A decorator's calls"). pyright says where a name
// points; it does not say what a decorator does to the value a def's name ends up holding. This rule
// reads that from Python's own semantics, and only where they prove it:
// - a decorator line `@f(...)` above a def calls `f(...)` and then calls what it returned with the
//   def: when every return of F gives one def W nested in it, the line also reaches W (factory);
//   when F also works as a plain decorator, its returns differing, the line reaches W only where the
//   call leaves a parameter None whose `is None` test folds every return F can take to W (dual use);
// - a call of a decorated def D calls what D's name holds after each decorator ran, innermost first:
//   when every decorator is proven and the last value is a wrapper W, the call also reaches W.
// It only appends nodes to an answer pyright's declaration gave; it never changes or removes one.
// tool.ts asks pyright the facts below and hands them here; the rule reads pyright's syntax tree.
import { childrenOf, FIXTURE_NODE, type ParseNode, scopeBindingNames, SIMPLE_ARGUMENT } from "./fixtures.ts";

/** A def of the repo: its file and its syntax node. */
export type Def = { file: string; def: ParseNode };

/** What the rule asks pyright, through tool.ts. */
export interface DecoratorFacts {
  /** The one def of the repo a name or attribute written in `file` holds, proven by pyright's definition and every binding of it; null otherwise. */
  defNamed(file: string, expr: ParseNode): Def | null;
  /** Whether a name or attribute written in `file` is proven to be the standard library's object of this full name, such as `functools.wraps`, declared outside the repo. */
  isStandard(file: string, expr: ParseNode, fullName: string): boolean;
  /** The node of the graph a def is, by its index in ToolInput.nodes; null when it is none. */
  nodeOf(d: Def): number | null;
  /** Whether a `global` or `nonlocal` statement anywhere under a scope, nested defs included, names `name`, so a binding may come from elsewhere. */
  declaredOutside(scope: ParseNode, name: string): boolean;
}

/** The builtins a decorator may name that leave the function a call reaches as it was: the call of the method runs the function they hold. */
const VALUE_PRESERVING = ["builtins.staticmethod", "builtins.classmethod"] as const;
const UPDATE_WRAPPER = "functools.update_wrapper";
const WRAPS = "functools.wraps";
/** `typing.cast(T, X)` returns X unchanged by its documented definition; `typing_extensions.cast` is the same function. */
const CAST = "typing.cast";
/** pyright's `ParamCategory.Simple`: a parameter written as a name alone. */
const SIMPLE_PARAMETER = 0;
/** pyright's node types the dual-use fold reads: `if`, a binary operation, a constant, and the blocks whose returns it does not read (`while`, `for`, `try`, `with`, `match`). */
const IF = 22;
const BINARY_OPERATION = 7;
const CONSTANT = 14;
const BRANCHING_BLOCKS: ReadonlySet<number> = new Set([57, 29, 53, 58, 63]);
/** pyright's `OperatorType.Is` and `OperatorType.IsNot`. */
const IS = 39;
const IS_NOT = 40;
/** pyright's `KeywordType.None`, a constant's `constType` for `None`. */
const NONE_KEYWORD = 27;

/** What a decorator function does to the value it is given: returns it unchanged, or returns a wrapper def nested in it (forwards: every return of the wrapper calls the value). */
type Shape = { kind: "argument" } | { kind: "wrapper"; wrapper: Def; forwards: boolean };

/** The value a name holds once its decorators ran, and whether each wrapper on the way forwards to the value it was given. */
type Held = { value: Def; forwards: boolean };

/**
 * The nodes a call also reaches through decorators, beside `callee`, the one def pyright's
 * declaration names as the call's answer. `site.call` is the call's own syntax node, or, for a bare
 * decorator `@expr`, its expression, which Python calls with the def once and whose result it never
 * calls again: only the wrapper rule applies to it.
 */
export function decoratorTargets(site: { file: string; call: ParseNode }, callee: Def, facts: DecoratorFacts): number[] {
  const out: number[] = [];
  const add = (d: Def | null): void => {
    const node = d === null ? null : facts.nodeOf(d);
    if (node !== null && !out.includes(node)) out.push(node);
  };
  // The wrapper rule: a decorated def's name holds the last decorator's value.
  if (decoratorsOf(callee).length > 0) {
    const held = heldValue(callee, facts, new Set());
    if (held !== null && held.value.def !== callee.def) add(held.value);
  }
  // The factory rule: a decorator line written as a call above a def, not above a class.
  const decorator = site.call.parent;
  if (site.call.nodeType === FIXTURE_NODE.Call && decorator?.nodeType === FIXTURE_NODE.Decorator && decorator.parent?.nodeType === FIXTURE_NODE.Function) {
    // A factory that also works as a plain decorator: a must edge only where this line's arguments fold its returns to the one nested def.
    add(factoryWrapper(callee, facts, new Set()) ?? dualUseWrapper(callee, site.call, facts));
  }
  return out;
}

const decoratorsOf = (d: Def): ParseNode[] => (d.def.d.decorators as ParseNode[] | undefined) ?? [];

/**
 * The one def of the repo a value written in `owner`'s own body holds, so that calling the value
 * calls that def, for a called pytest fixture parameter (README.md, "A called fixture parameter"):
 * (a) a def nested directly in `owner`, read as a wrapper's return is (wrapperReturned), undecorated
 * or decorated by `functools.wraps(…)` alone; (b) a call `g(…)` of one def of the repo whose every
 * return gives the same def nested in it (factoryWrapper); (c) a name or attribute that holds one
 * undecorated def of the repo (DecoratorFacts.defNamed). Null for anything else: a lambda,
 * `functools.partial`, a class or an instance, a parameter, or a def decorated otherwise.
 */
export function valueDef(owner: Def, value: ParseNode, facts: DecoratorFacts): Def | null {
  const nested = wrapperReturned(owner, value, facts);
  if (nested !== null) return { file: owner.file, def: nested };
  if (value.nodeType === FIXTURE_NODE.Call) {
    const factory = facts.defNamed(owner.file, value.d.leftExpr as ParseNode);
    return factory === null ? null : factoryWrapper(factory, facts, new Set());
  }
  if (value.nodeType !== FIXTURE_NODE.Name && value.nodeType !== FIXTURE_NODE.MemberAccess) return null;
  const held = facts.defNamed(owner.file, value);
  return held !== null && decoratorsOf(held).length === 0 ? held : null;
}

/**
 * What a def's name holds once its decorators ran, innermost first: a bare `@g` naming one def of the
 * repo that returns its argument or a wrapper; `@f(...)` whose F returns a wrapper that, as a
 * decorator, does the same; `@staticmethod` and `@classmethod`, the builtins. Null when any decorator
 * is not proven, or a def is met again on the way.
 */
function heldValue(d: Def, facts: DecoratorFacts, seen: Set<ParseNode>): Held | null {
  if (seen.has(d.def)) return null;
  seen.add(d.def);
  let held: Held = { value: d, forwards: true };
  for (const decorator of [...decoratorsOf(d)].reverse()) {
    const expr = decorator.d.expr as ParseNode;
    let applier: Def | null;
    if (expr.nodeType === FIXTURE_NODE.Call) {
      const factory = facts.defNamed(d.file, expr.d.leftExpr as ParseNode);
      applier = factory === null ? null : factoryWrapper(factory, facts, seen);
    } else {
      if (VALUE_PRESERVING.some((name) => facts.isStandard(d.file, expr, name))) continue;
      applier = facts.defNamed(d.file, expr);
    }
    const shape = applier === null ? null : decoratorShape(applier, facts, false);
    if (shape === null) return null;
    if (shape.kind === "wrapper") held = { value: shape.wrapper, forwards: held.forwards && shape.forwards };
  }
  return held;
}

/**
 * The def a factory F returns as a wrapper (decoratorShape), which a decorator line `@f(...)` calls
 * next. F may be decorated only when what its name holds is proven and each wrapper on the way
 * forwards, so calling the name still returns F's result.
 */
function factoryWrapper(f: Def, facts: DecoratorFacts, seen: Set<ParseNode>): Def | null {
  if (!callsItself(f, facts, seen)) return null;
  const shape = decoratorShape(f, facts, true);
  return shape?.kind === "wrapper" ? shape.wrapper : null;
}

/** Whether calling a factory's name calls the factory's own body: it is undecorated, or what its name holds is proven and each wrapper on the way forwards. */
function callsItself(f: Def, facts: DecoratorFacts, seen: Set<ParseNode>): boolean {
  if (decoratorsOf(f).length === 0) return true;
  const held = heldValue(f, facts, new Set(seen));
  return held !== null && held.forwards;
}

/**
 * The def a decorator line `@f(...)` reaches as a must edge when F also works as a plain decorator,
 * so that its returns differ (README.md, "The decorator module"): F proven as factoryWrapper proves
 * it, not async and no generator, no return of it in a loop, `try`, `with` or `match`, and F's body
 * read with every guarded parameter None, as this call leaves it: each `if p is None` takes its body
 * and each `if p is not None` its `else`, every other test both. When every return that read reaches
 * gives the same def W nested in F (wrapperReturned), W runs at this line. A guarded parameter p
 * (noneGuarded) defaults to None, is bound nowhere else in F, and is given no argument by the call.
 */
function dualUseWrapper(f: Def, call: ParseNode, facts: DecoratorFacts): Def | null {
  const fn = f.def;
  if (fn.d.isAsync || !callsItself(f, facts, new Set())) return null;
  const returns = ownReturns(fn);
  if (returns === null || returns.length === 0 || returns.some((r) => inBranchingBlock(r, fn))) return null;
  const guarded = noneGuarded(fn, call, facts);
  if (guarded.size === 0) return null;
  // Whether `p is None` holds (true), fails (false), or the test is no such comparison (null).
  const known = (test: ParseNode): boolean | null => {
    if (test.nodeType !== BINARY_OPERATION || (test.d.operator !== IS && test.d.operator !== IS_NOT)) return null;
    const left = test.d.leftExpr as ParseNode;
    const right = test.d.rightExpr as ParseNode;
    if (left.nodeType !== FIXTURE_NODE.Name || !guarded.has(left.d.value as string) || !isNone(right)) return null;
    return test.d.operator === IS;
  };
  const reached: ParseNode[] = [];
  // Each walk says whether every path through the statements it read ends in a return.
  const walk = (statements: readonly ParseNode[]): boolean => statements.some((s) => step(s));
  const step = (s: ParseNode): boolean => {
    if (s.nodeType === FIXTURE_NODE.StatementList) {
      const r = (s.d.statements as ParseNode[]).find((simple) => simple.nodeType === FIXTURE_NODE.Return);
      if (r !== undefined) reached.push(r);
      return r !== undefined;
    }
    if (s.nodeType !== IF) return false;
    const test = known(s.d.testExpr as ParseNode);
    const ifEnds = test === false || walk((s.d.ifSuite as ParseNode).d.statements as ParseNode[]);
    const other = s.d.elseSuite as ParseNode | undefined;
    const elseEnds = test === true || (other !== undefined && (other.nodeType === IF ? step(other) : walk(other.d.statements as ParseNode[])));
    return ifEnds && elseEnds;
  };
  walk((fn.d.suite as ParseNode).d.statements as ParseNode[]);
  let wrapper: ParseNode | null = null;
  for (const r of reached) {
    const w = wrapperReturned(f, r.d.expr as ParseNode | undefined, facts);
    if (w === null || (wrapper !== null && w !== wrapper)) return null;
    wrapper = w;
  }
  return wrapper === null ? null : { file: f.file, def: wrapper };
}

/**
 * The parameters of F a call leaves None: each written as a name alone with the default `None`,
 * bound nowhere else in F, with no `global` or `nonlocal` naming it under F, and given no argument
 * by the call: no `p=`, no positional argument that reaches it (counting `self` or `cls` as bound in
 * a method, the reading that reaches more), and none at all when the call unpacks `*` or `**`.
 */
function noneGuarded(fn: ParseNode, call: ParseNode, facts: DecoratorFacts): Set<string> {
  const out = new Set<string>();
  const args = call.d.args as ParseNode[];
  if (args.some((a) => a.d.argCategory !== SIMPLE_ARGUMENT)) return out;
  const positional = args.filter((a) => a.d.name === undefined).length + (isMethod(fn) ? 1 : 0);
  const keywords = new Set(args.filter((a) => a.d.name !== undefined).map((a) => a.d.name.d.value as string));
  let slot = 0;
  let keywordOnly = false;
  for (const p of fn.d.params as ParseNode[]) {
    if (p.d.category !== SIMPLE_PARAMETER) keywordOnly = true;
    // pyright writes the `/` marker as a simple parameter with no name.
    if (p.d.category !== SIMPLE_PARAMETER || p.d.name === undefined) continue;
    const name = p.d.name.d.value as string;
    const reachedByPosition = !keywordOnly && slot < positional;
    slot++;
    if (!isNone(p.d.defaultValue as ParseNode | undefined) || reachedByPosition || keywords.has(name)) continue;
    if (scopeBindingNames(fn).filter((b) => b.name.d.value === name).length !== 1 || facts.declaredOutside(fn, name)) continue;
    out.add(name);
  }
  return out;
}

/** Whether a statement of a def's own body is inside a loop, `try`, `with` or `match` of that body, where whether it runs is not read. */
function inBranchingBlock(statement: ParseNode, fn: ParseNode): boolean {
  for (let n = statement.parent; n !== undefined && n !== fn; n = n.parent) if (BRANCHING_BLOCKS.has(n.nodeType)) return true;
  return false;
}

const isNone = (e: ParseNode | undefined): boolean => e?.nodeType === CONSTANT && e.d.constType === NONE_KEYWORD;

/**
 * What a decorator function G does to its argument, from every `return` of its own body: G is a def
 * that is not async, not a generator and, unless `decorated` allows it, undecorated. It returns its
 * argument when every return gives its first parameter (after `self` or `cls` in a method),
 * unrebound, read through `typing.cast` (throughCasts); it returns a wrapper when every return gives
 * the same def W nested directly in it (wrapperReturned). No return, a return of anything else, or two different defs prove nothing.
 */
function decoratorShape(g: Def, facts: DecoratorFacts, decorated: boolean): Shape | null {
  const fn = g.def;
  if (fn.d.isAsync || (!decorated && decoratorsOf(g).length > 0)) return null;
  const returns = ownReturns(fn);
  if (returns === null || returns.length === 0) return null;
  const parameter = valueParameter(fn, facts);
  if (parameter !== null && returns.every((r) => isName(throughCasts(g.file, r.d.expr as ParseNode | undefined, facts), parameter))) return { kind: "argument" };
  let wrapper: ParseNode | null = null;
  for (const r of returns) {
    const w = wrapperReturned(g, r.d.expr as ParseNode | undefined, facts);
    if (w === null || (wrapper !== null && w !== wrapper)) return null;
    wrapper = w;
  }
  const w: Def = { file: g.file, def: wrapper! };
  return { kind: "wrapper", wrapper: w, forwards: parameter !== null && forwards(w, parameter, facts) };
}

/**
 * The def a return's value gives, written as `W`, `functools.update_wrapper(W, …)`,
 * `functools.wraps(…)(W)` or `typing.cast(T, W)`, nested in one another at any depth, the functools
 * and typing names proven the standard library's, which return W by their documented definition.
 * W must be a def whose name has that def as its only binding in G's scope, with no `global` or
 * `nonlocal` naming it under G, and be undecorated or decorated by `functools.wraps(…)` alone.
 */
function wrapperReturned(g: Def, value: ParseNode | undefined, facts: DecoratorFacts): ParseNode | null {
  let named: ParseNode | null = value ?? null;
  while (named !== null && named.nodeType === FIXTURE_NODE.Call) {
    const callee = named.d.leftExpr as ParseNode;
    if (facts.isStandard(g.file, callee, UPDATE_WRAPPER)) named = firstPositional(named);
    else if (callee.nodeType === FIXTURE_NODE.Call && facts.isStandard(g.file, callee.d.leftExpr as ParseNode, WRAPS) && (named.d.args as ParseNode[]).length === 1) named = firstPositional(named);
    else if (facts.isStandard(g.file, callee, CAST)) named = castValue(named);
    else return null;
  }
  if (named === null || named.nodeType !== FIXTURE_NODE.Name) return null;
  const name = named.d.value as string;
  const bindings = scopeBindingNames(g.def).filter((b) => b.name.d.value === name);
  if (bindings.length !== 1 || bindings[0]!.node?.nodeType !== FIXTURE_NODE.Function || facts.declaredOutside(g.def, name)) return null;
  const w = bindings[0]!.node;
  const plain = (decoratorsOf({ file: g.file, def: w }) ?? []).every((decorator) => {
    const expr = decorator.d.expr as ParseNode;
    return expr.nodeType === FIXTURE_NODE.Call && facts.isStandard(g.file, expr.d.leftExpr as ParseNode, WRAPS);
  });
  return plain ? w : null;
}

/** Whether a wrapper forwards: not async, and every return of its own body, read through `typing.cast` (throughCasts), calls the decorator's parameter, which the wrapper does not bind. */
function forwards(w: Def, parameter: string, facts: DecoratorFacts): boolean {
  if (w.def.d.isAsync) return false;
  if (scopeBindingNames(w.def).some((b) => b.name.d.value === parameter)) return false;
  const returns = ownReturns(w.def);
  if (returns === null || returns.length === 0) return false;
  return returns.every((r) => {
    const value = throughCasts(w.file, r.d.expr as ParseNode | undefined, facts);
    return value?.nodeType === FIXTURE_NODE.Call && isName(value.d.leftExpr, parameter);
  });
}

/**
 * The parameter a decorator function is given its value in: its first, after `self` or `cls` when it
 * is a method, written as a plain name and bound nowhere else in it, with no `global` or `nonlocal`
 * naming it under it. Null for none.
 */
function valueParameter(fn: ParseNode, facts: DecoratorFacts): string | null {
  const params = fn.d.params as ParseNode[];
  const p = params[isMethod(fn) ? 1 : 0];
  if (p === undefined || p.d.category !== SIMPLE_PARAMETER || p.d.name === undefined) return null;
  const name = p.d.name.d.value as string;
  if (scopeBindingNames(fn).filter((b) => b.name.d.value === name).length !== 1 || facts.declaredOutside(fn, name)) return null;
  return name;
}

/** Whether a def is written directly in a class body, its nearest scope a class. */
function isMethod(fn: ParseNode): boolean {
  for (let n = fn.parent; n !== undefined; n = n.parent) {
    if (n.nodeType === FIXTURE_NODE.Class) return true;
    if (n.nodeType === FIXTURE_NODE.Function || n.nodeType === FIXTURE_NODE.Lambda) return false;
  }
  return false;
}

/** The `return` statements of a def's own body, not in a def, class or lambda nested in it; null when the body yields, a generator. */
function ownReturns(fn: ParseNode): ParseNode[] | null {
  const returns: ParseNode[] = [];
  let yields = false;
  const visit = (n: ParseNode): void => {
    if (n !== fn && (n.nodeType === FIXTURE_NODE.Function || n.nodeType === FIXTURE_NODE.Class || n.nodeType === FIXTURE_NODE.Lambda)) return;
    if (n.nodeType === FIXTURE_NODE.Yield || n.nodeType === FIXTURE_NODE.YieldFrom) yields = true;
    if (n.nodeType === FIXTURE_NODE.Return) returns.push(n);
    // A def's decorators, parameters and annotations run where it is written, not in its body.
    const children = n === fn ? [fn.d.suite as ParseNode] : childrenOf(n);
    for (const child of children) visit(child);
  };
  visit(fn);
  return yields ? null : returns;
}

/** A value with every `typing.cast(T, X)` around it, proven the standard library's, read as its X; a cast whose arguments are written otherwise is left as it is. */
function throughCasts(file: string, value: ParseNode | undefined, facts: DecoratorFacts): ParseNode | undefined {
  let v = value;
  while (v?.nodeType === FIXTURE_NODE.Call && facts.isStandard(file, v.d.leftExpr as ParseNode, CAST)) {
    const inner = castValue(v);
    if (inner === null) return v;
    v = inner;
  }
  return v;
}

/** The value `typing.cast(T, X)` returns, X, when the call is written with exactly those two plain positional arguments; null otherwise. */
function castValue(call: ParseNode): ParseNode | null {
  const args = call.d.args as ParseNode[];
  if (args.length !== 2 || args.some((a) => a.d.argCategory !== SIMPLE_ARGUMENT || a.d.name !== undefined)) return null;
  return args[1]!.d.valueExpr as ParseNode;
}

/** The value of a call's first argument when it is written as a plain positional argument; null otherwise. */
function firstPositional(call: ParseNode): ParseNode | null {
  const first = (call.d.args as ParseNode[])[0];
  return first === undefined || first.d.argCategory !== SIMPLE_ARGUMENT || first.d.name !== undefined ? null : (first.d.valueExpr as ParseNode);
}

const isName = (e: ParseNode | undefined, name: string): boolean => e?.nodeType === FIXTURE_NODE.Name && e.d.value === name;
