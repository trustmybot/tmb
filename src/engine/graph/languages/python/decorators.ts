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
// It infers no type: every def, receiver class and base it uses is pyright's answer (CODE_GRAPH.md,
// "Complementary modules for dynamic languages"). It adds no call site, only nodes to an answer.
import { c3Merge, childrenOf, classBindings, FIXTURE_NODE, type FixtureType, type ParseNode } from "./fixtures.ts";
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
      if (!this.lookupKeeps(file, callee, named)) continue;
      const def = this.defOf(named);
      if (def === null) continue;
      // Rule 1: Python calls what the factory returns with the decorated function.
      if (atDecorator) added.push(...this.returned(def, givesPositional(call!) ? null : false));
      // Rule 2: the call runs the wrapper the def's outermost decorator put in its place.
      added.push(...this.wrappers(def));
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
      if (!this.lookupKeeps(def.file, callee, g)) continue;
      const decorator = this.defOf(g);
      if (decorator === null) continue;
      if (expr.nodeType !== FIXTURE_NODE.Call) {
        out.push(...this.returned(decorator, true));
        continue;
      }
      for (const made of this.returned(decorator, givesPositional(expr) ? null : false)) {
        const inner = this.defOf(made);
        if (inner !== null) out.push(...this.returned(inner, true));
      }
    }
    return out;
  }

  /**
   * The nested defs a def returns, as nodes: a name of a def directly inside it that a `return`
   * gives, alone or as an argument (`update_wrapper(wrapper, f)`, `partial(inner, ...)`), never as
   * the function called (`return decorate(fn)` returns decorate's result). `first`: whether the
   * def's first parameter, past a method's `self` or `cls`, is given (true), not given (false) or
   * unknown (null); a `return` under `if <first> is None`, or `is not None`, is read by that branch.
   */
  private returned({ file, fn }: { file: string; fn: ParseNode }, first: boolean | null): number[] {
    const owned = new Map<string, ParseNode>();
    const own = (node: ParseNode): void => {
      for (const child of childrenOf(node)) {
        if (child.nodeType === FIXTURE_NODE.Function) {
          const prior = owned.get(child.d.name.d.value as string);
          if (prior === undefined || prior.start < child.start) owned.set(child.d.name.d.value as string, child);
          continue;
        }
        if (child.nodeType === FIXTURE_NODE.Class || child.nodeType === FIXTURE_NODE.Lambda) continue;
        own(child);
      }
    };
    own(fn.d.suite as ParseNode);
    if (owned.size === 0) return [];
    const params = fn.d.params as ParseNode[];
    const named = new Set(params.flatMap((p) => (p.d.name === undefined ? [] : [p.d.name.d.value as string])));
    // The positional parameters stop at the first `*`, `*args` or `**kwargs`; `/` names none.
    const stop = params.findIndex((p) => p.d.category !== SIMPLE_PARAMETER);
    const positional = (stop === -1 ? params : params.slice(0, stop)).filter((p) => p.d.name !== undefined);
    const staticMethod = (fn.d.decorators as ParseNode[]).some((d) => (d.d.expr as ParseNode).nodeType === FIXTURE_NODE.Name && d.d.expr.d.value === "staticmethod");
    const firstName = (isMethod(fn) && !staticMethod ? positional.slice(1) : positional)[0]?.d.name.d.value as string | undefined;
    // "none" for `first is None`, "set" for `first is not None`, else null.
    const noneTest = (test: ParseNode): "none" | "set" | null => {
      if (firstName === undefined || test.nodeType !== DECORATOR_NODE.BinaryOperation) return null;
      const left = test.d.leftExpr as ParseNode;
      const right = test.d.rightExpr as ParseNode;
      if (left.nodeType !== FIXTURE_NODE.Name || left.d.value !== firstName || right.nodeType !== DECORATOR_NODE.Constant || right.d.constType !== DECORATOR_NODE.KeywordNone) return null;
      return test.d.operator === DECORATOR_NODE.OperatorIs ? "none" : test.d.operator === DECORATOR_NODE.OperatorIsNot ? "set" : null;
    };
    const out: number[] = [];
    const give = (value: ParseNode): void => {
      const walk = (n: ParseNode): void => {
        if (n.nodeType === FIXTURE_NODE.Lambda) return;
        // A name the expression reads: not the function a call calls, an attribute after a dot, or an argument's keyword.
        const parent = n.parent;
        const read =
          !(parent?.nodeType === FIXTURE_NODE.Call && parent.d.leftExpr === n) &&
          !(parent?.nodeType === FIXTURE_NODE.MemberAccess && parent.d.member === n) &&
          !(parent?.nodeType === FIXTURE_NODE.Argument && parent.d.name === n);
        if (n.nodeType === FIXTURE_NODE.Name && read && !named.has(n.d.value as string)) {
          const inner = owned.get(n.d.value as string);
          const node = inner === undefined ? undefined : this.nodeOf(file, inner);
          if (node !== undefined && !out.includes(node)) out.push(node);
        }
        for (const child of childrenOf(n)) walk(child);
      };
      walk(value);
    };
    const visit = (node: ParseNode, taken: boolean): void => {
      if (node.nodeType === FIXTURE_NODE.Function || node.nodeType === FIXTURE_NODE.Class || node.nodeType === FIXTURE_NODE.Lambda) return;
      if (node.nodeType === DECORATOR_NODE.If) {
        const kind = noneTest(node.d.testExpr as ParseNode);
        visit(node.d.ifSuite as ParseNode, taken && !((kind === "none" && first === true) || (kind === "set" && first === false)));
        // An `elif` is an `if` in the `else` branch.
        if (node.d.elseSuite !== undefined) visit(node.d.elseSuite as ParseNode, taken && !((kind === "set" && first === true) || (kind === "none" && first === false)));
        return;
      }
      if (node.nodeType === FIXTURE_NODE.Return && taken && node.d.expr !== undefined) give(node.d.expr as ParseNode);
      for (const child of childrenOf(node)) visit(child, taken);
    };
    visit(fn.d.suite as ParseNode, true);
    return out;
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
      const binding = classBindings(cls.node).get(attr);
      if (binding === undefined) continue;
      return binding.nodeType === FIXTURE_NODE.Function && this.nodeOf(cls.file, binding) === named;
    }
    return true;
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
