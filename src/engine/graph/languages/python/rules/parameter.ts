/**
 * The parameter rule, a may edge rule: a call of a parameter `p` of a def F that no proof resolves
 * may run each function, method or class the repo's callers of F pass for `p`. It runs once every
 * call has its must edges, since F's callers are known only then; the call stays unresolved.
 *
 * Example: `def apply(fn): fn()` with callers `apply(save)` and `apply(load)`: `fn()` has may
 * edges to `save` and `load`. `p` bound again only after the call, `def f(value): value =
 * value()`, keeps them; bound before it, or in a loop that holds the call too, it gives none.
 *
 * Rule: CODE_GRAPH.md, "Edges on proof".
 */
import type { Def, Uri } from "../facts.ts";
import { childrenOf, FIXTURE_NODE, nestedInFunction, NODE, type ParseNode, scopeBindingNames, scopeOf, SIMPLE_ARGUMENT } from "../syntax.ts";
import type { Answered, MayEdgeRule, RuleContext } from "./contract.ts";
import { namedSymbolOf, OVERRIDE_RULE } from "./shared.ts";

/** The rule of the may edges of a call of a parameter (CODE_GRAPH.md, "Edges on proof"). */
const PARAMETER_RULE = "parameter";
/** How many times the parameter rule follows an argument that is itself a parameter to its own def's callers. */
const MAX_PARAMETER_STEPS = 4;
/** pyright's categories of a parameter and of an argument (`ParamCategory`, `ArgCategory`), as pyright 1.1.414 numbers them. */
const SIMPLE_PARAMETER = 0;
const ARGS_PARAMETER = 1;
const UNPACKED_LIST = 1;
const UNPACKED_DICTIONARY = 2;
/** The methods a construction `C(...)` runs with what it builds first: the new instance, or the class. */
const CONSTRUCTORS: ReadonlySet<string> = new Set(["__init__", "__new__"]);
/** The methods Python makes classmethods without a decorator (Data model, "Customizing class creation"). */
const IMPLICIT_CLASSMETHODS: ReadonlySet<string> = new Set(["__init_subclass__", "__class_getitem__"]);
/** A parameter the parameter rule follows (parameterOf): its def and the def's node, its syntax and place, and its name. */
type Parameter = { file: string; uri: Uri; fn: ParseNode; node: number; param: ParseNode; index: number; name: string };
/** A call site that runs a def, with whether it constructs the def's class. */
type Caller = { call: Answered["call"]; construction: boolean };

