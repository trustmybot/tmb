// What a value written in a def's body holds, for a called pytest fixture parameter (README.md, "A
// called fixture parameter") and a called variable (README.md, "Calls"), what a decorated def's name
// holds once its decorators ran (README.md, "A call of a decorated def"), and the facts tool.ts asks
// pyright for them. A call on a decorator line is a call like any other, so it too gains the
// wrapper a decorated def's name holds (README.md, "A call of a decorated def"). A def nested in a function, or a lambda, that a value is proven to hold is a use of the
// named symbol around it: tool.ts maps it there (CODE_GRAPH.md, "Granularity").
import { childrenOf, FIXTURE_NODE, type ParseNode, scopeBindingNames, SIMPLE_ARGUMENT } from "./fixtures.ts";

/** A def of the repo, or a lambda of it: its file and its syntax node. */
export type Def = { file: string; def: ParseNode };

/** What the rules ask pyright, through tool.ts. */
export interface DecoratorFacts {
  /** The one def of the repo a name or attribute written in `file` holds, proven by pyright's definition and every binding of it; null otherwise. */
  defNamed(file: string, expr: ParseNode): Def | null;
  /** Whether a name or attribute written in `file` is proven to be the standard library's object of this full name, such as `typing.overload`, declared outside the repo. */
  isStandard(file: string, expr: ParseNode, fullName: string): boolean;
  /** Whether a `global` or `nonlocal` statement anywhere under a scope, nested defs included, names `name`, so a binding may come from elsewhere. */
  declaredOutside(scope: ParseNode, name: string): boolean;
  /** The one def of the repo a call's callee written in `file` resolves to, as the tool resolves any call to one declaration: pyright's definition, statically bound, so an override in a subclass does not matter; null otherwise. */
  calledDef(file: string, callee: ParseNode): Def | null;
}

/** The builtins a decorator may name that leave the function a call of the method runs as it was. */
const PASS_THROUGH_BUILTINS = ["builtins.staticmethod", "builtins.classmethod"] as const;
/** How many returned calls the reading of what a call returns follows, from G to the function its nested def is in: as many steps as the alias chain's. */
const MAX_RETURNED_CALLS = 4;
/** pyright's `ParamCategory.Simple`: a parameter written as a name alone. */
const SIMPLE_PARAMETER = 0;
const UPDATE_WRAPPER = "functools.update_wrapper";
const WRAPS = "functools.wraps";
/** `typing.cast(T, X)` returns X unchanged by its documented definition. */
const CAST = "typing.cast";

const decoratorsOf = (d: ParseNode): ParseNode[] => (d.d.decorators as ParseNode[] | undefined) ?? [];

/**
 * The one def or lambda of the repo a value written in `owner`'s own body holds, so that calling the
 * value calls it. `owner` is the def, or the module, whose scope the value is written in:
 * (a) a def nested directly in `owner`, read through the standard library's wrappers (nestedReturned),
 *     or a lambda written as the value itself;
 * (b) a call `g(…)` of one def of the repo whose every return gives one def nested in it or in a
 *     def it returns a call of, or one lambda (factoryReturned);
 * (c) a name or attribute that holds one undecorated def of the repo (DecoratorFacts.defNamed).
 * Null for anything else: `functools.partial`, a class or an instance, a parameter, a name bound more
 * than once, or a def decorated otherwise. A def nested in a function, or a lambda, is no node: the
 * caller answers with the named symbol around it.
 */
export function valueDef(owner: Def, value: ParseNode, facts: DecoratorFacts): Def | null {
  if (value.nodeType === FIXTURE_NODE.Lambda) return owner.def.nodeType === FIXTURE_NODE.Function ? { file: owner.file, def: value } : null;
  const nested = nestedReturned(owner, value, facts);
  if (nested !== null) return { file: owner.file, def: nested };
  if (value.nodeType === FIXTURE_NODE.Call) {
    const factory = facts.defNamed(owner.file, value.d.leftExpr as ParseNode);
    return factory === null ? null : factoryReturned(factory, facts);
  }
  if (value.nodeType !== FIXTURE_NODE.Name && value.nodeType !== FIXTURE_NODE.MemberAccess) return null;
  const held = facts.defNamed(owner.file, value);
  return held !== null && decoratorsOf(held.def).length === 0 ? held : null;
}

