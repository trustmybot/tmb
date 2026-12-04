/**
 * The parameter rule, a may edge rule: a call of a parameter `p` of a def F that no proof resolves
 * may run each function, method or class the repo's callers of F pass for `p`. It runs once every
 * call has its must edges, since F's callers are known only then; the call stays unresolved.
 *
 * Example: `def apply(fn): fn()` with callers `apply(save)` and `apply(load)`: `fn()` has may
 * edges to `save` and `load`. `p` bound again only after the call, `def f(value): value =
 * value()`, keeps them; bound before it, or in a loop that holds the call too, it gives none.
 * A call with a may edge to F that runs F itself is a caller too: `def run(cb, fn): cb(fn)` called
 * as `run(each, save)` makes `cb(fn)` a caller of `each`, so `fn()` in `each` gets `save`.
 *
 * Rule: CODE_GRAPH.md, "Edges on proof".
 */
import type { Uri } from "../facts.ts";
import { FIXTURE_NODE, NODE, type ParseNode, SIMPLE_ARGUMENT } from "../syntax.ts";
import type { Answered, MayCandidate, MayEdgeRule, RuleContext } from "./contract.ts";
import { calledDef, OVERRIDE_RULE, type Parameter, parameterOf, SIMPLE_PARAMETER, takesReceiver, valueCandidates } from "./shared.ts";

/** The rule of the may edges of a call of a parameter (CODE_GRAPH.md, "Edges on proof"). */
const PARAMETER_RULE = "parameter";
/** How many times the parameter rule follows an argument that is itself a parameter to its own def's callers, in one round of the pass. */
const MAX_PARAMETER_STEPS = 4;
/** pyright's categories of a parameter and of an argument (`ParamCategory`, `ArgCategory`), as pyright 1.1.414 numbers them. */
const ARGS_PARAMETER = 1;
const UNPACKED_LIST = 1;
const UNPACKED_DICTIONARY = 2;
/** The methods Python makes classmethods without a decorator (Data model, "Customizing class creation"). */
const IMPLICIT_CLASSMETHODS: ReadonlySet<string> = new Set(["__init_subclass__", "__class_getitem__"]);
/**
 * A call site that runs a def, with whether it constructs the def's class, and `namedBy`, the
 * expression that names the def as the call runs it: the callee written at a call with a must edge,
 * or, at a call with a may edge, the value that gave the def (CalledValue), since the callee there,
 * a parameter's name, says nothing of the receiver.
 */
type Caller = { call: Answered["call"]; construction: boolean; namedBy: ParseNode };

