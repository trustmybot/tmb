// The decorator module of Python's way B (README.md, "The decorator module"). A decorator runs where
// a function is defined, and the wrapper it returns runs at each call of the function, yet no call
// site names either. The module adds them to the answers pyright gives the graph's calls:
// 1. Factory application: a decorator written as a call, `@f(...)`, is a call the graph holds. When
//    pyright resolves it to a def that returns a nested def, the call's answer also holds that nested
//    def: Python calls what the factory returns with the decorated function.
// 2. Wrapper: a call pyright resolves to a def whose outermost decorator returns a nested def also
//    holds that nested def: the call runs the wrapper the decorator put in the def's place.
// 3. Attribute lookup: for `X.attr`, a decorator or a call rule 1 or 2 extends, Python runs what its
//    attribute lookup finds on X's class, along the class's method resolution order. When the first
//    class that binds `attr` binds it to anything other than the def pyright named, as
//    `route = lazy(Base.route)` does, the module adds nothing for that def.
// Which nested def a def returns is pyright's answer too: the def pyright's declaration or type at
// a `return`'s expression names, or the argument functools documents its wrapper or partial calls.
// A returned name counts only when the def's own scope binds it once, by that nested def, and no
// `global` or `nonlocal` lets another scope rebind it: pyright's declarations list every binding of
// the name, not the ones that reach the `return`.
// It infers no type: every def, receiver class and base it uses is pyright's answer (CODE_GRAPH.md,
// "Complementary modules for dynamic languages"). It adds no call site, only nodes to an answer.
import { c3Merge, childrenOf, classBindings, FIXTURE_NODE, scopeBindings, type FixtureType, type ParseNode } from "./fixtures.ts";
import type { ToolAnswer, ToolNode } from "../contract.ts";

/**
 * The kinds and enums of pyright's syntax tree the module reads beyond the fixture module's, as
 * pyright 1.1.414, the version tmb pins, numbers them. A test reads them back off a tree pyright parses.
 */
export const DECORATOR_NODE = {
  BinaryOperation: 7,
  Constant: 14,
  If: 22,
  /** pyright's `OperatorType.Is` and `OperatorType.IsNot`. */
  OperatorIs: 39,
  OperatorIsNot: 40,
  /** pyright's `KeywordType.None`, a `Constant`'s `constType` for `None`. */
  KeywordNone: 27,
} as const;

/** A parameter written as a name alone (pyright's `ParamCategory.Simple`); `*`, `*args` and `**kwargs` are not. */
const SIMPLE_PARAMETER = 0;

/** What the module asks of pyright. Each offset is in the text pyright reads now, in UTF-16 code units. */
export interface DecoratorTool {
  /** The graph's nodes, by index. */
  nodes: readonly ToolNode[];
  /** pyright's syntax tree of a file as pyright reads it now. */
  tree(file: string): ParseNode | undefined;
  /** The graph's nodes the name at an offset declares, by "Node labels". */
  declaredAt(file: string, offset: number): number[];
  /** The graph's nodes pyright's definition of the name at an offset names: every one of its declarations that is a node. */
  definedAt(file: string, offset: number): number[];
  /** The class pyright's type definition at an offset names: exactly one class of the graph, held by classes alone; else null. */
  typeAt(file: string, offset: number): FixtureType | null;
  /** What a class's base names, by pyright's definition at an offset: a class, "external" when outside the repo, else null. */
  baseAt(file: string, offset: number): FixtureType | "external" | null;
  /** The graph's nodes pyright's type of an expression names: the def its function type is declared by; else none. */
  functionsOf(file: string, expr: ParseNode): number[];
  /** The standard library's `module.name` pyright's definition of the name at an offset is, such as `functools.partial`; null for any other. */
  stdlibAt(file: string, offset: number): string | null;
}

/**
 * The standard library's callables whose documented result calls an argument they are given, and
 * how to find it: `update_wrapper(wrapper, wrapped)` returns `wrapper`; `partial(func, ...)` returns
 * a callable that calls `func` (https://docs.python.org/3/library/functools.html).
 */