/**
 * The wrapper a call of the decorated def `f` runs first (README.md, "A call of a decorated def"):
 * `@g` above `def f` rebinds `f` to `g(f)`, and `@g(args)` to `g(args)(f)`, so the name holds what
 * its top decorator, applied last, returned. The decorators are read from the top one down: one
 * proven to return its argument unchanged (decoratorShape's "argument", `@staticmethod`,
 * `@classmethod` and `@functools.wraps(…)`) passes to the next one down; one proven to return a
 * nested def (sameNested) is the answer; anything else, or none left, is null. A bare `@g` is one def
 * of the repo read by decoratorShape; a factory `@g(args)` is one such def proven to return a nested
 * def D (sameNested), and D is read by decoratorShape in turn. A wrapper is no node: the caller
 * answers with the named symbol around it.
 */
export function decoratedWrapper(f: Def, facts: DecoratorFacts): Def | null {
  for (const decorator of decoratorsOf(f.def)) {
    const expr = decorator.d.expr as ParseNode;
    let applier: Def | null = null;
    if (expr.nodeType === FIXTURE_NODE.Call) {
      if (facts.isStandard(f.file, expr.d.leftExpr as ParseNode, WRAPS)) continue;
      const factory = undecorated(facts.defNamed(f.file, expr.d.leftExpr as ParseNode));
      // The def D the factory returns was read by nestedReturned: undecorated or decorated by `functools.wraps(…)` alone.
      applier = factory === null || !plainFunction(factory.def) ? null : sameNested(factory, facts);
    } else {
      if (PASS_THROUGH_BUILTINS.some((name) => facts.isStandard(f.file, expr, name))) continue;
      applier = undecorated(facts.defNamed(f.file, expr));
    }
    const shape = applier === null ? null : decoratorShape(applier, facts);
    if (shape === null) return null;
    if (shape !== "argument") return shape;
  }
  return null;
}

/**
 * What a decorator function G does to the value it is given, from every `return` of its own body: G
 * is a def, not async and no generator. "argument" when every return gives its value parameter
 * (valueParameter) read through `typing.cast`; the wrapper W when G is proven to return it
 * (sameNested). Null otherwise: no return, a return of anything else, two different defs. The
 * caller has checked G's own decorators.
 */
function decoratorShape(g: Def, facts: DecoratorFacts): "argument" | Def | null {
  if (!plainFunction(g.def)) return null;
  const returns = ownReturns(g.def);
  if (returns === null || returns.length === 0) return null;
  const parameter = valueParameter(g.def, facts);
  if (parameter !== null && returns.every((r) => isName(throughCasts(g.file, r.d.expr as ParseNode | undefined, facts), parameter))) return "argument";
  return sameNested(g, facts);
}

/** Whether a def is one whose call runs its body and returns what it returns: a def, not async. */
function plainFunction(fn: ParseNode): boolean {
  return fn.nodeType === FIXTURE_NODE.Function && fn.d.isAsync !== true;
}

/** The def itself when it has no decorator, which may make its name hold something else; null otherwise. */
const undecorated = (d: Def | null): Def | null => (d !== null && decoratorsOf(d.def).length === 0 ? d : null);

/**
 * The nested def W a call of G returns, from every `return` of G's own body, one at least: each
 * gives (a) the same def nested directly in G (nestedReturned), or (b) read through `typing.cast`, a
 * call whose callee resolves to one def H of the repo (DecoratorFacts.calledDef), undecorated, not
 * async and no generator, that returns W by this same reading. All returns lead to the one same W,
 * through at most `calls` returned calls; a def met again on the chain, a cycle, proves nothing.
 * Null when G yields, a return gives a parameter or anything else, or two give different things.
 * The caller has checked G itself.
 */
function sameNested(g: Def, facts: DecoratorFacts, calls = MAX_RETURNED_CALLS, chain: ReadonlySet<ParseNode> = new Set()): Def | null {
  const returns = ownReturns(g.def);
  if (returns === null || returns.length === 0) return null;
  const onChain = new Set([...chain, g.def]);
  let found: Def | null = null;
  for (const r of returns) {
    const value = r.d.expr as ParseNode | undefined;
    const nested = nestedReturned(g, value, facts);
    const w = nested !== null ? { file: g.file, def: nested } : returnedCall(g, value, facts, calls, onChain);
    if (w === null || (found !== null && w.def !== found.def)) return null;
    found = w;
  }
  return found;
}

