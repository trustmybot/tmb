// What a value written in a def's body holds, for a called pytest fixture parameter (README.md, "A
// called fixture parameter"), and the facts tool.ts asks pyright for it. A decorator line reaches the
// decorator alone, and no edge leads into a function nested in another (CODE_GRAPH.md, "A
// decorator's calls"): nothing here reads what a decorator returns.
import { FIXTURE_NODE, type ParseNode } from "./fixtures.ts";

/** A def of the repo: its file and its syntax node. */
export type Def = { file: string; def: ParseNode };

/** What the rules ask pyright, through tool.ts. */
export interface DecoratorFacts {
  /** The one def of the repo a name or attribute written in `file` holds, proven by pyright's definition and every binding of it; null otherwise. */
  defNamed(file: string, expr: ParseNode): Def | null;
  /** Whether a name or attribute written in `file` is proven to be the standard library's object of this full name, such as `typing.overload`, declared outside the repo. */
  isStandard(file: string, expr: ParseNode, fullName: string): boolean;
  /** The node of the graph a def is, by its index in ToolInput.nodes; null when it is none. */
  nodeOf(d: Def): number | null;
}

/**
 * The one def of the repo a value written in `owner`'s own body holds, so that calling the value
 * calls that def, for a called pytest fixture parameter (README.md, "A called fixture parameter"): a
 * name or attribute that holds one undecorated def of the repo (DecoratorFacts.defNamed). Null for
 * anything else: a call, a lambda, `functools.partial`, a class or an instance, a parameter, or a
 * decorated def. The caller drops a def nested in a function, which is no target.
 */
export function valueDef(owner: Def, value: ParseNode, facts: DecoratorFacts): Def | null {
  if (value.nodeType !== FIXTURE_NODE.Name && value.nodeType !== FIXTURE_NODE.MemberAccess) return null;
  const held = facts.defNamed(owner.file, value);
  return held !== null && ((held.def.d.decorators as ParseNode[] | undefined) ?? []).length === 0 ? held : null;
}