const DOCUMENTED_ARGUMENT: ReadonlyMap<string, { keyword: string | null }> = new Map([
  ["functools.update_wrapper", { keyword: "wrapper" }],
  ["functools.partial", { keyword: null }],
]);
/** `wraps(wrapped)` returns a decorator that returns, from `update_wrapper`, the wrapper it is called with. */
const WRAPS = "functools.wraps";
const STATIC_METHOD = "builtins.staticmethod";

/** pyright's `ArgCategory.Simple`: an argument that is no `*xs` or `**kw` unpacking. */
const SIMPLE_ARGUMENT = 0;

/** The argument a call gives a parameter: the first by position, or by its keyword; null when an unpacking may stand before it. */
function argumentFor(call: ParseNode, keyword: string | null): ParseNode | null {
  const args = call.d.args as ParseNode[];
  if (keyword !== null) {
    const named = args.find((a) => a.d.name?.d.value === keyword);
    if (named !== undefined) return named.d.valueExpr as ParseNode;
  }
  const first = args[0];
  return first === undefined || first.d.name !== undefined || first.d.argCategory !== SIMPLE_ARGUMENT ? null : (first.d.valueExpr as ParseNode);
}

/** A class of the repo the module reads: its file and its node. */
type ClassNode = { file: string; node: ParseNode };

/** The offset of the name an expression ends in: `g` of `g` and `x.g`, else null. */
function lastNameAt(expr: ParseNode): number | null {
  if (expr.nodeType === FIXTURE_NODE.Name) return expr.start;
  if (expr.nodeType === FIXTURE_NODE.MemberAccess) return (expr.d.member as ParseNode).start;
  return null;
}

/** The name a decorator or a callee is written with: `g` of `@g`, `@x.g` and `@x.g(...)`. */
function writtenName(expr: ParseNode): ParseNode | null {
  const callee = expr.nodeType === FIXTURE_NODE.Call ? (expr.d.leftExpr as ParseNode) : expr;
  if (callee.nodeType === FIXTURE_NODE.Name) return callee;
  if (callee.nodeType === FIXTURE_NODE.MemberAccess) return callee.d.member as ParseNode;
  return null;
}

/** Whether a call passes an argument by position: `@g(f)` gives the decorated function's place, `@g()` and `@g(k=1)` do not. */
const givesPositional = (call: ParseNode): boolean => (call.d.args as ParseNode[]).some((a) => a.d.name === undefined);

/** The class or module whose body holds a def directly, past `if` and `try` blocks: whether it is a method. */
function isMethod(fn: ParseNode): boolean {
  for (let n = fn.parent; n !== undefined; n = n.parent) {
    if (n.nodeType === FIXTURE_NODE.Class) return true;
    if (n.nodeType === FIXTURE_NODE.Function || n.nodeType === FIXTURE_NODE.Lambda) return false;
  }
  return false;
}

/** The decorators added to the answers pyright gives the graph's calls. */
export class DecoratorModule {
  /** Each file's defs that are nodes of the graph, by node index, read once. */
  private readonly defsByFile = new Map<string, Map<number, ParseNode>>();
  /** Each def's node index, by its syntax node. */
  private readonly nodeOfDef = new Map<ParseNode, number>();
  /** Each class's method resolution order, itself first; null when unknown. */
  private readonly orders = new Map<ParseNode, ClassNode[] | null>();
  /** Each class body's bindings, by name. */
  private readonly bindings = new Map<ParseNode, Map<string, ParseNode>>();
  /** Each def's own scope's bindings, every one of each name, read once per def. */
  private readonly scopes = new Map<ParseNode, Map<string, (ParseNode | null)[]>>();
  /** The names each def's `global` or `nonlocal` declarations reach, read once per def. */
  private readonly declared = new Map<ParseNode, Set<string>>();

  constructor(private readonly tool: DecoratorTool) {}