/** Each node of the repo that is a def or a class, by "Node labels", not a variable: what a parameter's may edge may go to. Read once per context, on the first call of a parameter. */
const defNodesRead = new WeakMap<RuleContext, Set<number>>();
const isDefNode = (ctx: RuleContext, index: number): boolean => {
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

/** Whether a def is a method that takes its receiver: a def in a class body, not a `staticmethod`. */
const takesReceiver = (ctx: RuleContext, file: string, fn: ParseNode): boolean =>
  scopeOf(fn)?.nodeType === NODE.Class &&
  !((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => ctx.facts.isStandard(file, d.d.expr as ParseNode, "builtins.staticmethod"));
/** Whether a method takes its class as its receiver however it is called: a `classmethod`, or one Python makes so. */
const takesClass = (ctx: RuleContext, file: string, fn: ParseNode): boolean =>
  IMPLICIT_CLASSMETHODS.has(fn.d.name.d.value as string) ||
  ((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => ctx.facts.isStandard(file, d.d.expr as ParseNode, "builtins.classmethod"));

/**
 * The parameter a called name is, for the parameter rule (CODE_GRAPH.md, "Edges on proof"): the
 * one declaration pyright gives for the name is a plain parameter `p` of a def F of the repo that
 * is a node, never `*args` or `**kwargs`, never the receiver of a method; no `global` or
 * `nonlocal` in F or a def inside it names `p`; and `use`, the call or the call site the name is
 * read at, still reads the value F was given (givenAtUse). Null for anything else.
 */
const parameterOf = (ctx: RuleContext, uri: Uri, name: ParseNode, use: ParseNode): Parameter | null => {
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

/**
 * Where a call site binds a parameter, by Python's rule (Language Reference, "Calls"): the
 * argument written for it by keyword, or by position after the receiver the call binds; the def
 * or class below a bare decorator `@f`, which Python passes first. Null when no argument is
 * written for it, when a `*` or `**` argument could fill it, or when its place cannot be told.
 * `construction` is true when the call constructs F's class, so F, its `__init__` or `__new__`,
 * gets the new instance or the class first.
 */
const boundArgument = (ctx: RuleContext, site: { file: string; callee: ParseNode; site: ParseNode }, p: Parameter, construction: boolean): ParseNode | null => {
  const params = p.fn.d.params as ParseNode[];
  // A bare `/` ends the positional-only parameters; `*` or `*args` starts the keyword-only ones.
  const slash = params.findIndex((q) => q.d.category === SIMPLE_PARAMETER && q.d.name === undefined);
  const star = params.findIndex((q) => q.d.category === ARGS_PARAMETER);
  const positional = star === -1 || p.index < star;
  const byKeyword = p.index > slash;
  const offset = receiverOffset(ctx, p.file, site.callee, p.fn, construction);
  if (site.site.nodeType === FIXTURE_NODE.Decorator) {
    const decorated = site.site.parent;
    return positional && offset !== null && p.index - offset === 0 && decorated !== undefined ? (decorated.d.name as ParseNode) : null;
  }
  const args = site.site.d.args as ParseNode[];
  if (positional && args.some((a) => a.d.argCategory === UNPACKED_LIST)) return null;
  if (byKeyword && args.some((a) => a.d.argCategory === UNPACKED_DICTIONARY)) return null;
  const keyword = byKeyword ? args.find((a) => a.d.name?.d.value === p.name) : undefined;
  if (keyword !== undefined) return keyword.d.valueExpr as ParseNode;
  if (!positional || offset === null) return null;
  const written = args.filter((a) => a.d.argCategory === SIMPLE_ARGUMENT && a.d.name === undefined);
  const at = p.index - (slash !== -1 && slash < p.index ? 1 : 0) - offset;
  return at >= 0 && at < written.length ? (written[at]!.d.valueExpr as ParseNode) : null;
};
/**
 * How many of F's first parameters a call fills before its written arguments: none for a plain
 * function or a `staticmethod`; one for a construction, a `classmethod`, or a method called
 * through an instance, `super()` included; one for `__call__` run by calling an instance, `obj(x)`,
 * `C()(x)` or a bare decorator `@obj`, which the caller lists only when its must edge goes to
 * `__call__`; none for a method called through its class, as `C.m(obj, x)`, or `__new__` called by
 * its name. Null when it cannot be told: a method called by a bare name that is no instance, or
 * through a receiver of no known type. `file` is F's own file, where its decorators are written.
 */
const receiverOffset = (ctx: RuleContext, file: string, callee: ParseNode, fn: ParseNode, construction: boolean): number | null => {
  if (!takesReceiver(ctx, file, fn)) return 0;
  if (construction) return 1;
  if (fn.d.name.d.value === "__new__") return 0;
  if (takesClass(ctx, file, fn)) return 1;
  if (callee.nodeType !== NODE.MemberAccess) return fn.d.name.d.value === "__call__" && calledInstance(ctx, callee) ? 1 : null;
  const receiver = callee.d.leftExpr as ParseNode;
  if (receiver.nodeType === NODE.Call && receiver.d.leftExpr.nodeType === NODE.Name && receiver.d.leftExpr.d.value === "super") return 1;
  const type = ctx.facts.typeOf(receiver);
  if (type === undefined || ctx.facts.isUnknownType(type)) return null;
  return ctx.facts.isClassType(type) ? 0 : 1;
};

/** Whether pyright types a callee as an instance of a class, which Python calls through its class's `__call__`; a function or bound method is none, as `f = obj.__call__`. */
const calledInstance = (ctx: RuleContext, callee: ParseNode): boolean => {
  const type = ctx.facts.typeOf(callee);
  return type !== undefined && !ctx.facts.isUnknownType(type) && ctx.facts.isInstanceType(type);
};

/** A def nested in a function that a name is, by the one declaration pyright's definition gives it there; null for anything else. */
const nestedDefNamed = (ctx: RuleContext, uri: Uri, name: ParseNode): Def | null => {
  const { facts } = ctx;
  const decls = facts.definitionsAt(uri, facts.positionAt(uri, name.start));
  if (decls.length !== 1 || !facts.inRepo(decls[0]!.uri)) return null;
  const declared = facts.declaredAt(decls[0]!.uri, decls[0]!.range);
  return declared?.nodeType === NODE.Function && nestedInFunction(declared) ? { file: facts.fileOf(decls[0]!.uri), def: declared } : null;
};
const nodeOrNone = (node: number | null): number[] => (node === null ? [] : [node]);

/** The calls that run each def as their callee, with whether each constructs the def's class: read once per pass, from every call's answer. */
const callersRead = new WeakMap<readonly Answered[], Map<number, Caller[]>>();
const callersOf = (ctx: RuleContext, answered: readonly Answered[]): Map<number, Caller[]> => {
  const known = callersRead.get(answered);
  if (known !== undefined) return known;
  const callers = new Map<number, Caller[]>();
  const runs = (node: number, call: Answered["call"], construction: boolean): void => {
    const each = callers.get(node) ?? [];
    each.push({ call, construction });
    callers.set(node, each);
  };
  for (const { call, answer } of answered) {
    if ("nodes" in answer) {
      // The def or class the callee names, first after a variable that holds it; a class's `__init__` follows it.
      const target = answer.nodes.find((n) => isDefNode(ctx, n));
      if (target !== undefined) {
        runs(target, call, false);
        const init = answer.nodes[answer.nodes.indexOf(target) + 1];
        if (init !== undefined && CONSTRUCTORS.has(ctx.input.nodes[init]!.name) && isDefNode(ctx, init)) runs(init, call, true);
      }
    }
    if ("may" in answer && answer.rule === OVERRIDE_RULE) for (const node of answer.may) runs(node, call, false);
  }
  callersRead.set(answered, callers);
  return callers;
};

/**
 * The parameter rule's may edges (CODE_GRAPH.md, "Edges on proof"): a call of a parameter `p`
 * of a def F (parameterOf) that no proof resolves gets a may edge to each function, method or
 * class the repo's callers pass for `p`. The callers are the calls with a must edge to F, or a
 * may edge to it by dispatch to an override; each binds its argument by Python's rule
 * (boundArgument), a call of an instance whose must edge goes to `__call__` after the receiver.
 * An argument, and `p`'s default, is a candidate when it is a name or an attribute that answerAt
 * reads, as if it were called there, to a def or a class of the repo: the first such node of its
 * answer, so a variable bound to a function gives the function and a class gives itself, not its
 * `__init__`. A lambda, or the name of a def nested in a function, gives the named symbol around
 * it (namedSymbolOf), the def the call is written in included, since it may recurse; at a
 * module's top it gives nothing. An argument that is a parameter of its own def by the same test
 * is followed to that def's callers, at most MAX_PARAMETER_STEPS steps; a parameter reached twice
 * ends the walk. Anything else gives nothing: a call, a literal, a subscript. The call stays
 * unresolved; its may edges are labelled with the number of candidates.
 */
const parameterMayEdges = (ctx: RuleContext, p: Parameter, answered: readonly Answered[]): Set<number> => {
  const callers = callersOf(ctx, answered);
  const candidatesOf = (p: Parameter, steps: number, seen: Set<string>): Set<number> => {
    const found = new Set<number>();
    const key = `${p.node}:${p.name}`;
    if (seen.has(key)) return found;
    seen.add(key);
    const take = (file: string, uri: Uri, value: ParseNode, use: ParseNode): void => {
      for (const node of argumentCandidates(file, uri, value, use, steps, seen)) found.add(node);
    };
    const defaultValue = p.param.d.defaultValue as ParseNode | undefined;
    if (defaultValue !== undefined) take(p.file, p.uri, defaultValue, defaultValue);
    for (const { call: site, construction } of callers.get(p.node) ?? []) {
      const value = boundArgument(ctx, site, p, construction);
      if (value !== null) take(site.file, site.uri, value, site.site);
    }
    return found;
  };
  const argumentCandidates = (file: string, uri: Uri, value: ParseNode, use: ParseNode, steps: number, seen: Set<string>): number[] => {
    // A def or class below a bare decorator is written by its name.
    const declared = value.parent;
    if (value.nodeType === NODE.Name && (declared?.nodeType === NODE.Function || declared?.nodeType === NODE.Class) && declared.d.name === value) {
      const node = ctx.facts.nodeNamed(uri, value);
      return node === null ? [] : [node];
    }
    // A lambda is the named symbol around it, the graph's node for what it runs.
    if (value.nodeType === NODE.Lambda) return nodeOrNone(namedSymbolOf(ctx, { file, def: value }));
    if (value.nodeType !== NODE.Name && value.nodeType !== NODE.MemberAccess) return [];
    if (value.nodeType === NODE.Name) {
      const passedOn = parameterOf(ctx, uri, value, use);
      if (passedOn !== null) return steps < MAX_PARAMETER_STEPS ? [...candidatesOf(passedOn, steps + 1, seen)] : [];
      const nested = nestedDefNamed(ctx, uri, value);
      if (nested !== null) return nodeOrNone(namedSymbolOf(ctx, nested));
    }
    // answerAt reads it by the named symbol it is written in, the one around `value`.
    const name = value.nodeType === NODE.MemberAccess ? (value.d.member as ParseNode) : value;
    const answer = ctx.answerAt(file, uri, name, value);
    const node = "nodes" in answer ? answer.nodes.find((n) => isDefNode(ctx, n)) : undefined;
    return node === undefined ? [] : [node];
  };
  return candidatesOf(p, 0, new Set());
};

export const parameterRule: MayEdgeRule = {
  name: PARAMETER_RULE,
  pass: "every call",
  candidates: (call, soFar, ctx, answered) => {
    if (call.kind !== "named" || call.site === null || call.callee !== call.name || !("state" in soFar) || soFar.state !== "unresolved" || soFar.may !== undefined) return [];
    const p = parameterOf(ctx, call.uri, call.name, call.site);
    return p === null ? [] : [...parameterMayEdges(ctx, p, answered)];
  },
};
