// The registry of the Python code graph's rules (README.md, "Layout"): the lists the tool walks, and
// the context's answers one rule asks of another. Adding a rule is one file in this folder and one
// line here. The tool imports this file alone of the folder.
import { calledConstructionRule } from "./called-construction.ts";
import { calledFixtureRule } from "./called-fixture.ts";
import { calledReturnedRule } from "./called-returned.ts";
import { calledValueRule } from "./called-value.ts";
import { constructionInitRule } from "./construction-init.ts";
import type { MayEdgeRule, MustEdgeRule, RuleContext, ToolContext } from "./contract.ts";
import { definitionRule } from "./definition.ts";
import { heldByVariableRule } from "./held-by-variable.ts";
import { lookupOrderRule } from "./lookup-order.ts";
import { overrideRule } from "./override.ts";
import { parameterRule } from "./parameter.ts";
import { unseenBindingRule } from "./unseen-binding.ts";
import { wrapperRunRule } from "./wrapper-run.ts";

export { type Answered, type MayEdgeRule, type MustEdgeRule, type NamedCall, NOT_MINE, type PythonCall, type RuleContext, type ToolContext } from "./contract.ts";

/**
 * The must edge rules, in the order the tool asks them: the order of precedence the tool's checks
 * had before they were rules, kept as it was. A call recorded by its callee's text, `C(…)(x)` or
 * `f(…)(x)`, is read by two rules alone: the construction's `__call__` first, then, for what that
 * leaves, what the call returns, last in the list; every rule between is not its rule. Every other
 * call starts from the definition pyright names, which every later rule reads. Then the final rules,
 * each replacing that answer and ending the walk: Python's
 * attribute lookup, where a class nearer in the receiver's order than the def pyright names binds
 * the attribute; a class name the syntax binds more than pyright gives; and, for a callee that is a
 * value, a called fixture parameter before the called value, which would otherwise answer the
 * parameter from its type. Last the rules that add to the answer, each reading what the one before
 * it gave: what a module-level variable holds, then the `__init__` a construction runs, then the
 * wrapper a decorated def's name holds, then what a decorator line's call returns. No may edge rule
 * of the "each call" pass runs after a final rule.
 */
export const MUST_EDGE_RULES: readonly MustEdgeRule[] = [
  calledConstructionRule,
  definitionRule,
  lookupOrderRule,
  unseenBindingRule,
  calledFixtureRule,
  calledValueRule,
  heldByVariableRule,
  constructionInitRule,
  wrapperRunRule,
  calledReturnedRule,
];

/**
 * The may edge rules, in the order the tool asks them: dispatch to an override as each call is
 * answered, after its must edges, which name the method overridden; then a call of a parameter,
 * once every call has its answer, since its candidates are what the callers of the parameter's def
 * pass, and a caller is a call with a must edge, or an override's may edge, to that def.
 */
export const MAY_EDGE_RULES: readonly MayEdgeRule[] = [overrideRule, parameterRule];

/** The rule context: what the tool gives, and the answers one rule asks of another, each from the rule that gives it. */
export function ruleContext(given: ToolContext): RuleContext {
  const ctx: RuleContext = {
    ...given,
    calledValue: (file, callee, decls) => calledValueRule.valueOf(ctx, file, callee, decls),
    constructionInit: (answer) => constructionInitRule.initOf(ctx, answer),
    overridesOf: (file, receiver, decls, must) => overrideRule.overridesOf(ctx, file, receiver, decls, must),
  };
  return ctx;
}