  /**
   * The answer for a call, with what its decorators make run added: `callee` is the call's callee
   * in the file's tree, a name or `x.name`. An answer that names no node is left as it is.
   */
  extend(file: string, callee: ParseNode, answer: ToolAnswer): ToolAnswer {
    if (!("nodes" in answer)) return answer;
    const added: number[] = [];
    const call = callee.parent;
    const atDecorator = call?.nodeType === FIXTURE_NODE.Call && call.parent?.nodeType === FIXTURE_NODE.Decorator && call.parent.d.expr === call;
    for (const named of answer.nodes) {
      const def = this.defOf(named);
      // Only a decorator's call or a call of a decorated def can gain nodes.
      if (def === null || (!atDecorator && (def.fn.d.decorators as ParseNode[]).length === 0)) continue;
      const gained = [
        // Rule 1: Python calls what the factory returns with the decorated function.
        ...(atDecorator ? this.returned(def, givesPositional(call!) ? null : false) : []),
        // Rule 2: the call runs the wrapper the def's outermost decorator put in its place.
        ...this.wrappers(def),
      ];
      // The attribute lookup is asked only of a call that gains nodes.
      if (gained.length > 0 && this.lookupKeeps(file, callee, named)) added.push(...gained);
    }
    const nodes = [...new Set([...answer.nodes, ...added])];
    return { nodes: nodes as [number, ...number[]] };
  }

  /** The wrappers a def's outermost decorator returns in its place, by pyright's definition at the decorator's name. */
  private wrappers(def: { file: string; fn: ParseNode }): number[] {
    const decorators = def.fn.d.decorators as ParseNode[];
    if (decorators.length === 0) return [];
    const expr = decorators[0]!.d.expr as ParseNode;
    const name = writtenName(expr);
    if (name === null) return [];
    const callee = expr.nodeType === FIXTURE_NODE.Call ? (expr.d.leftExpr as ParseNode) : expr;
    const out: number[] = [];
    // A node of another name is not the decorator: `@prop.setter` answered with the getter `prop`.
    const decorating = this.tool.definedAt(def.file, name.start).filter((g) => this.tool.nodes[g]!.name === name.d.value);
    for (const g of decorating) {
      const decorator = this.defOf(g);
      if (decorator === null) continue;
      const wrappers: number[] = [];
      if (expr.nodeType !== FIXTURE_NODE.Call) {
        wrappers.push(...this.returned(decorator, true));
      } else {
        for (const made of this.returned(decorator, givesPositional(expr) ? null : false)) {
          const inner = this.defOf(made);
          if (inner !== null) wrappers.push(...this.returned(inner, true));
        }
      }
      if (wrappers.length > 0 && this.lookupKeeps(def.file, callee, g)) out.push(...wrappers);
    }
    return out;
  }

