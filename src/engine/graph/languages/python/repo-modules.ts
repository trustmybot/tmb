/**
 * The top-level module names the repo may provide in any form, read without running code of the
 * repo, for the library-import rule: a call through an import of a module the repo may provide is
 * no library call (CODE_GRAPH.md, "The three states of a call site", edge case 1).
 *
 * The repo may provide a module `m` when, in the commit:
 * - a path has a folder named `m`, or a file whose name up to its first dot is `m`, anywhere and
 *   with any extension: `m.py`, `m.pyx`, `m.c`, `m.cpython-311-darwin.so`, `m/` all count;
 * - a setup script (`setup.py`) names `m`, or `m.<sub>`, as an extension module: the first argument,
 *   or `name=`, of a call of a name ending in `Extension`, written as a plain string;
 * - a native build file (CMakeLists.txt, meson.build, Cargo.toml, a Makefile, …) holds `m` as a
 *   word, which any target it builds is named by;
 * - a `pyproject.toml` names `m` under `[tool]`, as the `name` of an `ext-modules` table or as a
 *   `module-name`.
 * When a build file declares its extension modules in a way it cannot read so, the repo may provide
 * any module: a setup script with an extension whose name is no plain string, or with `ext_modules=`
 * built from more than lists, plain strings, extension calls, calls of those and names bound once
 * to them; a setup script the tool did not parse; a `pyproject.toml` that is no valid TOML. A wrong
 * external answer is worse than an unresolved call.
 */
import type { ToolInput } from "../contract.ts";
import type { PythonFacts } from "./facts.ts";
import { childrenOf, FIXTURE_NODE, NODE, type ParseNode, SIMPLE_ARGUMENT, scopeOf } from "./syntax.ts";

/** What the reading needs: the tool's input and the facts of the code. */
type Read = { facts: PythonFacts; input: ToolInput };

/** The modules the repo may provide: every name (`names`), or, with `any`, every module at all. */
type Provided = { any: boolean; names: Set<string> };

const SETUP_SCRIPT = "setup.py";
const PROJECT_SETTINGS = "pyproject.toml";
/** Files that build native code, by their whole name or by their extension. */
const NATIVE_BUILD_NAMES = new Set(["CMakeLists.txt", "meson.build", "Cargo.toml", "Makefile", "makefile", "GNUmakefile", "SConstruct", "SConscript", "BUILD", "BUILD.bazel", "binding.gyp"]);
const NATIVE_BUILD_EXTENSIONS = [".cmake", ".mk", ".bzl", ".gyp"];
/** pyright's node of a binary operation, `a + b`. */
const BINARY_OPERATION = 7;
const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;

const topOf = (dotted: string): string => dotted.split(".")[0]!;

/** A string written with plain parts only, no f-string; null for anything else. */
const plainString = (e: ParseNode | undefined): string | null =>
  e !== undefined && e.nodeType === NODE.StringList && (e.d.strings as ParseNode[]).every((part) => part.nodeType === FIXTURE_NODE.String)
    ? (e.d.strings as ParseNode[]).map((part) => part.d.value as string).join("")
    : null;

const positional = (call: ParseNode): ParseNode[] =>
  (call.d.args as ParseNode[]).filter((a) => a.d.argCategory === SIMPLE_ARGUMENT && a.d.name === undefined).map((a) => a.d.valueExpr as ParseNode);
const keyword = (call: ParseNode, name: string): ParseNode | undefined => (call.d.args as ParseNode[]).find((a) => a.d.name?.d.value === name)?.d.valueExpr as ParseNode | undefined;

/** Whether a call's callee is a name, or an attribute, ending in `Extension`. */
const isExtensionCall = (call: ParseNode): boolean => {
  const callee = call.d.leftExpr as ParseNode;
  const named = callee.nodeType === NODE.Name ? callee.d.value : callee.nodeType === NODE.MemberAccess ? callee.d.member.d.value : null;
  return typeof named === "string" && named.endsWith("Extension");
};
/** The name an extension call gives its module, as a plain string, else null. */
const extensionName = (call: ParseNode): string | null => plainString(keyword(call, "name") ?? positional(call)[0]);

/**
 * Whether the value of `ext_modules=` names only modules the walk reads: a list or tuple of such
 * values, an extension call with a plain name, a plain string (a path a build helper expands, whose
 * files the paths list), `a + b` of such values, a call given such values as its arguments, and a
 * name bound once, at module level, to such a value.
 */