/** The nested def a return value of G gives when it is a call, read through `typing.cast`, of one def H of the repo that sameNested proves returns it; null for anything else, a def already on the chain, or no call left to follow. */
function returnedCall(g: Def, value: ParseNode | undefined, facts: DecoratorFacts, calls: number, onChain: ReadonlySet<ParseNode>): Def | null {
  if (calls === 0) return null;
  const call = throughCasts(g.file, value, facts);
  if (call?.nodeType !== FIXTURE_NODE.Call) return null;
  const h = undecorated(facts.calledDef(g.file, call.d.leftExpr as ParseNode));
  if (h === null || !plainFunction(h.def) || onChain.has(h.def)) return null;
  return sameNested(h, facts, calls - 1, onChain);
}

/**
 * The parameter a decorator function is given its value in: its first, after `self` or `cls` when
 * it is a method, written as a plain name and bound nowhere else in it, with no `global` or
 * `nonlocal` naming it under it. Null for none.
 */
function valueParameter(fn: ParseNode, facts: DecoratorFacts): string | null {
  const p = (fn.d.params as ParseNode[])[isMethod(fn) ? 1 : 0];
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

/** A value with every `typing.cast(T, X)` around it, proven the standard library's, read as its X; a cast written otherwise is left as it is. */
function throughCasts(file: string, value: ParseNode | undefined, facts: DecoratorFacts): ParseNode | undefined {
  let v = value;
  while (v?.nodeType === FIXTURE_NODE.Call && facts.isStandard(file, v.d.leftExpr as ParseNode, CAST)) {
    const inner = castValue(v);
    if (inner === null) return v;
    v = inner;
  }
  return v;
}

const isName = (e: ParseNode | undefined, name: string): boolean => e?.nodeType === FIXTURE_NODE.Name && e.d.value === name;

/**
 * The def or lambda a call of a factory G gives back, by reading G's own body: G is undecorated, not
 * async and no generator, and G is proven to return a nested def W (sameNested: the same def nested
 * directly in G, or through returned calls of other defs of the repo), or G has one `return`, whose
 * value is a lambda written in it. Two returns giving different things, a return of anything else,
 * or no return prove nothing. A caller that holds a call `g(…)(x)`, or a decorator line `@g(args)`,
 * learns from it what the second call runs.
 */
export function factoryReturned(g: Def, facts: DecoratorFacts): Def | null {
  const fn = g.def;
  if (fn.nodeType !== FIXTURE_NODE.Function || fn.d.isAsync === true || decoratorsOf(fn).length > 0) return null;
  const returns = ownReturns(fn);
  if (returns === null || returns.length === 0) return null;
  const values = returns.map((r) => r.d.expr as ParseNode | undefined);
  if (values.length === 1 && values[0]?.nodeType === FIXTURE_NODE.Lambda) return { file: g.file, def: values[0] };
  return sameNested(g, facts);
}

/**
 * The def a value written in G's own body gives, written as `W`, `functools.update_wrapper(W, …)`,
 * `functools.wraps(…)(W)` or `typing.cast(T, W)`, nested in one another at any depth, the functools
 * and typing names proven the standard library's, which return W by their documented definition.
 * G must be a def; W a def nested directly in it whose name has that def as its only binding in G's
 * scope, with no `global` or `nonlocal` naming it under G, undecorated or decorated by
 * `functools.wraps(…)` alone. Null otherwise.
 */
function nestedReturned(g: Def, value: ParseNode | undefined, facts: DecoratorFacts): ParseNode | null {
  if (g.def.nodeType !== FIXTURE_NODE.Function) return null;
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
  const w = bindings.length === 1 ? bindings[0]!.node : undefined;
  if (w?.nodeType !== FIXTURE_NODE.Function || facts.declaredOutside(g.def, name)) return null;
  const plain = decoratorsOf(w).every((decorator) => {
    const expr = decorator.d.expr as ParseNode;
    return expr.nodeType === FIXTURE_NODE.Call && facts.isStandard(g.file, expr.d.leftExpr as ParseNode, WRAPS);
  });
  return plain ? w : null;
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