  /**
   * The nested defs a def returns, as nodes, by its `return`s, each read by rule:
   * 1. a def directly inside it that pyright's definition of the returned name, or pyright's type of
   *    the returned expression, names: `return wrapper`, or `return same(inner)` when pyright infers
   *    `same` returns its argument; a returned bare name only when the def's own scope binds it
   *    exactly once, by that nested def, so `return wrapper` after a second `def wrapper`, an
   *    assignment, a `del` or a parameter of that name gives nothing;
   * 2. else, for a call pyright resolves to `functools.update_wrapper`, `functools.wraps(...)(...)` or
   *    `functools.partial`, the nested def the argument they document as called gives, by rule 1 or 2;
   * 3. else none: `return REG.add(later)` returns what `add` returns, not `later`.
   * `first`: whether the def's first parameter, past a method's `self` or `cls`, is given (true), not
   * given (false) or unknown (null); a `return` under `if <first> is None`, or `is not None`, is read
   * by that branch.
   */
  private returned({ file, fn }: { file: string; fn: ParseNode }, first: boolean | null): number[] {
    const owned = new Set<number>();
    const own = (node: ParseNode): void => {
      for (const child of childrenOf(node)) {
        if (child.nodeType === FIXTURE_NODE.Function) {
          const index = this.nodeOf(file, child);
          if (index !== undefined) owned.add(index);
          continue;
        }
        if (child.nodeType === FIXTURE_NODE.Class || child.nodeType === FIXTURE_NODE.Lambda) continue;
        own(child);
      }
    };
    own(fn.d.suite as ParseNode);
    if (owned.size === 0) return [];
    const params = fn.d.params as ParseNode[];
    // The positional parameters stop at the first `*`, `*args` or `**kwargs`; `/` names none.
    const stop = params.findIndex((p) => p.d.category !== SIMPLE_PARAMETER);
    const positional = (stop === -1 ? params : params.slice(0, stop)).filter((p) => p.d.name !== undefined);
    const skipsSelf = isMethod(fn) && !(fn.d.decorators as ParseNode[]).some((d) => this.stdlibOf(file, d.d.expr as ParseNode) === STATIC_METHOD);
    const firstName = (skipsSelf ? positional.slice(1) : positional)[0]?.d.name.d.value as string | undefined;
    // "none" for `first is None`, "set" for `first is not None`, else null.
    const noneTest = (test: ParseNode): "none" | "set" | null => {
      if (firstName === undefined || test.nodeType !== DECORATOR_NODE.BinaryOperation) return null;
      const left = test.d.leftExpr as ParseNode;
      const right = test.d.rightExpr as ParseNode;
      if (left.nodeType !== FIXTURE_NODE.Name || left.d.value !== firstName || right.nodeType !== DECORATOR_NODE.Constant || right.d.constType !== DECORATOR_NODE.KeywordNone) return null;
      return test.d.operator === DECORATOR_NODE.OperatorIs ? "none" : test.d.operator === DECORATOR_NODE.OperatorIsNot ? "set" : null;
    };
    const out = new Set<number>();
    const visit = (node: ParseNode, taken: boolean): void => {
      if (node.nodeType === FIXTURE_NODE.Function || node.nodeType === FIXTURE_NODE.Class || node.nodeType === FIXTURE_NODE.Lambda) return;
      if (node.nodeType === DECORATOR_NODE.If) {
        const kind = noneTest(node.d.testExpr as ParseNode);
        visit(node.d.ifSuite as ParseNode, taken && !((kind === "none" && first === true) || (kind === "set" && first === false)));
        // An `elif` is an `if` in the `else` branch.
        if (node.d.elseSuite !== undefined) visit(node.d.elseSuite as ParseNode, taken && !((kind === "set" && first === true) || (kind === "none" && first === false)));
        return;
      }
      if (node.nodeType === FIXTURE_NODE.Return && taken && node.d.expr !== undefined) for (const made of this.returnedBy(file, fn, node.d.expr as ParseNode, owned)) out.add(made);
      for (const child of childrenOf(node)) visit(child, taken);
    };
    visit(fn.d.suite as ParseNode, true);
    return [...out];
  }

  /** The nested defs, of `owned`, an expression a `return` gives is, by rules 1 to 3 of `returned`. */
  private returnedBy(file: string, fn: ParseNode, expr: ParseNode, owned: ReadonlySet<number>): number[] {
    // Rule 1: pyright's definition of the name, or pyright's type of the expression.
    const named = [...(expr.nodeType === FIXTURE_NODE.Name ? this.tool.definedAt(file, expr.start) : []), ...this.tool.functionsOf(file, expr)].filter((n) => owned.has(n));
    if (expr.nodeType === FIXTURE_NODE.Name) {
      // A name bound more than once may reach the `return` by any binding: a missed edge, never a wrong one.
      const only = this.onlyNestedDef(file, fn, expr.d.value as string);
      return only !== undefined && named.includes(only) ? [only] : [];
    }
    if (named.length > 0) return [...new Set(named)];
    if (expr.nodeType !== FIXTURE_NODE.Call) return [];
    // Rule 2: the argument the standard library documents as what its result calls.
    const callee = expr.d.leftExpr as ParseNode;
    const documented = DOCUMENTED_ARGUMENT.get(this.stdlibOf(file, callee) ?? "");
    let arg: ParseNode | null = null;
    if (documented !== undefined) arg = argumentFor(expr, documented.keyword);
    else if (callee.nodeType === FIXTURE_NODE.Call && this.stdlibOf(file, callee.d.leftExpr as ParseNode) === WRAPS) arg = argumentFor(expr, null);
    // Rule 3: nothing else is returned.
    return arg === null ? [] : this.returnedBy(file, fn, arg, owned);
  }