const readable = (ctx: Read, e: ParseNode, seen: Set<ParseNode>): boolean => {
  switch (e.nodeType) {
    case NODE.StringList:
      return plainString(e) !== null;
    case FIXTURE_NODE.List:
    case FIXTURE_NODE.Tuple:
      return (e.d.items as ParseNode[]).every((item) => readable(ctx, item, seen));
    case FIXTURE_NODE.Unpack:
      return readable(ctx, e.d.expr as ParseNode, seen);
    case BINARY_OPERATION:
      return readable(ctx, e.d.leftExpr as ParseNode, seen) && readable(ctx, e.d.rightExpr as ParseNode, seen);
    case NODE.Call: {
      if (isExtensionCall(e)) return extensionName(e) !== null;
      const args = positional(e);
      return args.length > 0 && args.every((a) => readable(ctx, a, seen));
    }
    case NODE.Name: {
      const binding = ctx.facts.onlyBinding(e);
      if (binding === null || seen.has(binding) || binding.nodeType !== FIXTURE_NODE.Assignment || scopeOf(binding)?.nodeType !== NODE.Module) return false;
      if ((binding.d.leftExpr as ParseNode).nodeType !== NODE.Name) return false;
      seen.add(binding);
      return readable(ctx, binding.d.rightExpr as ParseNode, seen);
    }
    default:
      return false;
  }
};

/** Reads a setup script into `out`: the extension modules it names, or `any` when it names one it cannot read. */
const readSetupScript = (ctx: Read, file: string, out: Provided): void => {
  const tree = ctx.facts.tree(file);
  if (tree === undefined) {
    const text = ctx.input.files.get(file) ?? ctx.input.read(file) ?? "";
    if (/ext_modules|Extension\s*\(/.test(text)) out.any = true;
    return;
  }
  const visit = (n: ParseNode): void => {
    if (n.nodeType === NODE.Call) {
      if (isExtensionCall(n)) {
        const name = extensionName(n);
        if (name === null) out.any = true;
        else out.names.add(topOf(name));
      }
      const modules = keyword(n, "ext_modules");
      if (modules !== undefined && !readable(ctx, modules, new Set())) out.any = true;
    }
    for (const child of childrenOf(n)) visit(child);
  };
  visit(tree);
};

/** Reads a `pyproject.toml` into `out`: the `name` of each `ext-modules` table and each `module-name` under `[tool]`. */
const readProjectSettings = (text: string, out: Provided): void => {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch {
    out.any = true;
    return;
  }
  const visit = (value: unknown, key: string): void => {
    const normal = key.toLowerCase().replaceAll("-", "_");
    if (normal === "module_name" && typeof value === "string") out.names.add(topOf(value));
    if (normal === "ext_modules" && Array.isArray(value)) {
      for (const entry of value) {
        const name = typeof entry === "object" && entry !== null ? (entry as { name?: unknown }).name : undefined;
        if (typeof name === "string") out.names.add(topOf(name));
        else out.any = true;
      }
      return;
    }
    if (Array.isArray(value)) for (const item of value) visit(item, "");
    else if (typeof value === "object" && value !== null) for (const [k, v] of Object.entries(value)) visit(v, k);
  };
  visit((parsed as { tool?: unknown }).tool, "");
};

const providedRead = new WeakMap<ToolInput, Provided>();

/** What the repo may provide, read once per input from every path of the commit and its build files. */
const provided = (ctx: Read): Provided => {
  const known = providedRead.get(ctx.input);
  if (known !== undefined) return known;
  const out: Provided = { any: false, names: new Set() };
  for (const file of ctx.input.paths) {
    const parts = file.split("/");
    for (const folder of parts.slice(0, -1)) out.names.add(folder);
    const name = parts[parts.length - 1]!;
    out.names.add(topOf(name));
    if (name === SETUP_SCRIPT) readSetupScript(ctx, file, out);
    else if (name === PROJECT_SETTINGS) readProjectSettings(ctx.input.read(file) ?? "", out);
    else if (NATIVE_BUILD_NAMES.has(name) || NATIVE_BUILD_EXTENSIONS.some((ext) => name.endsWith(ext))) {
      for (const word of (ctx.input.read(file) ?? "").match(WORD) ?? []) out.names.add(word);
    }
  }
  providedRead.set(ctx.input, out);
  return out;
};

/** Whether the repo may provide the module whose dotted name starts with `top`, in any form. */
export const mayProvide = (ctx: Read, top: string): boolean => {
  const { any, names } = provided(ctx);
  return any || names.has(top);
};