/** Whether a method takes its class as its receiver however it is called: a `classmethod`, or one Python makes so. */
const takesClass = (ctx: RuleContext, file: string, fn: ParseNode): boolean =>
  IMPLICIT_CLASSMETHODS.has(fn.d.name.d.value as string) ||
  ((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => ctx.facts.isStandard(file, d.d.expr as ParseNode, "builtins.classmethod"));

/**
 * Where a call site binds a parameter, by Python's rule (Language Reference, "Calls"): the
 * argument written for it by keyword, or by position after the receiver the call binds; the def
 * or class below a bare decorator `@f`, which Python passes first. Null when no argument is
 * written for it, when a `*` or `**` argument could fill it, or when its place cannot be told.
 * `construction` is true when the call constructs F's class, so F, its `__init__` or `__new__`,
 * gets the new instance or the class first.
 */
const boundArgument = (ctx: RuleContext, { call: site, construction, namedBy }: Caller, p: Parameter): ParseNode | null => {
  const params = p.fn.d.params as ParseNode[];
  // A bare `/` ends the positional-only parameters; `*` or `*args` starts the keyword-only ones.
  const slash = params.findIndex((q) => q.d.category === SIMPLE_PARAMETER && q.d.name === undefined);
  const star = params.findIndex((q) => q.d.category === ARGS_PARAMETER);
  const positional = star === -1 || p.index < star;
  const byKeyword = p.index > slash;
  const offset = receiverOffset(ctx, p.file, namedBy, p.fn, construction);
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

/**
 * The calls that run each def, with whether each constructs the def's class and what names the def
 * there: read once per round of the pass, from every call's answer. A call runs the def or class its
 * must edges name, a class's `__init__` or `__new__` after it, and each override its may edges by
 * dispatch name, each named by the callee written at the call; and each candidate the "every call"
 * pass named for it with a value the call runs it by (Answered's `called`), whatever rule named it,
 * a module's included, named by that value. A candidate that comes with no value, the named symbol
 * around a lambda or a nested def passed, is not run by the call: it gives no caller.
 */
const callersRead = new WeakMap<readonly Answered[], Map<number, Caller[]>>();
const callersOf = (ctx: RuleContext, answered: readonly Answered[]): Map<number, Caller[]> => {
  const known = callersRead.get(answered);
  if (known !== undefined) return known;
  const callers = new Map<number, Caller[]>();
  const runs = (node: number, caller: Caller): void => {
    const each = callers.get(node) ?? [];
    each.push(caller);
    callers.set(node, each);
  };
  for (const { call, answer, called } of answered) {
    const ran = "nodes" in answer ? calledDef(ctx, answer.nodes) : null;
    if (ran !== null) {
      runs(ran.node, { call, construction: false, namedBy: call.callee });
      if (ran.init !== null) runs(ran.init, { call, construction: true, namedBy: call.callee });
    }
    if ("may" in answer) for (const node of answer.may?.find((g) => g.rule === OVERRIDE_RULE)?.nodes ?? []) runs(node, { call, construction: false, namedBy: call.callee });
    for (const { node, called: by } of called) {
      if (by === null) continue;
      runs(node, { call, construction: false, namedBy: by.value });
      if (by.init !== null) runs(by.init, { call, construction: true, namedBy: by.value });
    }
  }
  callersRead.set(answered, callers);
  return callers;
};

/**
 * The parameter rule's may edges (CODE_GRAPH.md, "Edges on proof"): a call of a parameter `p`
 * of a def F (parameterOf) that no proof resolves gets a may edge to each function, method or
 * class the repo's callers pass for `p`. The callers are the calls that run F (callersOf): by a
 * must edge, by a may edge to an override, or by a may edge the "every call" pass named with the
 * value the call runs F by; each binds its argument by Python's rule (boundArgument), after the
 * receiver that the callee, or that value, binds.
 * An argument, and `p`'s default, is a candidate when it is a name or an attribute that answerAt
 * reads, as if it were called there, to a def or a class of the repo: the first such node of its
 * answer, so a variable bound to a function gives the function and a class gives itself, not its
 * `__init__`. A lambda, or the name of a def nested in a function, gives the named symbol around
 * it, the def the call is written in included, since it may recurse; at a module's top it gives
 * nothing (valueCandidates). An argument that is a parameter of its own def by the same test
 * is followed to that def's callers, at most MAX_PARAMETER_STEPS steps; a parameter reached again
 * in no fewer steps than before ends the walk there, so the candidates are those of every path of
 * at most that many steps, whatever order the callers are listed in. Anything else gives nothing: a
 * call, a literal, a subscript. Each candidate comes with the value it was named by, as the call
 * runs it (MayCandidate). The call stays unresolved; its may edges are labelled with the number of
 * candidates.
 */
const parameterMayEdges = (ctx: RuleContext, p: Parameter, answered: readonly Answered[]): MayCandidate[] => {
  const callers = callersOf(ctx, answered);
  const found: MayCandidate[] = [];
  const add = (candidate: MayCandidate): void => {
    if (!found.some((c) => c.node === candidate.node && c.called?.value === candidate.called?.value)) found.push(candidate);
  };
  // The fewest steps each parameter was walked from: one reached again in no fewer adds nothing.
  const walked = new Map<string, number>();
  const walk = (p: Parameter, steps: number): void => {
    const key = `${p.node}:${p.name}`;
    const before = walked.get(key);
    if (before !== undefined && before <= steps) return;
    walked.set(key, steps);
    const take = (file: string, uri: Uri, value: ParseNode, use: ParseNode): void => {
      // An argument that is a parameter of its own def is followed to that def's callers.
      const candidates = valueCandidates(ctx, file, uri, value, (name) => {
        const passedOn = parameterOf(ctx, uri, name, use);
        if (passedOn === null) return null;
        if (steps < MAX_PARAMETER_STEPS) walk(passedOn, steps + 1);
        return [];
      });
      for (const candidate of candidates) add(candidate);
    };
    const defaultValue = p.param.d.defaultValue as ParseNode | undefined;
    if (defaultValue !== undefined) take(p.file, p.uri, defaultValue, defaultValue);
    for (const caller of callers.get(p.node) ?? []) {
      const value = boundArgument(ctx, caller, p);
      if (value !== null) take(caller.call.file, caller.call.uri, value, caller.call.site);
    }
  };
  walk(p, 0);
  return found;
};

export const parameterRule: MayEdgeRule = {
  name: PARAMETER_RULE,
  pass: "every call",
  candidates: (call, soFar, ctx, answered) => {
    if (call.kind !== "named" || call.site === null || call.callee !== call.name || !("state" in soFar) || soFar.state !== "unresolved" || soFar.may !== undefined) return [];
    const p = parameterOf(ctx, call.uri, call.name, call.site);
    return p === null ? [] : parameterMayEdges(ctx, p, answered);
  },
};
