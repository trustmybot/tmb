/**
 * Whether a top-level module is a library the repo declares and does not provide, read without
 * running code of the repo, for the library-import rule (CODE_GRAPH.md, "The three states of a call
 * site"): a call through an import of a module that is not installed is external only on that proof.
 *
 * A module `m` is a declared library when both hold in the commit:
 * - a dependency declaration names a distribution whose normalized name (PEP 503: lower case, each
 *   run of `-`, `_` and `.` as one `-`) is `m`'s: in a `pyproject.toml`, `[project] dependencies`
 *   and `optional-dependencies`, `[dependency-groups]`, `[build-system] requires`, and under `[tool]`
 *   each key named `dependencies` or `requires`, or ending in `-dependencies` or `-requires`, whose
 *   value is a list of requirement strings, a table of such lists, or a table keyed by distribution
 *   name; a requirements file (`requirements*.txt` or `.in`, or a `.txt` or `.in` file in a folder
 *   named `requirements`), with each file it includes by `-r` that the commit holds; a `setup.cfg`'s
 *   `install_requires`, `setup_requires`, `tests_require` and `[options.extras_require]`; and in a
 *   `setup.py`, the plain strings of a list or tuple given to `install_requires=`, `setup_requires=`
 *   or `tests_require=`, or of a dict of such lists given to `extras_require=`;
 * - no path has a folder named `m`, or a file whose name up to its first dot is `m`, anywhere and
 *   with any extension: a vendored copy, a `.pyx`, a `.proto` or a compiled extension may provide it.
 * Any other declaration, one built by code or in a format not read, proves nothing: the module is no
 * declared library and the call stays unresolved. A module imported under a name other than its
 * distribution's is not matched either; a wrong external answer is worse than an unresolved call.
 */
import path from "node:path";
import type { ToolInput } from "../contract.ts";
import { readIni } from "../settings/ini-reader.ts";
import type { PythonFacts } from "./facts.ts";
import { childrenOf, FIXTURE_NODE, NODE, type ParseNode } from "./syntax.ts";

/** What the reading needs: the tool's input and the facts of the code. */
type Read = { facts: PythonFacts; input: ToolInput };

/** What the commit holds: the normalized names of the distributions it declares, and every name a path gives. */
type Known = { declared: Set<string>; pathNames: Set<string> };

/** pyright's node of a `key: value` entry of a dict display. */
const DICTIONARY_KEY_ENTRY = 20;
/** The setup keywords, in `setup.cfg` and in a setup script, whose value lists requirements. */
const SETUP_LISTS = new Set(["install_requires", "setup_requires", "tests_require"]);
const EXTRAS = "extras_require";
/** A key under `[tool]` of a `pyproject.toml` that holds requirements. */
const TOOL_DEPENDENCY_KEY = /(^|[-_])(dependencies|requires)$/;
/** A PEP 508 distribution name. */
const DISTRIBUTION_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
/** Where a requirement string's name ends (PEP 508): extras, a version, a marker or a URL follow. */
const NAME_END = /[\s[<>=!~;@]/;

const normalized = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

/** The normalized distribution name a requirement string gives, or null when it starts with no name. */
const requirementName = (text: string): string | null => {
  const trimmed = text.trim();
  const end = trimmed.search(NAME_END);
  const name = end === -1 ? trimmed : trimmed.slice(0, end);
  return DISTRIBUTION_NAME.test(name) ? normalized(name) : null;
};

const addRequirements = (values: unknown, out: Set<string>): void => {
  if (!Array.isArray(values)) return;
  for (const value of values) {
    const name = typeof value === "string" ? requirementName(value) : null;
    if (name !== null) out.add(name);
  }
};

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a `pyproject.toml`'s declarations into `out`; a file that is no valid TOML declares nothing. */
const readProjectSettings = (text: string, out: Set<string>): void => {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch {
    return;
  }
  if (!isTable(parsed)) return;
  const project = parsed.project;
  if (isTable(project)) {
    addRequirements(project.dependencies, out);
    if (isTable(project["optional-dependencies"])) for (const list of Object.values(project["optional-dependencies"])) addRequirements(list, out);
  }
  if (isTable(parsed["dependency-groups"])) for (const list of Object.values(parsed["dependency-groups"])) addRequirements(list, out);
  if (isTable(parsed["build-system"])) addRequirements(parsed["build-system"].requires, out);
  const visitTool = (table: Record<string, unknown>): void => {
    for (const [key, value] of Object.entries(table)) {
      if (TOOL_DEPENDENCY_KEY.test(key.toLowerCase())) {
        if (Array.isArray(value)) addRequirements(value, out);
        else if (isTable(value)) {
          // A table of lists names groups of requirement strings; any other table is keyed by distribution name.
          for (const [name, entry] of Object.entries(value)) {
            if (Array.isArray(entry)) addRequirements(entry, out);
            else if (DISTRIBUTION_NAME.test(name)) out.add(normalized(name));
          }
        }
      } else if (isTable(value)) visitTool(value);
    }
  };
  if (isTable(parsed.tool)) visitTool(parsed.tool);
};

/** The file a requirements line includes (`-r f`, `-rf`, `--requirement f`, `--requirement=f`), else null. */
const includedFile = (line: string): string | null => {
  const included = /^(?:-r\s*|--requirement(?:\s+|\s*=\s*))(\S+)$/.exec(line);
  return included === null ? null : included[1]!;
};

/** Reads a requirements file into `out`, following each file it includes that the commit holds, once. */
const readRequirements = (ctx: Read, file: string, held: ReadonlySet<string>, seen: Set<string>, out: Set<string>): void => {
  if (seen.has(file)) return;
  seen.add(file);
  for (const raw of (ctx.input.read(file) ?? "").split(/\r?\n/)) {
    // A comment starts a line, or follows whitespace.
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("-")) {
      const included = includedFile(line);
      const target = included === null ? null : path.posix.normalize(path.posix.join(path.posix.dirname(file), included));
      if (target !== null && held.has(target)) readRequirements(ctx, target, held, seen, out);
      continue;
    }
    const name = requirementName(line);
    if (name !== null) out.add(name);
  }
};