  /**
   * The nested def, as a node, that is a def's one binding of a name in its own scope; undefined
   * when the scope binds the name otherwise or more than once, or a `global` or `nonlocal`
   * declaration lets another scope rebind it.
   */
  private onlyNestedDef(file: string, fn: ParseNode, name: string): number | undefined {
    let scope = this.scopes.get(fn);
    if (scope === undefined) {
      scope = scopeBindings(fn);
      this.scopes.set(fn, scope);
    }
    let declared = this.declared.get(fn);
    if (declared === undefined) {
      declared = sharedNames(fn);
      this.declared.set(fn, declared);
    }
    if (declared.has(name)) return undefined;
    const bindings = scope.get(name) ?? [];
    const only = bindings.length === 1 ? bindings[0]! : null;
    return only !== null && only.nodeType === FIXTURE_NODE.Function ? this.nodeOf(file, only) : undefined;
  }

  /** The standard library's `module.name` pyright's definition of the name an expression ends in is; null for any other. */
  private stdlibOf(file: string, expr: ParseNode): string | null {
    const at = lastNameAt(expr);
    return at === null ? null : this.tool.stdlibAt(file, at);
  }

  /**
   * Whether Python's attribute lookup leaves a def pyright named for `X.attr` standing: false when
   * the first class of the method resolution order of X's class, by pyright's type definition at X,
   * whose body binds `attr` binds it last to anything other than that def. With no receiver, no
   * single receiver class, no known order or no class binding the name, it stands.
   */
  private lookupKeeps(file: string, callee: ParseNode, named: number): boolean {
    if (callee.nodeType !== FIXTURE_NODE.MemberAccess) return true;
    const at = lastNameAt(callee.d.leftExpr as ParseNode);
    if (at === null) return true;
    const type = this.tool.typeAt(file, at);
    const receiver = type === null ? null : this.classNode(type);
    const order = receiver === null ? null : this.order(receiver);
    if (order === null) return true;
    const attr = callee.d.member.d.value as string;
    for (const cls of order) {
      const binding = this.bindingsOf(cls.node).get(attr);
      if (binding === undefined) continue;
      return binding.nodeType === FIXTURE_NODE.Function && this.nodeOf(cls.file, binding) === named;
    }
    return true;
  }

  /** A class body's bindings, by name, read once per class. */
  private bindingsOf(cls: ParseNode): Map<string, ParseNode> {
    const known = this.bindings.get(cls);
    if (known !== undefined) return known;
    const found = classBindings(cls);
    this.bindings.set(cls, found);
    return found;
  }

  /** A class pyright names, found in its file's tree by its names, outermost first; the last of a name binds it. */
  private classNode({ file, qualified }: FixtureType): ClassNode | null {
    let scope = this.tool.tree(file);
    for (const name of qualified) {
      if (scope === undefined) return null;
      let found: ParseNode | undefined;
      const look = (n: ParseNode): void => {
        for (const child of childrenOf(n)) {
          if (child.nodeType === FIXTURE_NODE.Class) {
            if (child.d.name.d.value === name) found = child;
            continue;
          }
          if (child.nodeType === FIXTURE_NODE.Function || child.nodeType === FIXTURE_NODE.Lambda) continue;
          look(child);
        }
      };
      look(scope);
      scope = found;
    }
    return scope === undefined ? null : { file, node: scope };
  }

