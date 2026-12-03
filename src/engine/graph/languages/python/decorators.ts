// What a value written in a def's body holds, for a called pytest fixture parameter (README.md, "A
// called fixture parameter") and a called variable (README.md, "Calls"), and the facts tool.ts asks
// pyright for it. A decorator line reaches the decorator alone (CODE_GRAPH.md, "A decorator's
// calls"): nothing here reads what a decorator does to a decorated def. A def nested in a function,
// or a lambda, that a value is proven to hold is a use of the named symbol around it: tool.ts maps
// it there (CODE_GRAPH.md, "Granularity").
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
}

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
 * (b) a call `g(…)` of one def of the repo whose every return gives one def or lambda nested in it
 *     (factoryReturned);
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
 * The def or lambda a call of a factory G gives back, by reading G's own body: G is undecorated, not
 * async and no generator, and every `return` of its own body, one at least, gives the same def W
 * nested directly in G (nestedReturned), or G has one `return`, whose value is a lambda written in
 * it. Two returns giving different defs, a return of anything else, or no return prove nothing.
 */
function factoryReturned(g: Def, facts: DecoratorFacts): Def | null {
  const fn = g.def;
  if (fn.nodeType !== FIXTURE_NODE.Function || fn.d.isAsync === true || decoratorsOf(fn).length > 0) return null;
  const returns = ownReturns(fn);
  if (returns === null || returns.length === 0) return null;
  const values = returns.map((r) => r.d.expr as ParseNode | undefined);
  if (values.length === 1 && values[0]?.nodeType === FIXTURE_NODE.Lambda) return { file: g.file, def: values[0] };
  let nested: ParseNode | null = null;
  for (const value of values) {
    const w = nestedReturned(g, value, facts);
    if (w === null || (nested !== null && w !== nested)) return null;
    nested = w;
  }
  return { file: g.file, def: nested! };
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