const isRequirementsFile = (file: string): boolean => {
  const parts = file.split("/");
  const name = parts[parts.length - 1]!;
  if (!/\.(txt|in)$/.test(name)) return false;
  return name.startsWith("requirements") || parts[parts.length - 2] === "requirements";
};

/** Reads a `setup.cfg`'s setup lists into `out`, one requirement a line. */
const readSetupConfig = (text: string, out: Set<string>): void => {
  for (const { section, key, value } of readIni(text).keys) {
    const listed = (section?.name === "options" && SETUP_LISTS.has(key)) || section?.name === `options.${EXTRAS}`;
    if (!listed) continue;
    for (const line of value.split("\n")) {
      const name = requirementName(line.replace(/(^|\s)#.*$/, ""));
      if (name !== null) out.add(name);
    }
  }
};

/** The plain strings of a list or tuple display; none for any other expression. */
const plainStrings = (e: ParseNode | undefined): string[] => {
  if (e === undefined || (e.nodeType !== FIXTURE_NODE.List && e.nodeType !== FIXTURE_NODE.Tuple)) return [];
  const out: string[] = [];
  for (const item of e.d.items as ParseNode[]) {
    if (item.nodeType === NODE.StringList && (item.d.strings as ParseNode[]).every((part) => part.nodeType === FIXTURE_NODE.String)) {
      out.push((item.d.strings as ParseNode[]).map((part) => part.d.value as string).join(""));
    }
  }
  return out;
};

/** Reads a setup script's plain-string requirement lists into `out`; a script the tool did not parse declares nothing. */
const readSetupScript = (ctx: Read, file: string, out: Set<string>): void => {
  const tree = ctx.facts.tree(file);
  if (tree === undefined) return;
  const add = (texts: string[]): void => {
    for (const text of texts) {
      const name = requirementName(text);
      if (name !== null) out.add(name);
    }
  };
  const visit = (n: ParseNode): void => {
    if (n.nodeType === NODE.Call) {
      for (const arg of n.d.args as ParseNode[]) {
        const keyword = arg.d.name?.d.value as string | undefined;
        const value = arg.d.valueExpr as ParseNode;
        if (keyword !== undefined && SETUP_LISTS.has(keyword)) add(plainStrings(value));
        if (keyword === EXTRAS && value.nodeType === FIXTURE_NODE.Dictionary) {
          for (const entry of value.d.items as ParseNode[]) if (entry.nodeType === DICTIONARY_KEY_ENTRY) add(plainStrings(entry.d.valueExpr as ParseNode));
        }
      }
    }
    for (const child of childrenOf(n)) visit(child);
  };
  visit(tree);
};

const knownRead = new WeakMap<ToolInput, Known>();

/** What the commit declares and what its paths name, read once per input. */
const known = (ctx: Read): Known => {
  const cached = knownRead.get(ctx.input);
  if (cached !== undefined) return cached;
  const out: Known = { declared: new Set(), pathNames: new Set() };
  const held = new Set(ctx.input.paths);
  const seen = new Set<string>();
  for (const file of ctx.input.paths) {
    const parts = file.split("/");
    for (const folder of parts.slice(0, -1)) out.pathNames.add(folder);
    const name = parts[parts.length - 1]!;
    out.pathNames.add(name.split(".")[0]!);
    if (name === "pyproject.toml") readProjectSettings(ctx.input.read(file) ?? "", out.declared);
    else if (name === "setup.cfg") readSetupConfig(ctx.input.read(file) ?? "", out.declared);
    else if (name === "setup.py") readSetupScript(ctx, file, out.declared);
    else if (isRequirementsFile(file)) readRequirements(ctx, file, held, seen, out.declared);
  }
  knownRead.set(ctx.input, out);
  return out;
};

/** Whether the module whose dotted name starts with `top` is a library the repo declares and no path of the commit names. */
export const declaredLibrary = (ctx: Read, top: string): boolean => {
  const { declared, pathNames } = known(ctx);
  return declared.has(normalized(top)) && !pathNames.has(top);
};