  /**
   * A class's method resolution order, C3's, of the classes of the repo, each base by pyright's
   * definition at it, a base outside the repo left out; null when a base is no class pyright names,
   * when a base has no order, or when no order exists.
   */
  private order(cls: ClassNode): ClassNode[] | null {
    if (this.orders.has(cls.node)) return this.orders.get(cls.node)!;
    // A class that is its own base, through a cycle, has no order.
    this.orders.set(cls.node, null);
    const bases: ClassNode[] = [];
    for (const arg of cls.node.d.arguments as ParseNode[]) {
      if (arg.d.name !== undefined) continue;
      let expr = arg.d.valueExpr as ParseNode;
      while (expr.nodeType === FIXTURE_NODE.Index) expr = expr.d.leftExpr as ParseNode;
      const at = lastNameAt(expr);
      if (at === null) return null;
      const base = this.tool.baseAt(cls.file, at);
      if (base === "external") continue;
      const node = base === null ? null : this.classNode(base);
      if (node === null) return null;
      bases.push(node);
    }
    const all = new Map<ParseNode, ClassNode>(bases.map((b) => [b.node, b]));
    const keys = new Map<ParseNode, string>();
    const keyOf = (c: ClassNode): string => {
      all.set(c.node, c);
      if (!keys.has(c.node)) keys.set(c.node, String(keys.size));
      return keys.get(c.node)!;
    };
    const lists: string[][] = [];
    for (const base of bases) {
      const known = this.order(base);
      if (known === null) return null;
      lists.push(known.map(keyOf));
    }
    lists.push(bases.map(keyOf));
    const merged = c3Merge(lists);
    if (merged === null) return null;
    const byKey = new Map([...keys].map(([node, key]) => [key, all.get(node)!]));
    const out = [cls, ...merged.map((key) => byKey.get(key)!)];
    this.orders.set(cls.node, out);
    return out;
  }

  /** A def that is a node of the graph, by its index: its file and its syntax node; null for a class or no def. */
  private defOf(index: number): { file: string; fn: ParseNode } | null {
    const file = this.tool.nodes[index]!.path;
    const fn = this.defsOf(file).get(index);
    return fn === undefined ? null : { file, fn };
  }

  /** The node index of a def in a file, when it is one node of the graph. */
  private nodeOf(file: string, fn: ParseNode): number | undefined {
    this.defsOf(file);
    return this.nodeOfDef.get(fn);
  }

  /** A file's defs that are nodes of the graph, each by its node index. */
  private defsOf(file: string): Map<number, ParseNode> {
    const known = this.defsByFile.get(file);
    if (known !== undefined) return known;
    const out = new Map<number, ParseNode>();
    this.defsByFile.set(file, out);
    const tree = this.tool.tree(file);
    const walk = (n: ParseNode): void => {
      for (const child of childrenOf(n)) {
        if (child.nodeType === FIXTURE_NODE.Function) {
          const nodes = this.tool.declaredAt(file, (child.d.name as ParseNode).start);
          if (nodes.length === 1) {
            out.set(nodes[0]!, child);
            this.nodeOfDef.set(child, nodes[0]!);
          }
        }
        walk(child);
      }
    };
    if (tree !== undefined) walk(tree);
    return out;
  }
}

/**
 * The names of a def's own scope another scope may rebind: each one a `global` or `nonlocal` in
 * the def's own body declares, and each one a `nonlocal` declares in a def or class nested in it at
 * any depth, which can name the def's binding of it.
 */
function sharedNames(fn: ParseNode): Set<string> {
  const out = new Set<string>();
  const visit = (node: ParseNode, own: boolean): void => {
    if (node.nodeType === FIXTURE_NODE.Nonlocal || (own && node.nodeType === FIXTURE_NODE.Global)) {
      for (const name of node.d.targets as ParseNode[]) out.add(name.d.value as string);
      return;
    }
    const nested = node.nodeType === FIXTURE_NODE.Function || node.nodeType === FIXTURE_NODE.Class || node.nodeType === FIXTURE_NODE.Lambda;
    for (const child of childrenOf(node)) visit(child, own && !nested);
  };
  visit(fn.d.suite as ParseNode, true);
  return out;
}
