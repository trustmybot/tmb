/**
 * The library-import rule: a call the rules before it left unresolved, with no declaration, is
 * external when its callee is a name, or an attribute chain rooted at one, whose one binding is an
 * absolute import of a module no file of the repo provides and that pyright leaves unresolved or
 * finds only outside the repo; or a module-level name bound once to such a chain. A package that is
 * not installed where pyright looks gives the name no declaration, and the graph must not depend on
 * what is installed.
 *
 * Example: `from somelib import kit` then `kit.Index.create()` is external, as is
 * `lib = kit.conf.lib` at module level then `lib.run()`; `script = kit.Script()` then
 * `script.goto()` stays unresolved, since a value the library returned may run code of the repo.
 *
 * Rule: README.md, "Calls"; CODE_GRAPH.md, "The three states of a call site" (`import pkg` then `pkg.f()`).
 */
import type { Uri } from "../facts.ts";
import { childrenOf, FIXTURE_NODE, NODE, type ParseNode, SIMPLE_ARGUMENT, scopeOf, writtenTo } from "../syntax.ts";
import { type MustEdgeRule, NOT_MINE, type RuleContext } from "./contract.ts";
import { EXTERNAL, UNRESOLVED } from "./shared.ts";

/** The names of an attribute chain, root first (`a.b.c` is a, b, c), with its root name; null for an expression that is no such chain. */
const chainOf = (e: ParseNode): { root: ParseNode; members: string[] } | null => {
  const members: string[] = [];
  let at = e;
  while (at.nodeType === NODE.MemberAccess) {
    members.unshift(at.d.member.d.value as string);
    at = at.d.leftExpr as ParseNode;
  }
  return at.nodeType === NODE.Name ? { root: at, members } : null;
};

/** Whether a file of the repo the graph reads may be the module whose dotted name starts with `top`: a folder or a file of that name anywhere in the repo. */
const providedByRepo = (ctx: RuleContext, top: string): boolean => {
  for (const file of ctx.input.files.keys()) {
    const parts = file.split("/");
    if (parts.slice(0, -1).includes(top) || parts[parts.length - 1]!.split(".")[0] === top) return true;
  }
  return false;
};

/**
 * The dotted path of the value an import binding gives its name, when the binding is an absolute
 * `import m`, `import m as n` or `from m import x` whose module no file of the repo provides and
 * pyright's resolution leaves unresolved or finds only outside the repo; null for anything else.
 * `import a.b` binds `a`, so its path is `a`; `import a.b as q` binds `a.b`; `from a import x` binds `a.x`.
 */
const importedPath = (ctx: RuleContext, uri: Uri, binding: ParseNode): string[] | null => {
  const statement = binding.nodeType === FIXTURE_NODE.ImportAs ? binding : binding.nodeType === FIXTURE_NODE.ImportFromAs ? binding.parent : undefined;
  const module = statement?.d.module as ParseNode | undefined;
  if (module === undefined || module.d.leadingDots !== 0) return null;
  const parts = (module.d.nameParts as ParseNode[]).map((p) => p.d.value as string);
  if (parts.length === 0 || providedByRepo(ctx, parts[0]!) || !ctx.facts.importResolvesOutside(uri, module)) return null;
  if (binding.nodeType === FIXTURE_NODE.ImportFromAs) return [...parts, binding.d.name.d.value as string];
  return binding.d.alias === undefined ? [parts[0]!] : parts;
};

/**
 * The dotted path, in the library, of the value a name, or an attribute chain rooted at one, holds:
 * the root's one binding Python's lookup reaches is such an import (importedPath), or a plain
 * assignment at module level of a single target to a chain whose root's one binding is such an
 * import (`lib = kit.conf.lib`). Null for anything else: a root bound more than once, rebound under
 * `global`, bound to a call's result or any other value.
 */
const libraryPath = (ctx: RuleContext, uri: Uri, e: ParseNode): string[] | null => {
  const chain = chainOf(e);
  if (chain === null) return null;
  const binding = ctx.facts.onlyBinding(chain.root);
  if (binding === null) return null;
  const imported = importedPath(ctx, uri, binding);
  if (imported !== null) return [...imported, ...chain.members];
  if (binding.nodeType !== FIXTURE_NODE.Assignment || scopeOf(binding)?.nodeType !== NODE.Module) return null;
  const target = binding.d.leftExpr as ParseNode;
  if (target.nodeType !== NODE.Name || target.d.value !== chain.root.d.value) return null;
  const held = chainOf(binding.d.rightExpr as ParseNode);
  const heldBinding = held === null ? null : ctx.facts.onlyBinding(held.root);
  const heldImport = heldBinding === null ? null : importedPath(ctx, uri, heldBinding);
  return heldImport === null ? null : [...heldImport, ...held!.members, ...chain.members];
};

/** The library paths the repo stores to, libraryStores read, once per context. */
const storesRead = new WeakMap<RuleContext, ReadonlySet<string>>();
/**
 * Every attribute path in a library that a file of the repo the graph reads stores to, tests
 * included: an assignment, annotated or augmented, a `for` or `with` target or a `del` of a chain
 * libraryPath reads (`pkg.f = mine`), and a call `setattr(chain, "name", ...)` or
 * `delattr(chain, "name")` with the name a plain string. Read with one walk of every file, on the
 * first call that needs it.
 */
const libraryStores = (ctx: RuleContext): ReadonlySet<string> => {
  const known = storesRead.get(ctx);
  if (known !== undefined) return known;
  const { facts, input } = ctx;
  const found = new Set<string>();
  const plainString = (e: ParseNode): string | null =>
    e.nodeType === NODE.StringList && (e.d.strings as ParseNode[]).every((part) => part.nodeType === FIXTURE_NODE.String) ? (e.d.strings as ParseNode[]).map((part) => part.d.value as string).join("") : null;
  for (const file of input.files.keys()) {
    const tree = facts.tree(file);
    if (tree === undefined) continue;
    const uri = facts.uriOf(file);
    const visit = (n: ParseNode): void => {
      if (n.nodeType === NODE.MemberAccess && writtenTo(n)) {
        const stored = libraryPath(ctx, uri, n);
        if (stored !== null) found.add(stored.join("."));
      }
      if (n.nodeType === NODE.Call) {
        const callee = n.d.leftExpr as ParseNode;
        const named = callee.nodeType === NODE.Name ? callee.d.value : callee.nodeType === NODE.MemberAccess ? callee.d.member.d.value : null;
        const args = n.d.args as ParseNode[];
        if ((named === "setattr" || named === "delattr") && args.length >= 2 && args.slice(0, 2).every((a) => a.d.argCategory === SIMPLE_ARGUMENT && a.d.name === undefined)) {
          const attribute = plainString(args[1]!.d.valueExpr as ParseNode);
          const on = attribute === null ? null : libraryPath(ctx, uri, args[0]!.d.valueExpr as ParseNode);
          if (on !== null) found.add([...on, attribute!].join("."));
        }
      }
      for (const child of childrenOf(n)) visit(child);
    };
    visit(tree);
  }
  storesRead.set(ctx, found);
  return found;
};

export const libraryImportRule: MustEdgeRule = {
  name: "a call rooted at a library's import",
  final: false,
  answer: (call, soFar, ctx) => {
    if (call.kind !== "named" || soFar !== UNRESOLVED || call.decls.length > 0) return NOT_MINE;
    const at = libraryPath(ctx, call.uri, call.callee);
    if (at === null) return NOT_MINE;
    const dotted = at.join(".");
    // A path the repo stores to, or one below it, may hold the repo's own code.
    for (const stored of libraryStores(ctx)) if (dotted === stored || dotted.startsWith(`${stored}.`)) return NOT_MINE;
    return EXTERNAL;
  },
};
