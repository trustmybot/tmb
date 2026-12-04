// Type-based resolution for Python (trustmybot/tmb#347): pyright makes the edges of the graph's calls. It asks
// pyright; it does not imitate it. For each call the built-in parser found, pyright's definition
// provider names the callee's declarations, all the questions asked of one program, and the call is:
// - resolved, when they are exactly one node of the graph: a declaration in the repo that is a node
//   by "Node labels", in the same file, of the same name, its lines overlapping the node's;
// - external, when every declaration is outside the repo: the standard library's stubs, or a package
//   the repo's environment installs;
// - unresolved, otherwise: no answer, a declaration that is no node (a parameter, a local, a
//   function or a class inside another), more than one node, or an answer for another call than the
//   one asked, such as a callee that is no name.
// A callee whose declarations are the repo's and no node, a variable, a parameter or an attribute, is
// then answered from the type pyright gives it at the call (calledValue). A call a rule proves runs one
// def nested in a function, or one lambda, is a use of the named symbol around it, and its must edge
// ends there (usedNode; CODE_GRAPH.md, "Granularity").
// No answer is ever replaced by a guess, and none is corrected (CODE_GRAPH.md, "The tool's answer
// stands"). Two rules of the page read the tool's own answer: a function's `@overload` stubs are
// one function, the one definition that runs, so a stub matches no node by place, unless no
// definition follows the stubs and they are one node together; and a construction resolves to the
// class, which is what pyright names. Before any call is asked, the fixture module (fixtures.ts)
// gives pyright, in memory, a copy of each test file whose pytest fixture parameters it can type,
// and the calls of that file are answered from the copy; a file that imports from or subclasses a
// copied file is answered with the types pyright infers from the copy. A call of a fixture parameter
// whose fixture's every value is one def of the repo resolves to that def, or to the named symbol
// around it (calledFixture).
//
// tmb uses its pinned pyright, installed on ask into its tools folder (load.ts), loaded only when
// type-based resolution builds a Python graph, with the developer's own Python environment (CODE_GRAPH.md,
// "Type-based resolution for Python uses the developer's own Python"). pyright reads the repo's files from the commit, its
// copy's standard library stubs from memory, and the environment's packages from disk, with the
// project's config. The environment is the one the config names, pyright's own `venvPath` and
// `venv`, else the one folder at the top of the repo that holds `pyvenv.cfg`, else `python` on the
// PATH (chooseEnvironment). A folder the config names that is not there, or two or more at the top
// with no config naming one, is none, and the PATH is not tried. Neither is an environment git
// tracks: a folder environment whose `pyvenv.cfg` git tracks, or a Python on the PATH whose file,
// or the file it links to, git tracks. Whether one may be used is not settled, so none is started.
// A Python that merely sits in some repo's folder, as Homebrew's in its own repo, is used.
// The only Python ever started is the one on the PATH, once, to ask where its packages are, as
// pyright's own host does (askPackagePaths); a virtual environment's packages are read from its
// folder. With no environment, type-based resolution for Python does not run: the name-based edges stand and
// the freshness says "no Python environment found". A layer records pyright's version, the
// environments at the top of the repo, the Python on the PATH when it could decide, and what the
// environment read installs; a read that finds any changed rebuilds it (trustmybot/tmb#325).
import { spawnSync } from "node:child_process";
import { type Dirent, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, type Stats, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { calledFixtureKey, calledFixtureValues, childrenOf, FIXTURE_NODE, fixtureFacts, type FixtureType, linearization, PYTEST_CONFIG_FILES, scopeBindingNames, SIMPLE_ARGUMENT } from "./fixtures.ts";
import { type ClassFacts, type ClassNode, classChildren, nameMangled, overridesBelow } from "./overrides.ts";
import { type Def, type DecoratorFacts, decoratedWrapper, factoryReturned, valueDef } from "./decorators.ts";
import { type Exporting, loadPyright, PYRIGHT_DIR, PYRIGHT_HOLDS, TYPESHED_ROOT } from "./load.ts";
import type { BuiltWith, FoundCopy, LanguageTool, OpenedTool, ToolAnswer, ToolCall, ToolInput, ToolNode, ToolRelease } from "../contract.ts";
import { oneLine } from "../kit.ts";
import { npmRelease } from "../npm.ts";
import { machinePlaces, onPath } from "../tool-kit.ts";

/** The longest a call's text is kept as its name when its callee is no name (index.ts records it so; calledConstruction reads it back). */
export const CALLEE_TEXT_MAX = 80;

const UNRESOLVED: ToolAnswer = { state: "unresolved" };
const EXTERNAL: ToolAnswer = { state: "external" };
/** The rule of the may edges of dispatch to an override (CODE_GRAPH.md, "Edges on proof"). */
const OVERRIDE_RULE = "override";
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

/**
 * A Python virtual environment is a folder that holds this file (PEP 405), which every tool that
 * makes one writes. The repo's own is such a folder at the top of its working tree.
 */
const ENVIRONMENT_MARK = "pyvenv.cfg";

/** The files of the commit pyright reads besides the `.py` files: the language's stubs, pyright's settings, and pytest's config at the repo's top. */
export const STUB_EXTENSION = ".pyi";
const SETTINGS_FILES = new Set(["pyproject.toml", "pyrightconfig.json"]);

/** The folder of an environment that holds its installed packages. */
const SITE_PACKAGES = "site-packages";

/**
 * The pyright tmb uses, and the only one: version 1.1.414 of its package, from the npm registry,
 * checked against the sha512 the registry publishes for it.
 */
export const PYRIGHT_PIN: ToolRelease = npmRelease("pyright", "1.1.414", "FPZZb51jepDX4eP7TEYDeNFtmE3WgwkkEcJpvH3/QmUSsj0EAy3LXu+xB4T/FWDejtsXlCfFr/rbWFjwuwuXww==");

/**
 * The kinds of pyright's syntax tree that place a declaration and a call, as pyright 1.1.414, the
 * version tmb pins, numbers them (`ParseNodeType`, which its bundle does not export by name).
 * A test reads them back off a tree pyright parses.
 */
export const NODE = { Call: 9, Class: 10, Comprehension: 11, ComprehensionFor: 12, Constant: 14, ImportFromAs: 26, Function: 31, Global: 32, Lambda: 33, MemberAccess: 35, Module: 36, Name: 38, Nonlocal: 39, Number: 40, StringList: 48 } as const;

/** A node of pyright's syntax tree, as far as tool.ts reads it. */
type ParseNode = { nodeType: number; start: number; length: number; parent?: ParseNode; d: Record<string, any> };

/**
 * Whether a function is no target the graph builds on (CODE_GRAPH.md, "Granularity"): a lambda, or a
 * def whose nearest enclosing scope, classes skipped, is a function or a lambda, such as a closure a
 * decorator or a fixture returns, or a method of a class written in a function. A rule that proves a
 * call's target from source answers with no such function and adds none as a further target.
 */
export function nestedInFunction(fn: ParseNode): boolean {
  if (fn.nodeType === NODE.Lambda) return true;
  for (let n = fn.parent; n !== undefined && n.nodeType !== NODE.Module; n = n.parent) {
    if (n.nodeType === NODE.Function || n.nodeType === NODE.Lambda) return true;
  }
  return false;
}

/**
 * The named symbol a node is written in (CODE_GRAPH.md, "Granularity"): the nearest def around it,
 * the node itself when it is one, that is a target the graph builds on (no nestedInFunction), walking
 * outward past every def, lambda, class written in a function and comprehension. Null when there is
 * none, as for a lambda written at a module's top level or a node of a class body at the top.
 */
export function enclosingNamedDef(node: ParseNode): ParseNode | null {
  for (let n: ParseNode | undefined = node; n !== undefined && n.nodeType !== NODE.Module; n = n.parent) {
    if (n.nodeType === NODE.Function && !nestedInFunction(n)) return n;
  }
  return null;
}
type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type Uri = { getFilePath(): string; isEmpty(): boolean };
/** An alias step `f = recv.m` of a called value's bindings: where it is written, its receiver, and the declarations pyright's definition gives `m` there. */
type AliasStep = { uri: Uri; receiver: ParseNode; decls: { uri: Uri; range: Range }[] };
/**
 * Where the bindings of a called value lead (boundFunction): one function node, one class declaration, or outside the repo.
 * A class is `written` when every alias step to it binds a module-level variable to the class's name as a call may write
 * it (writtenAsClass), so no subclass or caller can bind another class there: only then may its construction add the
 * `__init__` it runs (constructionInit). A function is `byValue` when every binding reaches it through a call read to give one
 * def or lambda (valueDef), never through a declaration of the def itself.
 */
type Bound =
  | { kind: "function"; node: number; reachedBy: (AliasStep | null | "declared")[]; byValue: boolean }
  | { kind: "class"; key: string; decl: { uri: Uri; range: Range }; written: boolean }
  | { kind: "external" };

/** The parts of pyright tool.ts uses, loaded on first use: type-based resolution alone needs them. */
type Pyright = { part: Exporting; stdlib: ReadonlyMap<string, string> };
/** Each copy loaded, by its folder. */
const loaded = new Map<string, Pyright>();

/** The copy of pyright in a folder, or why it cannot be loaded. */
async function pyrightAt(folder: string): Promise<Pyright | { unavailable: string }> {
  const known = loaded.get(folder);
  if (known !== undefined) return known;
  try {
    const { exporting, stdlib } = loadPyright(folder);
    // pyright loads its reader of `pyproject.toml` on its own, and reads no config before it has.
    await exporting("ensureTomlModuleLoaded").ensureTomlModuleLoaded();
    const copy = { part: exporting, stdlib };
    loaded.set(folder, copy);
    return copy;
  } catch (error) {
    return { unavailable: `the pyright at ${folder} did not load (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** The folders at the top of the repo's working tree that are virtual environments, by name. */
function topEnvironments(root: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && existsSync(path.join(root, e.name, ENVIRONMENT_MARK)))
    .map((e) => e.name)
    .sort();
}

/**
 * The environment pyright reads (CODE_GRAPH.md, "Which environment"): a virtual environment's
 * folder, whose packages are read from disk; the Python on the PATH, asked where its packages are;
 * or none, with why.
 */
export type Environment = { folder: string } | { interpreter: string } | { none: string };

/** What the choice of an environment reads, each given so a test can stand in for the machine. */
export type EnvironmentFacts = {
  /** The repo's folder, absolute. */
  root: string;
  /** The folder the project's config names, absolute, as pyright settles it; null when it names none. */
  configured: string | null;
  /** The folders at the top of the repo that hold `pyvenv.cfg`, by name. */
  tops: readonly string[];
  /** The first `python3`, else `python`, on the PATH, or null. */
  pythonOnPath: () => string | null;
  /** Whether git tracks this file itself. */
  tracked: (file: string) => boolean;
};

/** The freshness's start for every case of no environment, which CODE_GRAPH.md's example names. */
export const NO_ENVIRONMENT = "no Python environment found";

/** A path as a reader of the repo knows it: relative to the repo inside it, else as it is. */
const shown = (root: string, file: string): string => (within(root, file) ? path.relative(root, file).split(path.sep).join("/") : file);

/**
 * Which environment, in the page's order: the config's choice, else the one folder at the top of the
 * repo, else the Python on the PATH. A folder the config names that is not there, or several at the
 * top with no config naming one, is none, and the PATH is not looked at: the project chose, or holds
 * several, and a guess could read the wrong packages. An environment in a folder git tracks is not
 * used, and no interpreter there is started, until whether one may be is settled: a folder whose
 * `pyvenv.cfg` git tracks, or a Python on the PATH whose file, as found or as it resolves, git tracks.
 */
export function chooseEnvironment({ root, configured, tops, pythonOnPath, tracked }: EnvironmentFacts): Environment {
  const notTracked = (dir: string, what: string): Environment => (tracked(path.join(dir, ENVIRONMENT_MARK)) ? { none: `${what} is in a folder git tracks, so it is not used` } : { folder: dir });
  if (configured !== null) {
    const named = `the environment the project's config names (${shown(root, configured)})`;
    if (within(configured, root)) return { none: `${named} holds the repo itself` };
    if (!isFolder(configured)) return { none: `${named} is not there` };
    return notTracked(configured, named);
  }
  if (tops.length > 1) return { none: `${tops.length} virtual environments at the top of the repo (${tops.join(", ")}) and no config naming one` };
  if (tops.length === 1) return notTracked(path.join(root, tops[0]!), `the virtual environment ${tops[0]}`);
  const program = pythonOnPath();
  if (program === null) return { none: "no virtual environment at the top of the repo, none the config names, and no python3 or python on the PATH" };
  if (interpreterFiles(program).some(tracked)) return { none: `the Python on the PATH (${program}) is a file git tracks, so it is not started` };
  return { interpreter: program };
}

/** The first `python3`, else `python`, on a search path, as pyright's own host looks (it skips `python3` on Windows). */
export function pythonOn(searchPath: string): string | null {
  const folders = searchPath.split(path.delimiter);
  for (const program of process.platform === "win32" ? ["python"] : ["python3", "python"]) {
    const found = onPath(program, folders);
    if (found !== null) return found;
  }
  return null;
}

/** An interpreter's file as found, and the file it resolves to when it is a link. */
function interpreterFiles(program: string): string[] {
  let resolved = program;
  try {
    resolved = realpathSync(program);
  } catch {
    // Not there to resolve: the file as found is all there is to judge.
  }
  return resolved === program ? [program] : [program, resolved];
}

/**
 * Whether git tracks this file itself, asked from its folder, so a file in a repo that tracks
 * others beside it is not tracked; a file in no repo, or none at all, is not.
 */
export function gitTracks(file: string): boolean {
  const listed = spawnSync("git", ["--literal-pathspecs", "-C", path.dirname(file), "ls-files", "--error-unmatch", "--", path.basename(file)], { encoding: "utf8" });
  return listed.status === 0;
}

/** Whether git tracks a virtual environment: its `pyvenv.cfg`. */
const environmentTracked = (dir: string): boolean => gitTracks(path.join(dir, ENVIRONMENT_MARK));

/** How long the Python on the PATH has to say where its packages are. */
export const ASK_TIMEOUT_MS = 15_000;

/**
 * What the interpreter is asked, as pyright's own host asks it: its import path, the current folder
 * left out, and its prefix, as JSON. pyright 1.1.414's full-access host runs this question with no
 * flag, so the user's site-packages and PYTHONPATH count, and `-I` would drop them; `-P` would keep
 * them but needs Python 3.11. So, like pyright, no flag: the current folder leaves `sys.path` before
 * `json` is imported (`os` and `sys` are loaded at startup, before the current folder joins), and
 * the folder is a fresh empty one, made for the question and removed after, so nothing planted in a
 * shared folder such as /tmp, or in a repo, is ever imported.
 */
const PATHS_SCRIPT = [
  "import os, os.path, sys",
  "normalize = lambda p: os.path.normcase(os.path.normpath(p))",
  "cwd = normalize(os.getcwd())",
  'sys.path[:] = [p for p in sys.path if p != "" and normalize(p) != cwd]',
  "import json",
  "json.dump(dict(path=sys.path, prefix=sys.prefix), sys.stdout)",
].join("\n");

/** Runs an interpreter with arguments: its output, or why it gave none. */
export type RunInterpreter = (program: string, args: readonly string[]) => { stdout: string } | { failed: string };

/** Runs an interpreter in a fresh empty folder of its own, removed once it ends. */
export const runInterpreter: RunInterpreter = (program, args) => {
  const empty = mkdtempSync(path.join(tmpdir(), "tmb-python-ask-"));
  try {
    const ran = spawnSync(program, args, { cwd: empty, encoding: "utf8", timeout: ASK_TIMEOUT_MS });
    if (ran.error !== undefined) return { failed: ran.error.message };
    if (ran.status !== 0) return { failed: `it exited ${ran.status ?? ran.signal}${ran.stderr.trim() === "" ? "" : `: ${ran.stderr.trim().split("\n").pop()}`}` };
    return { stdout: ran.stdout };
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
};

/**
 * Where an interpreter's packages are: the folders of its import path that are there, and its
 * prefix; or why it did not say. Starting it to ask this is all that is run of it.
 */
export function askPackagePaths(program: string, run: RunInterpreter = runInterpreter): { paths: string[]; prefix: string | null } | { failed: string } {
  const ran = run(program, ["-c", PATHS_SCRIPT]);
  if ("failed" in ran) return ran;
  let said: unknown;
  try {
    said = JSON.parse(ran.stdout);
  } catch {
    return { failed: "its answer is not JSON" };
  }
  const { path: paths, prefix } = (said ?? {}) as { path?: unknown; prefix?: unknown };
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) return { failed: "its answer names no import path" };
  return { paths: paths.map((p) => p.trim()).filter((p) => p !== "" && path.isAbsolute(p) && isFolder(p)), prefix: typeof prefix === "string" ? prefix : null };
}

/**
 * A file or a folder of a place served from memory: the commit, or the standard library's stubs. `addDir`
 * lists a folder served from elsewhere in the folders above it, so pyright, which looks for a
 * folder in its parent's list, finds it.
 */
type Served = { files: ReadonlyMap<string, string>; dirs: ReadonlyMap<string, Set<string>>; addDir(rel: string): void };

function served(files: ReadonlyMap<string, string>): Served {
  const dirs = new Map<string, Set<string>>([["", new Set()]]);
  // Each folder holding a path, up to the top, with that path's name in it.
  const add = (rel: string): void => {
    const dir = path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel);
    let names = dirs.get(dir);
    if (names === undefined) {
      names = new Set();
      dirs.set(dir, names);
      add(dir);
    }
    names.add(path.posix.basename(rel));
  };
  for (const file of files.keys()) add(file);
  const addDir = (rel: string): void => {
    if (!dirs.has(rel)) dirs.set(rel, new Set());
    add(rel);
  };
  return { files, dirs, addDir };
}

/** No place: a folder pyright believes it runs in, whose files it is never given. */
const NOWHERE: Served = { files: new Map(), dirs: new Map(), addDir: () => {} };

/** Whether a folder is on disk. */
function isFolder(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a path is a folder or inside it. */
const within = (dir: string, file: string): boolean => file === dir || file.startsWith(`${dir}${path.sep}`);

const notFound = (file: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, '${file}'`), { code: "ENOENT" });

const statOf = (isFile: boolean, size: number): Stats =>
  ({
    isFile: () => isFile,
    isDirectory: () => !isFile,
    isSymbolicLink: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    size,
    mtimeMs: 0,
    ctimeMs: 0,
    mtime: new Date(0),
    ctime: new Date(0),
  }) as unknown as Stats;

const entryOf = (name: string, isFile: boolean): Dirent => ({ name, isFile: () => isFile, isDirectory: () => !isFile, isSymbolicLink: () => false }) as unknown as Dirent;

/**
 * pyright's file system for one commit: the repo's files from the commit, the standard library's
 * stubs from memory, and everything else, the environment pyright is set up with included, from disk.
 * `environment()` is that environment's folder, an absolute path, or null for none.
 */
function commitFileSystem(real: Record<string, any>, root: string, commit: Served, environment: () => string | null, stdlib: Served): Record<string, any> {
  const placeOf = (uri: Uri): { place: Served; rel: string } | null => {
    const file = uri.getFilePath();
    if (file === TYPESHED_ROOT || file.startsWith(`${TYPESHED_ROOT}/`)) return { place: stdlib, rel: path.posix.relative(TYPESHED_ROOT, file) };
    if (file === PYRIGHT_DIR || file.startsWith(`${PYRIGHT_DIR}/`)) return { place: NOWHERE, rel: "" };
    const envDir = environment();
    if (envDir !== null && within(envDir, file)) return null;
    if (within(root, file)) return { place: commit, rel: path.relative(root, file).split(path.sep).join("/") };
    return null;
  };
  const text = (uri: Uri): string => {
    const at = placeOf(uri)!;
    const found = at.place.files.get(at.rel);
    if (found === undefined) throw notFound(uri.getFilePath());
    return found;
  };
  const own: Record<string, (...args: any[]) => unknown> = {
    existsSync: (uri: Uri) => {
      const at = placeOf(uri);
      return at === null ? real.existsSync(uri) : at.place.files.has(at.rel) || at.place.dirs.has(at.rel);
    },
    statSync: (uri: Uri) => {
      const at = placeOf(uri);
      if (at === null) return real.statSync(uri);
      const file = at.place.files.get(at.rel);
      if (file !== undefined) return statOf(true, file.length);
      if (at.place.dirs.has(at.rel)) return statOf(false, 0);
      throw notFound(uri.getFilePath());
    },
    readdirEntriesSync: (uri: Uri) => {
      const at = placeOf(uri);
      if (at === null) return real.readdirEntriesSync(uri);
      const names = at.place.dirs.get(at.rel);
      if (names === undefined) throw notFound(uri.getFilePath());
      return [...names].sort().map((name) => entryOf(name, at.place.files.has(at.rel === "" ? name : `${at.rel}/${name}`)));
    },
    readdirSync: (uri: Uri) => (own.readdirEntriesSync!(uri) as Dirent[]).map((e) => e.name),
    readFileSync: (uri: Uri, encoding?: BufferEncoding | null) => {
      if (placeOf(uri) === null) return real.readFileSync(uri, encoding);
      const found = text(uri);
      return encoding ? found : Buffer.from(found, "utf8");
    },
    readFile: async (uri: Uri) => (placeOf(uri) === null ? real.readFile(uri) : Buffer.from(text(uri), "utf8")),
    readFileText: async (uri: Uri, encoding?: BufferEncoding) => (placeOf(uri) === null ? real.readFileText(uri, encoding) : text(uri)),
    realpathSync: (uri: Uri) => (placeOf(uri) === null ? real.realpathSync(uri) : uri),
    realCasePath: (uri: Uri) => (placeOf(uri) === null ? real.realCasePath(uri) : uri),
  };
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(own, prop)) return own[prop];
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** pyright's answers for the graph's calls, one per call, in order; or, with no Python environment, why it gives none. */
function answerCalls(
  { part, stdlib: stdlibFiles }: Pyright,
  repoDir: string,
  input: ToolInput,
  readFrom: (places: readonly string[]) => void,
  machine: Machine,
): ToolAnswer[] | { unavailable: string } {
  const root = path.resolve(repoDir);
  const tops = topEnvironments(root);
  const { DefinitionProvider, DefinitionFilter, TypeDefinitionProvider } = part("DefinitionProvider");
  const { AnalyzerService } = part("AnalyzerService");
  const { CommandLineOptions } = part("CommandLineOptions");
  const { ConfigOptions } = part("ConfigOptions");
  const { createServiceProvider } = part("createServiceProvider");
  const { PyrightFileSystem } = part("PyrightFileSystem");
  const { createFromRealFileSystem, RealTempFile } = part("createFromRealFileSystem");
  const { NoAccessHost } = part("NoAccessHost");
  const { NullConsole } = part("NullConsole");
  const { Uri } = part("Uri");
  const { CancellationToken } = part("CancellationToken");
  const { convertOffsetToPosition, convertPositionToOffset } = part("convertOffsetToPosition");
  const { CacheManager } = part("CacheManager");
  const { findNodeByOffset } = part("findNodeByOffset");
  const { isClass, isFunction, isOverloaded, isClassInstance, isInstantiableClass, isAnyOrUnknown, isModule, OverloadedType, ClassType } = part("isClass");
  const { lookUpObjectMember, lookUpClassMember } = part("lookUpObjectMember");
  const { getImportInfo, getInfoReader } = part("getImportInfo");

  const console = new NullConsole();
  const tempFile = new RealTempFile();
  // The repo's files and its settings, each from the commit.
  const commit = served(new Map([...input.configs, ...input.files]));
  // The environment pyright is set up with, known once it has read the project's config.
  let environment: string | null = null;
  const fs = new PyrightFileSystem(commitFileSystem(createFromRealFileSystem(tempFile, console), root, commit, () => environment, served(stdlibFiles)));
  // pyright measures its memory to drop what it has read when the heap runs high; the measure is
  // slow under Bun, and one program over one commit is read once, so it is not taken.
  const cacheManager = new CacheManager();
  cacheManager.pauseTracking();
  const services = createServiceProvider(fs, console, tempFile, cacheManager);
  const rootUri = Uri.file(root, services);
  const configOptions = new ConfigOptions(rootUri);
  // pyright asks its host for the interpreter's paths, and its own host runs Python to answer. This
  // one runs nothing: it gives the paths the Python on the PATH gave askPackagePaths, if that is
  // the environment, and none otherwise.
  const answered: { paths: Uri[]; prefix: Uri | undefined } = { paths: [], prefix: undefined };
  const AnsweredHost = class extends NoAccessHost {
    getPythonSearchPaths() {
      return answered;
    }
  };
  const service = new AnalyzerService("tmb", services, {
    console,
    hostFactory: () => new AnsweredHost(),
    configOptions,
    skipScanningUserFiles: true,
    shouldRunAnalysis: () => false,
  });
  try {
    const options = new CommandLineOptions(root, false);
    // Where the language server looks for a `src` layout, it looks here too.
    options.configSettings.autoSearchPaths = true;
    service.setOptions(options);
    // The folder pyright's settings now name, the config's own choice, read as pyright reads it.
    const settled = service.getConfigOptions() as { venvPath?: Uri & { resolvePaths(p: string): Uri }; venv?: string };
    const configured = settled.venvPath !== undefined && settled.venv !== undefined ? settled.venvPath.resolvePaths(settled.venv).getFilePath() : null;
    // One the config names is watched for even while it is not there or not used.
    if (configured !== null && !within(configured, root)) readFrom([configured]);
    const chosen = chooseEnvironment({ root, configured, tops, pythonOnPath: machine.pythonOnPath, tracked: machine.tracked });
    if ("none" in chosen) return { unavailable: `${NO_ENVIRONMENT}: ${chosen.none}` };
    if ("interpreter" in chosen) {
      const asked = machine.askPackagePaths(chosen.interpreter);
      if ("failed" in asked) return { unavailable: `${NO_ENVIRONMENT}: the Python on the PATH (${chosen.interpreter}) did not say where its packages are (${asked.failed})` };
      readFrom([chosen.interpreter, ...asked.paths]);
      answered.paths = asked.paths.map((p) => Uri.file(p, services));
      answered.prefix = asked.prefix === null ? undefined : Uri.file(asked.prefix, services);
    } else if (configured === null) {
      // The one folder at the top: pyright takes it as the config's `venv` and `venvPath` would be.
      // Where the config gives no `venv`, pyright keeps the one its settings hold now.
      readFrom([chosen.folder]);
      settled.venv = path.basename(chosen.folder);
      options.languageServerSettings.venvPath = root;
    }
    // The environment pyright is set up with is served from disk, before it reads any import.
    environment = "folder" in chosen ? chosen.folder : null;
    // An environment inside the repo is listed in its folder, and its files are not the repo's.
    const envRel = environment !== null && within(root, environment) ? path.relative(root, environment).split(path.sep).join("/") : null;
    if (envRel !== null) commit.addDir(envRel);
    // pyright looked for the environment as it read its settings, before it was served or its
    // paths were asked, and keeps what it saw; its settings read again, it finds the packages.
    service.setOptions(options);
    const program = service.backgroundAnalysisProgram.program;
    const uriOf = (file: string): Uri => Uri.file(path.join(root, file), services);
    // Each file is opened, as an editor opens it: pyright keeps an open file's tokens, which each
    // question reads, where it would read a closed file anew for each.
    for (const [file, text] of input.files) program.setFileOpened(uriOf(file), 1, text);

    const rel = (uri: Uri): string => path.relative(root, uri.getFilePath()).split(path.sep).join("/");
    const envPrefix = envRel === null ? null : `${envRel}/`;
    /** A declaration's file is the repo's when the commit holds it; the environment's are not. */
    const inRepo = (uri: Uri): boolean => {
      const file = rel(uri);
      return commit.files.has(file) && (envPrefix === null || !file.startsWith(envPrefix));
    };

    const nodesByFile = new Map<string, { index: number; node: ToolNode }[]>();
    input.nodes.forEach((node, index) => {
      const here = nodesByFile.get(node.path) ?? [];
      here.push({ index, node });
      nodesByFile.set(node.path, here);
    });

    const lineAt = (offset: number, lines: unknown): number => convertOffsetToPosition(offset, lines).line + 1;

    /** Whether nothing between a node and its file's top makes a scope of its own: the name is the file's. */
    const fileLevel = (node: ParseNode): boolean => {
      for (let n = node.parent; n !== undefined; n = n.parent) {
        if (n.nodeType === NODE.Function || n.nodeType === NODE.Class || n.nodeType === NODE.Lambda || n.nodeType === NODE.Comprehension) return false;
        if (n.nodeType === NODE.Module) return true;
      }
      return false;
    };

    /**
     * The node a declaration in the repo is, by "Node labels": a class or a function wherever it
     * is declared, at the top of its file, in a class or in another function, or a global variable.
     * Matched by place, so an `@overload` stub
     * matches the node of its stubs when no definition follows them, and else none, since the
     * definition that runs is the node: of its name, in its file, its lines overlapping the node's; of
     * several, the one that starts where the declaration or its name does, when only one does.
     */
    const nodesOf = (uri: Uri, range: Range): number[] => {
      const file = rel(uri);
      if (!input.files.has(file)) return [];
      const parsed = program.getParseResults(uri);
      if (parsed === undefined) return [];
      const lines = parsed.tokenizerOutput.lines;
      const offset = convertPositionToOffset(range.start, lines);
      if (offset === undefined) return [];
      const name = findNodeByOffset(parsed.parserOutput.parseTree, offset) as ParseNode | undefined;
      if (name === undefined || name.nodeType !== NODE.Name || name.start !== offset) return [];
      const owner = name.parent;
      let declared: ParseNode;
      if (owner !== undefined && (owner.nodeType === NODE.Function || owner.nodeType === NODE.Class) && owner.d.name === name) {
        declared = owner;
      } else if (fileLevel(name)) {
        declared = name;
      } else {
        return [];
      }
      const start = lineAt(declared.start, lines);
      const end = lineAt(declared.start + declared.length, lines);
      const named = name.d.value as string;
      const overlapping = (nodesByFile.get(file) ?? []).filter(({ node }) => node.name === named && node.start <= end && node.end >= start);
      if (overlapping.length <= 1) return overlapping.map(({ index }) => index);
      const starts = new Set([start, lineAt(name.start, lines)]);
      const starting = overlapping.filter(({ node }) => starts.has(node.start));
      return (starting.length === 1 ? starting : overlapping).map(({ index }) => index);
    };

    // PreferSource is pyright's own "go to definition": a declaration in a stub (`.pyi`) gives way to
    // its source when pyright finds one, in the repo or its environment, and stands alone when none.
    const definitionsAt = (uri: Uri, position: Position): { uri: Uri; range: Range }[] =>
      ((new DefinitionProvider(program, uri, position, DefinitionFilter.PreferSource, CancellationToken.None).getDefinitions() as { uri: Uri; range: Range }[] | undefined) ?? []).filter((d) => !d.uri.isEmpty());
    const answerFrom = (decls: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      if (decls.length === 0) return UNRESOLVED;
      const own = decls.filter((d) => inRepo(d.uri));
      if (own.length === 0) return EXTERNAL;
      const nodes = new Set(own.flatMap((d) => nodesOf(d.uri, d.range)));
      return nodes.size === 1 ? { nodes: [[...nodes][0]!] } : UNRESOLVED;
    };

    /**
     * The class pyright names at an offset of a file as it reads it now, for the fixture module: of
     * its type definition or its definition, exactly one declaration, a class of the repo that is a
     * node of the graph, held by classes alone up to its file's top, so an import can name it.
     */
    const declarationsAt = (file: string, offset: number, ask: "type" | "definition"): { uri: Uri; range: Range }[] => {
      const uri = uriOf(file);
      const parsed = program.getParseResults(uri);
      if (parsed === undefined) return [];
      const position = convertOffsetToPosition(offset, parsed.tokenizerOutput.lines);
      const provider = ask === "type" ? new TypeDefinitionProvider(program, uri, position, CancellationToken.None) : new DefinitionProvider(program, uri, position, DefinitionFilter.PreferSource, CancellationToken.None);
      return ((provider.getDefinitions() as { uri: Uri; range: Range }[] | undefined) ?? []).filter((d) => !d.uri.isEmpty());
    };
    /** The syntax node a declaration names, when it is the name of a class or a function: that class or function. */
    const declaredAt = (uri: Uri, range: Range): ParseNode | null => {
      const parsed = program.getParseResults(uri);
      if (parsed === undefined) return null;
      const at = convertPositionToOffset(range.start, parsed.tokenizerOutput.lines);
      const name = at === undefined ? undefined : (findNodeByOffset(parsed.parserOutput.parseTree, at) as ParseNode | undefined);
      const declared = name?.parent;
      if (name === undefined || declared === undefined || (declared.nodeType !== NODE.Class && declared.nodeType !== NODE.Function) || declared.d.name !== name) return null;
      return declared;
    };
    /** The class of the repo a declaration names: exactly one declaration, in the repo, of a class that is a node of the graph, and that node. */
    const classDeclared = (decls: readonly { uri: Uri; range: Range }[]): { uri: Uri; declared: ParseNode; index: number } | null => {
      if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return null;
      const { uri: declUri, range } = decls[0]!;
      const indexes = nodesOf(declUri, range);
      if (indexes.length !== 1) return null;
      const declared = declaredAt(declUri, range);
      if (declared === null || declared.nodeType !== NODE.Class) return null;
      return { uri: declUri, declared, index: indexes[0]! };
    };
    const classOf = (decls: readonly { uri: Uri; range: Range }[]): FixtureType | null => {
      const found = classDeclared(decls);
      if (found === null) return null;
      const qualified: string[] = [];
      for (let n: ParseNode | undefined = found.declared; n !== undefined && n.nodeType !== NODE.Module; n = n.parent) {
        if (n.nodeType === NODE.Function || n.nodeType === NODE.Lambda) return null;
        if (n.nodeType === NODE.Class) qualified.unshift(n.d.name.d.value as string);
      }
      return { file: rel(found.uri), qualified };
    };
    const classAt = (file: string, offset: number, ask: "type" | "definition"): FixtureType | null => classOf(declarationsAt(file, offset, ask));
    /** Whether pyright's type of the expression at an offset of a file as it reads it now is an instance of a class, for the fixture module: a class object, `type[C]`, is not. */
    const instanceAt = (file: string, offset: number): boolean => {
      const parsed = program.getParseResults(uriOf(file));
      const node = parsed === undefined ? undefined : (findNodeByOffset(parsed.parserOutput.parseTree, offset) as ParseNode | undefined);
      const type = node === undefined ? undefined : program.evaluator?.getType(node);
      return type !== undefined && isClassInstance(type);
    };
    /** What a class's base names, for the fixture module: a class as classAt names one, "external" when every declaration is outside the repo. */
    const baseAt = (file: string, offset: number): FixtureType | "external" | null => {
      const decls = declarationsAt(file, offset, "definition");
      if (decls.length > 0 && decls.every((d) => !inRepo(d.uri))) return "external";
      return classOf(decls);
    };
    /**
     * Where pyright's definition at an offset leads, for the fixture module: exactly one declaration,
     * in a file of the repo, as that file and the offset its range starts at, 0 for a module itself.
     */
    const definitionAt = (file: string, offset: number): { file: string; offset: number } | null => {
      const decls = declarationsAt(file, offset, "definition");
      if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return null;
      const parsed = program.getParseResults(decls[0]!.uri);
      const at = parsed === undefined ? undefined : convertPositionToOffset(decls[0]!.range.start, parsed.tokenizerOutput.lines);
      return at === undefined ? null : { file: rel(decls[0]!.uri), offset: at };
    };

    /** The files pyright reads with another text than the commit's, and that text. */
    const shownNow = new Map<string, string>();
    let version = 1;
    const show = (texts: ReadonlyMap<string, string>): void => {
      const changed: Uri[] = [];
      for (const file of new Set([...shownNow.keys(), ...texts.keys()])) {
        const text = texts.get(file) ?? input.files.get(file)!;
        if ((shownNow.get(file) ?? input.files.get(file)) === text) continue;
        version += 1;
        program.setFileOpened(uriOf(file), version, text);
        changed.push(uriOf(file));
        if (texts.has(file)) shownNow.set(file, text);
        else shownNow.delete(file);
      }
      // What pyright inferred from a file read before is read again, the files that import it included.
      if (changed.length > 0) program.markFilesDirty(changed, true);
    };

    // The fixture module gives pyright each pytest fixture parameter's type before any call is asked,
    // with pytest's discovery settings read from its config among the settings files, and the
    // fixture each parameter is filled from, for a call of the parameter (calledFixture).
    const { overlays, called: calledFixtures } = fixtureFacts(
      input.files,
      {
        tree: (file) => program.getParseResults(uriOf(file))?.parserOutput.parseTree as ParseNode | undefined,
        show,
        classAt,
        instanceAt,
        baseAt,
        definitionAt,
      },
      input.configs,
    );

    /**
     * The names a call written at a name may be recorded by: that name, and the name an import
     * under a new name brings in under it (`from m import f as g`; `g()` calls `f`).
     */
    const originals = new Map<string, Map<string, string>>();
    const originalsOf = (file: string, tree: ParseNode): Map<string, string> => {
      const known = originals.get(file);
      if (known !== undefined) return known;
      const out = new Map<string, string>();
      const visit = (n: ParseNode): void => {
        if (n.nodeType === NODE.ImportFromAs && n.d.alias !== undefined) out.set(n.d.alias.d.value, n.d.name.d.value);
        for (const value of Object.values(n.d ?? {})) {
          for (const child of Array.isArray(value) ? value : [value]) if (child !== null && typeof child === "object" && typeof child.nodeType === "number" && child.parent === n) visit(child);
        }
      };
      visit(tree);
      originals.set(file, out);
      return out;
    };

    /** A name's place in its file, as pyright's declarations give one. */
    const rangeOf = (name: ParseNode, lines: unknown): Range => ({ start: convertOffsetToPosition(name.start, lines), end: convertOffsetToPosition(name.start + name.length, lines) });
    /** The one node a class or a function declared at this name is, or null. */
    const nodeNamed = (uri: Uri, name: ParseNode, lines: unknown): number | null => {
      const indexes = nodesOf(uri, rangeOf(name, lines));
      return indexes.length === 1 ? indexes[0]! : null;
    };
    /** Where the name an expression ends in is written: `x`, the `x` of `a.x`; null for any other expression. */
    const lastNameAt = (e: ParseNode): number | null => {
      if (e.nodeType === NODE.Name) return e.start;
      if (e.nodeType === NODE.MemberAccess) return (e.d.member as ParseNode).start;
      return null;
    };

    /**
     * Each class of the repo that is a node, with what the override rule reads of it (overrides.ts):
     * the parents pyright's definition names each as exactly one class of the repo, as baseAt reads
     * a parent, and the methods its own body defines. A parent named so by no declaration, such as a
     * call, a class outside the repo or one of several declarations, makes no link. Read once, on the
     * first call that needs it.
     */
    let repoClasses: Map<ClassNode, ClassFacts> | null = null;
    /**
     * Each class of the repo's bases as written, for its method resolution order (orderOf): a class
     * of the repo by its node, a class outside the repo by its declarations' key (outsideClasses
     * holds its type); null when a base is unpacked or is no class pyright names as either.
     */
    const repoClassBases = new Map<ClassNode, (ClassNode | string)[] | null>();
    /** Each class of the repo's syntax, by its node, for the construction rule (constructionInit). */
    const repoClassSyntax = new Map<ClassNode, { uri: Uri; node: ParseNode }>();
    /** Each class outside the repo a class of the repo names as a base, by its key: the class pyright's type evaluator gives for it, null when it gives none. */
    const outsideClasses = new Map<string, any>();
    const classesOfRepo = (): ReadonlyMap<ClassNode, ClassFacts> => {
      if (repoClasses !== null) return repoClasses;
      const classes = new Map<ClassNode, ClassFacts>();
      for (const file of input.files.keys()) {
        const uri = uriOf(file);
        const parsed = program.getParseResults(uri);
        if (parsed === undefined) continue;
        const lines = parsed.tokenizerOutput.lines;
        const visit = (n: ParseNode): void => {
          const own = n.nodeType === NODE.Class ? nodeNamed(uri, n.d.name as ParseNode, lines) : null;
          if (own !== null) {
            const parents: ClassNode[] = [];
            let bases: (ClassNode | string)[] | null = [];
            for (const arg of n.d.arguments as ParseNode[]) {
              if (arg.d.name !== undefined) continue;
              if (arg.d.argCategory !== SIMPLE_ARGUMENT) {
                bases = null;
                continue;
              }
              // A generic parent, `B[T]`, is the class `B`.
              let base = arg.d.valueExpr as ParseNode;
              while (base.nodeType === FIXTURE_NODE.Index) base = base.d.leftExpr as ParseNode;
              const at = lastNameAt(base);
              const decls = at === null ? [] : declarationsAt(file, at, "definition");
              const parent = classDeclared(decls);
              if (parent !== null) {
                parents.push(parent.index);
                bases?.push(parent.index);
              } else if (decls.length > 0 && decls.every((d) => !inRepo(d.uri))) {
                const key = decls.map(declKey).sort().join("|");
                const type = program.evaluator?.getType(base);
                outsideClasses.set(key, type !== undefined && isInstantiableClass(type) ? type : null);
                bases?.push(key);
              } else bases = null;
            }
            repoClassBases.set(own, bases);
            repoClassSyntax.set(own, { uri, node: n });
            const methods = new Map<string, number[]>();
            for (const statement of n.d.suite.d.statements as ParseNode[]) {
              if (statement.nodeType !== NODE.Function) continue;
              const method = nodeNamed(uri, statement.d.name as ParseNode, lines);
              const named = statement.d.name.d.value as string;
              if (method !== null) methods.set(named, [...(methods.get(named) ?? []), method]);
            }
            classes.set(own, { parents, methods });
          }
          for (const child of childrenOf(n)) visit(child);
        };
        visit(parsed.parserOutput.parseTree as ParseNode);
      }
      repoClasses = classes;
      return classes;
    };

    /** Each class of the repo's direct children, for the override rule; built once, on the first call that needs it. */
    let repoClassChildren: ReadonlyMap<ClassNode, readonly ClassNode[]> | null = null;
    const classChildrenOfRepo = (): ReadonlyMap<ClassNode, readonly ClassNode[]> => (repoClassChildren ??= classChildren(classesOfRepo()));

    /** The class of the repo whose own body defines the method a call's must edge goes to, by the declaration pyright named; null when it is no such method. */
    const methodClass = (decls: readonly { uri: Uri; range: Range }[], must: number): ClassNode | null => {
      for (const d of decls) {
        if (!inRepo(d.uri) || !nodesOf(d.uri, d.range).includes(must)) continue;
        const fn = declaredAt(d.uri, d.range);
        const cls = fn?.nodeType === NODE.Function ? fn.parent?.parent : undefined;
        if (cls === undefined || cls.nodeType !== NODE.Class || cls.d.suite !== fn!.parent) return null;
        const parsed = program.getParseResults(d.uri)!;
        return nodeNamed(d.uri, cls.d.name as ParseNode, parsed.tokenizerOutput.lines);
      }
      return null;
    };

    /** Whether a declaration is a class, in the repo or outside it; a declaration pyright gives no syntax for counts as one, so it is never taken for a value. */
    const isClassDeclaration = (d: { uri: Uri; range: Range }): boolean => {
      if (program.getParseResults(d.uri) === undefined) return true;
      return declaredAt(d.uri, d.range)?.nodeType === NODE.Class;
    };

    /**
     * The class of the repo an expression's value is, as pyright's type evaluator infers its type:
     * a type variable, such as the Self pyright gives `self` and `cls`, as the class it stands for
     * (its bound); then exactly one class, an instance of it or the class itself, whose declaration is
     * one class node of the repo. Null for anything else: a union, a module, an unknown type, a type
     * variable that stands for no single class, or a class outside the repo.
     */
    const valueClass = (expression: ParseNode): ClassNode | null => {
      const evaluator = program.evaluator;
      const type = evaluator?.getType(expression);
      if (type === undefined) return null;
      const concrete = evaluator.makeTopLevelTypeVarsConcrete(type);
      if (!isClass(concrete)) return null;
      const declaration = concrete.shared.declaration as { uri: Uri; range: Range } | undefined;
      if (declaration === undefined) return null;
      // A class declared in a stub pyright has read is the class of its source, when it has one.
      if (declaration.uri.getFilePath().endsWith(STUB_EXTENSION) && program.getParseResults(declaration.uri) !== undefined) {
        return classDeclared(definitionsAt(declaration.uri, declaration.range.start))?.index ?? null;
      }
      return classDeclared([declaration])?.index ?? null;
    };

    /** A declaration as "go to definition" gives it: one in a stub pyright has read gives way to its source, when it has one. */
    const sourcesOf = (decl: { uri: Uri; range: Range }): { uri: Uri; range: Range }[] =>
      decl.uri.getFilePath().endsWith(STUB_EXTENSION) && program.getParseResults(decl.uri) !== undefined ? definitionsAt(decl.uri, decl.range.start) : [decl];

    /**
     * The one node a function's declarations are as a named symbol: exactly one declaration, in the
     * repo, of a def held by classes alone up to its file's top, that is a node of the graph. A nested
     * function or a lambda (nestedInFunction) is none, as is anything that is not a function.
     */
    const namedFunctionNode = (decls: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return UNRESOLVED;
      const declared = declaredAt(decls[0]!.uri, decls[0]!.range);
      if (declared === null || declared.nodeType !== NODE.Function || nestedInFunction(declared)) return UNRESOLVED;
      const indexes = nodesOf(decls[0]!.uri, decls[0]!.range);
      return indexes.length === 1 ? { nodes: [indexes[0]!] } : UNRESOLVED;
    };

    /**
     * The named symbol the call being answered is written in (enclosingNamedDef), by its node; null
     * when it is written in none. answerOf sets it before each call is answered, for usedNode.
     */
    let callOwner: number | null = null;

    /**
     * The node a call proven to run one def or lambda of the repo is a use of (CODE_GRAPH.md,
     * "Granularity"): the def's own node when it is a named symbol; else the named symbol around it
     * (enclosingNamedDef), since a nested function reaches other code only through it. Null when
     * there is none, or when it is the named symbol the call itself is written in (callOwner): a
     * function's call of its own local helper is no edge.
     */
    const usedNode = (d: Def): number | null => {
      const named = nestedInFunction(d.def) ? enclosingNamedDef(d.def) : d.def;
      if (named === null || named.nodeType !== NODE.Function) return null;
      const uri = uriOf(d.file);
      const node = nodeNamed(uri, named.d.name as ParseNode, program.getParseResults(uri)!.tokenizerOutput.lines);
      return node === null || (named !== d.def && node === callOwner) ? null : node;
    };

    /**
     * The one node a function's declarations are: exactly one declaration, in the repo, of a def,
     * as the node a call of it is a use of (usedNode): a named symbol's own node, or the named symbol
     * around a nested def. Anything that is not a def is none.
     */
    const functionNode = (decls: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return UNRESOLVED;
      const declared = declaredAt(decls[0]!.uri, decls[0]!.range);
      if (declared === null || declared.nodeType !== NODE.Function) return UNRESOLVED;
      if (!nestedInFunction(declared)) return namedFunctionNode(decls);
      const node = usedNode({ file: rel(decls[0]!.uri), def: declared });
      return node === null ? UNRESOLVED : { nodes: [node] };
    };

    /** How many aliases, `f = g` then `h = f`, the bindings of a called value are followed through before it stays unresolved. */
    const MAX_ALIAS_STEPS = 4;

    /**
     * The value a declaration binds when it is a plain assignment of a single target, `x = <expr>`,
     * `self.x = <expr>` or `x: T = <expr>`, whose right-hand side is a name or a member access; null
     * for any other declaration: a parameter, a `for` or `with` target, an unpacking, an augmented
     * assignment, a declaration with no value, or a value of another shape. A variable declaration's
     * range is its target's name, the member's name for `self.x` (pyright's binder).
     */
    const aliasedValue = (uri: Uri, range: Range): ParseNode | null => {
      const value = assignedValue(uri, range);
      return value !== null && (value.nodeType === NODE.Name || value.nodeType === NODE.MemberAccess) ? value : null;
    };
    /** The name written exactly where a declaration's range starts, or null. */
    const nameAt = (uri: Uri, range: Range): ParseNode | null => {
      const parsed = program.getParseResults(uri);
      if (parsed === undefined) return null;
      const at = convertPositionToOffset(range.start, parsed.tokenizerOutput.lines);
      const name = at === undefined ? undefined : (findNodeByOffset(parsed.parserOutput.parseTree, at) as ParseNode | undefined);
      return name === undefined || name.nodeType !== NODE.Name || name.start !== at ? null : name;
    };
    /** The right-hand side of a plain assignment of a single target, `x = <expr>`, `self.x = <expr>` or `x: T = <expr>`, whose target's name a declaration's range starts at; null for any other declaration. */
    const assignedValue = (uri: Uri, range: Range): ParseNode | null => {
      const name = nameAt(uri, range);
      if (name === null) return null;
      let target: ParseNode = name;
      if (target.parent?.nodeType === NODE.MemberAccess && target.parent.d.member === target) target = target.parent;
      if (target.parent?.nodeType === FIXTURE_NODE.TypeAnnotation && target.parent.d.valueExpr === target) target = target.parent;
      const assignment = target.parent;
      if (assignment?.nodeType !== FIXTURE_NODE.Assignment || assignment.d.leftExpr !== target) return null;
      return assignment.d.rightExpr as ParseNode;
    };

    /**
     * Every binding of a called value the syntax shows, read without pyright's judgement of which
     * code is reachable (CODE_GRAPH.md, "A called value resolves by its type"), as declarations at the
     * name each binds, which boundBy then follows or refuses. `complete` is false when a binding is one
     * no declaration stands for: a `global` or `nonlocal` statement naming it, a lambda's parameter or
     * a comprehension's target, or a scope that cannot be read.
     */
    type Bindings = { decls: { uri: Uri; range: Range }[]; complete: boolean };
    /** A declaration by its file and where it starts, so a binding the syntax shows and the declaration pyright gives for it are one. */
    const declKey = (d: { uri: Uri; range: Range }): string => `${d.uri.getFilePath()}:${d.range.start.line}:${d.range.start.character}`;
    const NO_BINDINGS: Bindings = { decls: [], complete: true };
    const INCOMPLETE: Bindings = { decls: [], complete: false };
    const joined = (each: readonly Bindings[]): Bindings => ({ decls: each.flatMap((b) => b.decls), complete: each.every((b) => b.complete) });
    const declOf = (uri: Uri, name: ParseNode): { uri: Uri; range: Range } => ({ uri, range: rangeOf(name, program.getParseResults(uri)!.tokenizerOutput.lines) });
    /** The scope a node is written in: the nearest def, class, lambda, comprehension or module that holds it. */
    const scopeOf = (n: ParseNode): ParseNode | undefined => {
      let up = n.parent;
      while (up !== undefined && up.nodeType !== NODE.Function && up.nodeType !== NODE.Class && up.nodeType !== NODE.Lambda && up.nodeType !== NODE.Comprehension && up.nodeType !== NODE.Module) up = up.parent;
      return up;
    };
    /** The names `global` and `nonlocal` statements anywhere under a scope name, nested defs included; read once per scope. */
    const declaredOutside = new Map<ParseNode, Set<string>>();
    const namesDeclaredOutside = (scope: ParseNode): ReadonlySet<string> => {
      const known = declaredOutside.get(scope);
      if (known !== undefined) return known;
      const names = new Set<string>();
      const visit = (n: ParseNode): void => {
        if (n.nodeType === NODE.Global || n.nodeType === NODE.Nonlocal) for (const t of n.d.targets as ParseNode[]) names.add(t.d.value as string);
        for (const child of childrenOf(n)) visit(child);
      };
      visit(scope);
      declaredOutside.set(scope, names);
      return names;
    };
    /** Whether a scope's own body, not a def or class nested in it, holds a `global` (or `nonlocal`) statement naming `name`. */
    const declaresOwn = (scope: ParseNode, name: string, kind: number): boolean => {
      const visit = (n: ParseNode): boolean => {
        if (n !== scope && (n.nodeType === NODE.Function || n.nodeType === NODE.Class || n.nodeType === NODE.Lambda)) return false;
        if (n.nodeType === kind && (n.d.targets as ParseNode[]).some((t) => t.d.value === name)) return true;
        return childrenOf(n).some(visit);
      };
      return visit(scope);
    };
    /** Whether a lambda's parameters or a comprehension's targets bind `name`. */
    const bindsInline = (scope: ParseNode, name: string): boolean => {
      if (scope.nodeType === NODE.Lambda) return (scope.d.params as ParseNode[]).some((p) => p.d.name?.d.value === name);
      const targets = (n: ParseNode): boolean => (n.nodeType === NODE.Name ? n.d.value === name : childrenOf(n).some(targets));
      return (scope.d.forIfNodes as ParseNode[]).some((f) => f.nodeType === NODE.ComprehensionFor && targets(f.d.targetExpr as ParseNode));
    };

    /**
     * Every binding of `name` in a def's, class's or module's scope, at any nesting of if, try, with,
     * for, while or match in it but not in a def or class nested in it (scopeBindingNames), a
     * parameter of the def included; for a class, every binding of the attribute in its methods too
     * (attributeWrites). One import that is the name's only binding there is left to pyright, which
     * follows it; an import beside other bindings is a binding boundBy refuses.
     */
    const scopeNameBindings = (uri: Uri, scope: ParseNode, name: string): Bindings => {
      if (scope.nodeType === NODE.Lambda || scope.nodeType === NODE.Comprehension) return INCOMPLETE;
      if (namesDeclaredOutside(scope).has(name)) return INCOMPLETE;
      const entries = scopeBindingNames(scope).filter((e) => e.name.d.value === name);
      const imported = entries.length === 1 && (entries[0]!.node?.nodeType === FIXTURE_NODE.ImportAs || entries[0]!.node?.nodeType === FIXTURE_NODE.ImportFromAs);
      const own: Bindings = { decls: imported ? [] : entries.map((e) => declOf(uri, e.name)), complete: true };
      return scope.nodeType === NODE.Class ? joined([own, attributeWrites(uri, scope, name)]) : own;
    };

    /**
     * Each binding of `self.<name>` in a class's methods, `self` being each method's first
     * parameter: an assignment, annotated or augmented, a for or with target, an unpacking, a `del`,
     * in the method or in a def or lambda nested in it, as declarations at the attribute's name.
     */
    const attributeWrites = (uri: Uri, cls: ParseNode, name: string): Bindings => ({
      decls: selfWrites(cls)
        .filter((member) => member.d.value === name)
        .map((member) => declOf(uri, member)),
      complete: true,
    });
    /** The attribute name of each `self.<name>` binding in a class's methods, as attributeWrites reads them; read once per class. */
    const selfWritesOf = new Map<ParseNode, ParseNode[]>();
    const selfWrites = (cls: ParseNode): ParseNode[] => {
      const known = selfWritesOf.get(cls);
      if (known !== undefined) return known;
      const methods: ParseNode[] = [];
      const collect = (n: ParseNode): void => {
        if (n.nodeType === NODE.Function) methods.push(n);
        else if (n.nodeType !== NODE.Class && n.nodeType !== NODE.Lambda) for (const child of childrenOf(n)) collect(child);
      };
      for (const statement of cls.d.suite.d.statements as ParseNode[]) collect(statement);
      const members: ParseNode[] = [];
      for (const method of methods) {
        const self = (method.d.params as ParseNode[])[0]?.d.name?.d.value as string | undefined;
        if (self === undefined) continue;
        const visit = (n: ParseNode): void => {
          if (n.nodeType === NODE.MemberAccess && n.d.leftExpr.nodeType === NODE.Name && n.d.leftExpr.d.value === self && writtenTo(n)) members.push(n.d.member as ParseNode);
          for (const child of childrenOf(n)) visit(child);
        };
        visit(method);
      }
      selfWritesOf.set(cls, members);
      return members;
    };
    /** The attribute names a class's methods bind on `self` (selfWrites). */
    const selfBound = (cls: ParseNode): string[] => selfWrites(cls).map((member) => member.d.value as string);
    /** Whether an expression is written to as a binding target: of an assignment, annotated or augmented, a for or with target, a `del`, at any depth of an unpacking. A bare annotation binds nothing. */
    const writtenTo = (e: ParseNode): boolean => {
      let t = e;
      while (t.parent !== undefined && (t.parent.nodeType === FIXTURE_NODE.Tuple || t.parent.nodeType === FIXTURE_NODE.List || t.parent.nodeType === FIXTURE_NODE.Unpack)) t = t.parent;
      if (t.parent?.nodeType === FIXTURE_NODE.TypeAnnotation && t.parent.d.valueExpr === t) t = t.parent;
      const p = t.parent;
      if (p === undefined) return false;
      switch (p.nodeType) {
        case FIXTURE_NODE.Assignment:
        case FIXTURE_NODE.AugmentedAssignment:
          return p.d.leftExpr === t;
        case FIXTURE_NODE.For:
        case NODE.ComprehensionFor:
          return p.d.targetExpr === t;
        case FIXTURE_NODE.WithItem:
          return p.d.target === t;
        case FIXTURE_NODE.Del:
          return (p.d.targets as ParseNode[]).includes(t);
      }
      return false;
    };

    /**
     * The bindings of the scope a declaration pyright gave lives in: a def's or class's own name in the
     * scope around it; `self.x` in its method's class (the class body and its methods); any other
     * name in its own scope.
     */
    const declScopeBindings = (d: { uri: Uri; range: Range }): Bindings => {
      const name = nameAt(d.uri, d.range);
      if (name === null) return NO_BINDINGS;
      const owner = name.parent;
      if (owner !== undefined && (owner.nodeType === NODE.Function || owner.nodeType === NODE.Class) && owner.d.name === name) {
        const scope = scopeOf(owner);
        return scope === undefined ? INCOMPLETE : scopeNameBindings(d.uri, scope, name.d.value as string);
      }
      if (owner?.nodeType === NODE.MemberAccess && owner.d.member === name) {
        let method = scopeOf(owner);
        while (method !== undefined && method.nodeType === NODE.Lambda) method = scopeOf(method);
        const cls = method?.nodeType === NODE.Function ? scopeOf(method) : undefined;
        return cls?.nodeType === NODE.Class ? scopeNameBindings(d.uri, cls, name.d.value as string) : INCOMPLETE;
      }
      const scope = scopeOf(name);
      return scope === undefined ? INCOMPLETE : scopeNameBindings(d.uri, scope, name.d.value as string);
    };

    /**
     * The bindings of the scope a name written at a use is looked up in, by Python's scoping: its own
     * scope, then each def around it and the module, a class's body only for a use written directly
     * in it; `global` sends it to the module, and `nonlocal` or a lambda's or comprehension's own
     * binding of it is one no declaration stands for. A name no scope binds has no bindings here.
     */
    const useScopeBindings = (uri: Uri, use: ParseNode): Bindings => {
      const name = use.d.value as string;
      let scope = scopeOf(use);
      while (scope !== undefined) {
        if (scope.nodeType === NODE.Lambda || scope.nodeType === NODE.Comprehension) {
          if (bindsInline(scope, name)) return INCOMPLETE;
        } else {
          if (declaresOwn(scope, name, NODE.Nonlocal)) return INCOMPLETE;
          if (declaresOwn(scope, name, NODE.Global)) {
            let module: ParseNode | undefined = scope;
            while (module !== undefined && module.nodeType !== NODE.Module) module = module.parent;
            return module === undefined ? INCOMPLETE : scopeNameBindings(uri, module, name);
          }
          if (scopeBindingNames(scope).some((e) => e.name.d.value === name)) return scopeNameBindings(uri, scope, name);
          if (scope.nodeType === NODE.Module) return NO_BINDINGS;
        }
        // A class's body is a scope only for what is written directly in it.
        let up = scopeOf(scope);
        while (up !== undefined && up.nodeType === NODE.Class) up = scopeOf(up);
        scope = up;
      }
      return NO_BINDINGS;
    };

    /** The bindings of a called value or an alias step: of each scope pyright's declarations live in, and, for a name, of the scope its use is looked up in. */
    const syntaxBindings = (decls: readonly { uri: Uri; range: Range }[], use: { uri: Uri; node: ParseNode } | null): Bindings => {
      const each = decls.filter((d) => inRepo(d.uri)).map(declScopeBindings);
      if (use !== null && use.node.nodeType === NODE.Name && inRepo(use.uri)) each.push(useScopeBindings(use.uri, use.node));
      return joined(each);
    };

    /** Whether a declaration binds a plain name of its module's own scope, `K = ...` at the top of a file, not an attribute or a name of a def or class. */
    const moduleLevelName = (d: { uri: Uri; range: Range }): boolean => {
      const name = nameAt(d.uri, d.range);
      if (name === null || (name.parent?.nodeType === NODE.MemberAccess && name.parent.d.member === name)) return false;
      return scopeOf(name)?.nodeType === NODE.Module;
    };
    /**
     * Whether an expression names what it calls as only a class's own name can: an attribute of a
     * module, `m.C` (pyright's type of `m` is a module), or a name whose one binding in the scope
     * Python looks it up in, reachable or not (onlyBinding), is a class statement, an import, or an
     * assignment at module level, a variable the called-value rule proves bound to the class; or a
     * name whose several bindings there all lead to the same class (bindingsAgreeOnClass). A name
     * bound there also another way, such as `cls = self.runner_class` beside `from .testing import
     * Runner as cls`, a parameter or a local variable, and an attribute of anything else, an instance,
     * a class, `self` or `cls`, is a place a subclass or a caller may bind another class.
     */
    const writtenAsClass = (uri: Uri, e: ParseNode): boolean => {
      if (e.nodeType === NODE.Name) {
        const binding = onlyBinding(e);
        if (binding === null) return bindingsAgreeOnClass(uri, lookedUpBindings(e) ?? []);
        if (binding.nodeType === NODE.Class || binding.nodeType === FIXTURE_NODE.ImportAs || binding.nodeType === FIXTURE_NODE.ImportFromAs) return true;
        return binding.nodeType === FIXTURE_NODE.Assignment && scopeOf(binding)?.nodeType === NODE.Module;
      }
      if (e.nodeType !== NODE.MemberAccess) return false;
      const type = program.evaluator?.getType(e.d.leftExpr as ParseNode);
      return type !== undefined && isModule(type);
    };
    /**
     * Whether a called name pyright's definition names as a class of the repo has a binding pyright
     * did not give: of every binding the syntax shows in the scopes its declarations live in and the
     * scope the name is looked up in, reachable or not (syntaxBindings), one that is none of
     * pyright's declarations, or one no declaration stands for. An import beside other bindings is
     * always such a binding, since pyright gives the class the import brings in; it is no unseen one
     * when every binding read is a class statement or an import and all lead to the same class
     * (bindingsAgreeOnClass).
     */
    const boundUnseen = (file: string, name: ParseNode, decls: readonly { uri: Uri; range: Range }[]): boolean => {
      if (!decls.some((d) => inRepo(d.uri) && declaredAt(d.uri, d.range)?.nodeType === NODE.Class)) return false;
      const use = { uri: uriOf(file), node: name };
      const read = syntaxBindings(decls, use);
      const given = new Set(decls.map(declKey));
      if (read.complete && read.decls.every((d) => given.has(declKey(d)))) return false;
      if (!read.complete || !read.decls.every((d) => classOrImportBinding(d.uri, d.range))) return true;
      const bound = boundFunction(decls, MAX_ALIAS_STEPS, use);
      return bound?.kind !== "class";
    };
    /** Whether a declaration is the name a class statement or an import binds: `class C`, `from m import C`, `from m import X as C`, `import m as C`. */
    const classOrImportBinding = (uri: Uri, range: Range): boolean => declaredAt(uri, range)?.nodeType === NODE.Class || importBinding(uri, range);
    /** Whether a declaration is the name an import binds: `from m import C`, `from m import X as C`, `import m as C`. */
    const importBinding = (uri: Uri, range: Range): boolean => {
      const name = nameAt(uri, range);
      const statement = name?.parent;
      if (statement?.nodeType === FIXTURE_NODE.ImportFromAs) return (statement.d.alias ?? statement.d.name) === name;
      return statement?.nodeType === FIXTURE_NODE.ImportAs && statement.d.alias === name;
    };
    /**
     * Whether several bindings of a name in one scope (lookedUpBindings) all lead to the same class:
     * each a class statement or an import (classOrImportBinding), and every one leading, by pyright's
     * definition followed as the called-value rule follows aliases (boundFunction), to one class of
     * the repo, through a binding a call may write as the class's own name (Bound's `written`), as
     * `from .console import Console` under `if TYPE_CHECKING:` and again under `if __name__ ==
     * "__main__":`. Two imports of different classes, as under `try:` and `except ImportError:`,
     * do not.
     */
    const bindingsAgreeOnClass = (uri: Uri, entries: readonly { name: ParseNode }[]): boolean => {
      if (entries.length < 2) return false;
      const decls = entries.map((e) => declOf(uri, e.name));
      if (!decls.every((d) => classOrImportBinding(d.uri, d.range))) return false;
      const bound = boundFunction(decls, MAX_ALIAS_STEPS, null);
      return bound?.kind === "class" && bound.written;
    };
    /**
     * Where every binding of a called value leads: each declaration pyright's definition provider
     * names, and every binding the syntax shows in the scopes they live in and the scope the use is
     * looked up in (syntaxBindings), reachable or not. A declaration of a function that functionNode
     * takes is that function node; a declaration of a class is that class; a declaration outside the
     * repo is external; a plain alias (aliasedValue) leads where the definition of its right-hand side
     * leads, each step proven the same way, for at most `steps` aliases. Null when any binding is of
     * another shape, one no declaration stands for, or the bindings lead to different places. A
     * function binding carries, per declaration, the alias step that reached the function: a member
     * access `recv.m` as its receiver and that step's declarations, null for a plain name, and
     * "declared" for a declaration that is the function itself.
     */
    const boundFunction = (given: readonly { uri: Uri; range: Range }[], steps: number, use: { uri: Uri; node: ParseNode } | null, following: ReadonlySet<string> = new Set()): Bound | null => {
      const read = syntaxBindings(given, use);
      if (!read.complete) return null;
      // An import being followed, met again, gives only what the other bindings give: it adds nothing.
      const seen = new Set<string>(following);
      const decls = [...given, ...read.decls].filter((d) => {
        const key = declKey(d);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      let found: Bound | null = null;
      for (const d of decls) {
        const bound = boundBy(d, steps, following);
        found = bound === null ? null : found === null ? bound : sameBound(found, bound);
        if (found === null) return null;
      }
      return found;
    };
    /** Two bindings of one called value as one: the same function, with both its alias steps; the same class; or both external. Null when they differ. */
    const sameBound = (a: Bound, b: Bound): Bound | null => {
      if (a.kind === "function") return b.kind === "function" && a.node === b.node ? { kind: "function", node: a.node, reachedBy: [...a.reachedBy, ...b.reachedBy], byValue: a.byValue && b.byValue } : null;
      if (a.kind === "class") return b.kind === "class" && a.key === b.key ? { ...a, written: a.written && b.written } : null;
      return b.kind === "external" ? a : null;
    };
    const boundBy = (d: { uri: Uri; range: Range }, steps: number, following: ReadonlySet<string>): Bound | null => {
      if (!inRepo(d.uri)) return { kind: "external" };
      const declared = declaredAt(d.uri, d.range);
      if (declared?.nodeType === NODE.Class) return { kind: "class", key: `${d.uri.getFilePath()}:${declared.start}`, decl: d, written: true };
      if (declared !== null) {
        const fn = functionNode([d]);
        return "nodes" in fn ? { kind: "function", node: fn.nodes[0]!, reachedBy: ["declared"], byValue: false } : null;
      }
      // A variable bound to a call proven to give one def or lambda of the repo (valueDef) holds it.
      const assigned = assignedValue(d.uri, d.range);
      if (assigned?.nodeType === NODE.Call) {
        const owner = scopeOf(assigned);
        const held = owner === undefined ? null : valueDef({ file: rel(d.uri), def: owner }, assigned, decoratorFacts);
        const node = held === null ? null : usedNode(held);
        return node === null ? null : { kind: "function", node, reachedBy: ["declared"], byValue: true };
      }
      if (steps === 0) return null;
      // An import leads where pyright's definition of the name it binds leads; only a class is taken so.
      if (importBinding(d.uri, d.range)) {
        const bound = boundFunction(definitionsAt(d.uri, d.range.start), steps - 1, null, new Set([...following, declKey(d)]));
        return bound?.kind === "class" ? bound : null;
      }
      const value = aliasedValue(d.uri, d.range);
      const at = value === null ? null : lastNameAt(value);
      if (at === null) return null;
      const position = convertOffsetToPosition(at, program.getParseResults(d.uri)!.tokenizerOutput.lines);
      const stepDecls = definitionsAt(d.uri, position);
      const bound = boundFunction(stepDecls, steps - 1, { uri: d.uri, node: value! });
      if (bound?.kind === "class") return { ...bound, written: bound.written && moduleLevelName(d) && writtenAsClass(d.uri, value!) };
      if (bound?.kind !== "function") return bound;
      // The step that reached the function itself is this one: a member access is its receiver here.
      const here: AliasStep | null = value!.nodeType === NODE.MemberAccess ? { uri: d.uri, receiver: value!.d.leftExpr as ParseNode, decls: stepDecls } : null;
      return { ...bound, reachedBy: bound.reachedBy.map((by) => (by === "declared" ? here : by)) };
    };

    /**
     * The names each class of the repo binds as an attribute: every binding of its own body, as
     * scopeBindingNames reads a scope, and every `self.<name>` its methods bind (attributeWrites).
     * Read once, on the first call that needs it.
     */
    let repoClassBindings: Map<ClassNode, Set<string>> | null = null;
    const classBindingsOfRepo = (): ReadonlyMap<ClassNode, ReadonlySet<string>> => {
      if (repoClassBindings !== null) return repoClassBindings;
      const bindings = new Map<ClassNode, Set<string>>();
      const nameOf = (target: ParseNode): string | null => {
        const named = target.nodeType === FIXTURE_NODE.TypeAnnotation ? (target.d.valueExpr as ParseNode) : target;
        return named.nodeType === NODE.Name ? (named.d.value as string) : null;
      };
      for (const file of input.files.keys()) {
        const uri = uriOf(file);
        const parsed = program.getParseResults(uri);
        if (parsed === undefined) continue;
        const lines = parsed.tokenizerOutput.lines;
        const visit = (n: ParseNode): void => {
          const own = n.nodeType === NODE.Class ? nodeNamed(uri, n.d.name as ParseNode, lines) : null;
          if (own !== null) {
            const names = new Set<string>();
            for (const { name } of scopeBindingNames(n)) names.add(name.d.value as string);
            // A bare annotation binds nothing at run time, but it names a class attribute as before.
            for (const statement of n.d.suite.d.statements as ParseNode[]) {
              if (statement.nodeType !== FIXTURE_NODE.StatementList) continue;
              for (const simple of statement.d.statements as ParseNode[]) {
                const named = simple.nodeType === FIXTURE_NODE.TypeAnnotation ? nameOf(simple) : null;
                if (named !== null) names.add(named);
              }
            }
            for (const name of selfBound(n)) names.add(name);
            bindings.set(own, names);
          }
          for (const child of childrenOf(n)) visit(child);
        };
        visit(parsed.parserOutput.parseTree as ParseNode);
      }
      repoClassBindings = bindings;
      return bindings;
    };

    /** Each class's method resolution order, of the bases classesOfRepo reads (repoClassBases); null when one cannot be built. */
    const repoOrders = new Map<ClassNode | string, (ClassNode | string)[] | null>();
    const orderOf = (cls: ClassNode): (ClassNode | string)[] | null => {
      classesOfRepo();
      // A class outside the repo stands for itself alone: what its own bases bind, it is asked for (outsideBinds).
      return linearization<ClassNode | string>(cls, (key) => (typeof key === "string" ? [] : (repoClassBases.get(key) ?? null)), repoOrders);
    };
    /** Whether a class outside the repo has an attribute `name`, from itself or a base other than `object`, which every order ends in; true when pyright gives no class for it. */
    const outsideBinds = (key: string, name: string): boolean => {
      const type = outsideClasses.get(key);
      if (type === null || type === undefined) return true;
      const member = lookUpClassMember(type, name);
      return member !== undefined && !(isClass(member.classType) && ClassType.isBuiltIn(member.classType, "object"));
    };

    /**
     * Whether an instance of a class of the repo strictly below `start`, at any depth, may find
     * another `name` than `start` gives: for some such class S, a class that comes before `start` in
     * S's method resolution order binds `name` (classBindingsOfRepo, outsideBinds). Those are the
     * classes below `start` on the way to S, and a sibling such as `Mixin` in `class S(Mixin, Start)`.
     * True when S's order cannot be built: no proof, no edge.
     */
    const boundBelow = (start: ClassNode, name: string): boolean => {
      if (nameMangled(name)) return false;
      const children = classChildrenOfRepo();
      const seen = new Set<ClassNode>([start]);
      const queue = [...(children.get(start) ?? [])];
      while (queue.length > 0) {
        const cls = queue.shift()!;
        if (seen.has(cls)) continue;
        seen.add(cls);
        const order = orderOf(cls);
        const at = order === null ? -1 : order.indexOf(start);
        if (at === -1) return true;
        const before = order!.slice(0, at);
        if (before.some((c) => (typeof c === "string" ? outsideBinds(c, name) : classBindingsOfRepo().get(c)?.has(name)))) return true;
        queue.push(...(children.get(cls) ?? []));
      }
      return false;
    };

    /** The class of the repo whose body or method holds a declaration, the nearest one up from it; null for none. */
    const ownerClass = (d: { uri: Uri; range: Range }): ClassNode | null => {
      const parsed = program.getParseResults(d.uri);
      const at = parsed === undefined ? undefined : convertPositionToOffset(d.range.start, parsed.tokenizerOutput.lines);
      let n = at === undefined ? undefined : (findNodeByOffset(parsed!.parserOutput.parseTree, at) as ParseNode | undefined);
      while (n !== undefined && n.nodeType !== NODE.Class) n = n.parent;
      return n === undefined ? null : nodeNamed(d.uri, n.d.name as ParseNode, parsed!.tokenizerOutput.lines);
    };

    /**
     * Whether a called attribute `recv.attr` may hold another value than the one its bindings give:
     * an instance of a class of the repo below the receiver's class, the class pyright gives as the
     * type of `recv`, else each class that holds a declaration of `attr`, may find another `attr`
     * through its method resolution order (boundBelow). Never for a receiver whose declaration is a
     * class or for `super()`, which pick no subclass.
     */
    const reboundBelow = (file: string, callee: ParseNode, decls: readonly { uri: Uri; range: Range }[]): boolean => {
      if (callee.nodeType !== NODE.MemberAccess) return false;
      const receiver = callee.d.leftExpr as ParseNode;
      if (receiver.nodeType === NODE.Call && receiver.d.leftExpr.nodeType === NODE.Name && receiver.d.leftExpr.d.value === "super") return false;
      const at = lastNameAt(receiver);
      if (at !== null && declarationsAt(file, at, "definition").some(isClassDeclaration)) return false;
      const name = callee.d.member.d.value as string;
      const start = valueClass(receiver);
      const starts = start !== null ? [start] : decls.filter((d) => inRepo(d.uri)).map(ownerClass);
      return starts.some((cls) => cls !== null && boundBelow(cls, name));
    };

    /** Whether pyright's lookup skips instance attributes: Python looks a special method such as `__call__` up on the class. */
    const SKIP_INSTANCE_MEMBERS = 16;

    /**
     * The modules whose classes are the language's own kinds of callable: `builtins` (`type`, the
     * function class) and `types` (`FunctionType`, `MethodType`, `BuiltinFunctionType` and the
     * descriptor types). The `__call__` such a class gives runs whatever callable the value holds.
     */
    const CALLABLE_KIND_MODULES: ReadonlySet<string> = new Set(["builtins", "types"]);

    /**
     * Whether the class that gives a called instance its `__call__` is one any callable satisfies, so
     * the value holds whatever was passed: a class of the language's own callable kinds
     * (CALLABLE_KIND_MODULES), or a Protocol class (PEP 544), which any object with a matching
     * `__call__` satisfies, wherever it is declared.
     */
    const anyCallableSatisfies = (owner: { shared: { moduleName: string } }): boolean =>
      ClassType.isProtocolClass(owner) || CALLABLE_KIND_MODULES.has(owner.shared.moduleName);

    /** A function node reached by a called value's bindings, with the may edges each alias step `recv.m` gets there, as the direct call `recv.m()` gets them (overridesOf). */
    const boundAnswer = (bound: Extract<Bound, { kind: "function" }>): ToolAnswer => {
      const may = new Set<number>();
      for (const step of bound.reachedBy) {
        if (step === null || step === "declared") continue;
        for (const node of overridesOf(rel(step.uri), step.receiver, step.decls, bound.node)) may.add(node);
      }
      return may.size === 0 ? { nodes: [bound.node] } : { nodes: [bound.node], may: [...may], rule: OVERRIDE_RULE };
    };

    /**
     * The answer for a call whose callee is a value, from the type pyright's evaluator gives the
     * callee where the call is, as it narrows it there, and from the callee's bindings (CODE_GRAPH.md,
     * "A called value resolves by its type"): one function or bound method, the function's node; an
     * instance, the `__call__` its class gives through its method resolution order; a class object,
     * what a direct call of the class gets; external when every declaration the type gives is outside
     * the repo. Unresolved for anything else: a union, Unknown or Any, an overloaded function in the
     * repo, a declaration that is no node. pyright compares functions by signature, so two functions
     * of one signature may come back as one type, and a declared type such as `type[Base]` stands for
     * any subclass: a function or a class is the answer only when every one of the callee's
     * bindings, the declarations the definition provider gives and every binding the syntax shows
     * in their scopes, reachable or not (syntaxBindings), leads through plain aliases to that same
     * function or class (boundFunction). A class leads outside the repo only as external. Any called
     * attribute `recv.attr` the rule answers stays unresolved when a class before the receiver's class
     * in the method resolution order of a class below it binds `attr` (reboundBelow). A function
     * reached by an alias whose last step is `recv.m` gets the may edges the direct call `recv.m()`
     * gets there (overridesOf).
     *
     * External needs the same proof as a must edge. An instance or an overloaded function whose
     * bindings lead through plain aliases to one function of the repo is that function, as an alias
     * of a function a library decorator wrapped in an instance of its own class: never external. A
     * type outside the repo is external only when pyright gave every binding the syntax shows, and an
     * instance only when no binding builds it by a call passed a value not proven outside the repo
     * (builtFromRepoCallable). An instance whose `__call__` comes from a class any callable satisfies
     * (anyCallableSatisfies), such as a value typed `type`, `types.FunctionType` or a Protocol, stays
     * unresolved: neither outside the repo nor the Protocol's own `__call__` is proven.
     */
    const calledValue = (file: string, callee: ParseNode, decls: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      const answer = calledValueByType(file, callee, decls);
      if (answer === UNRESOLVED || callee.nodeType !== NODE.MemberAccess) return answer;
      return reboundBelow(file, callee, decls) ? UNRESOLVED : answer;
    };
    /** calledValue's answer from the callee's type and bindings, before a class below may rebind a called attribute. */
    const calledValueByType = (file: string, callee: ParseNode, decls: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      const type = program.evaluator?.getType(callee);
      if (type === undefined || isAnyOrUnknown(type)) return UNRESOLVED;
      const use = { uri: uriOf(file), node: callee };
      const declarationsOf = (decls: readonly ({ uri: Uri; range: Range } | undefined)[]): { uri: Uri; range: Range }[] | null =>
        decls.length > 0 && decls.every((d) => d !== undefined) ? decls.flatMap((d) => sourcesOf(d!)) : null;
      const outside = (decls: readonly { uri: Uri; range: Range }[] | null): boolean => decls !== null && decls.length > 0 && decls.every((d) => !inRepo(d.uri));
      // A type outside the repo is the answer only when pyright saw every binding the syntax shows.
      const given = new Set(decls.map(declKey));
      const unseen = (): boolean => {
        const read = syntaxBindings(decls, use);
        return !read.complete || read.decls.some((d) => !given.has(declKey(d)));
      };
      if (isFunction(type)) {
        const typed = declarationsOf([type.shared.declaration]);
        if (typed === null) {
          // A lambda, or a callable type pyright writes with no def, such as `typing.cast`'s: only a value every binding is read to hold.
          const bound = type.shared.declaration === undefined ? boundFunction(decls, MAX_ALIAS_STEPS, use) : null;
          return bound?.kind === "function" && bound.byValue ? boundAnswer(bound) : UNRESOLVED;
        }
        if (outside(typed)) return unseen() ? UNRESOLVED : EXTERNAL;
        const fn = functionNode(typed);
        const bound = boundFunction(decls, MAX_ALIAS_STEPS, use);
        if (!("nodes" in fn) || bound?.kind !== "function" || bound.node !== fn.nodes[0]) return UNRESOLVED;
        return boundAnswer(bound);
      }
      if (isOverloaded(type) || isClassInstance(type)) {
        const bound = boundFunction(decls, MAX_ALIAS_STEPS, use);
        if (bound?.kind === "function") return boundAnswer(bound);
      }
      if (isOverloaded(type)) {
        const each = [...OverloadedType.getOverloads(type), ...[OverloadedType.getImplementation(type)].filter((f) => f !== undefined && isFunction(f))];
        return outside(declarationsOf(each.map((f: any) => f.shared.declaration))) && !unseen() ? EXTERNAL : UNRESOLVED;
      }
      if (isClassInstance(type)) {
        const runs = instanceCall(type);
        if (runs !== "outside") return runs;
        return unseen() || builtFromRepoCallable(decls, use) ? UNRESOLVED : EXTERNAL;
      }
      if (isInstantiableClass(type)) {
        const bound = boundFunction(decls, MAX_ALIAS_STEPS, use);
        if (bound?.kind === "external") return EXTERNAL;
        if (bound?.kind !== "class") return UNRESOLVED;
        // What `C()` gets: the class, and the `__init__` it runs when the class is proven as one class.
        const cls = answerFrom([bound.decl]);
        return bound.written && writtenAsClass(use.uri, callee) ? constructionInit(cls) : cls;
      }
      return UNRESOLVED;
    };

    /**
     * Python's attribute lookup for a called attribute `recv.attr` whose answer is one def D of the
     * repo that a class A's own body defines (methodClass): the lookup walks the method resolution
     * order (orderOf) of the receiver's class R, the class pyright's type of `recv` is (valueClass),
     * and stops at the first class that binds `attr`. The bindings of `attr` in the own body of the
     * first class before A on that walk that binds it, R included, as declarations at the names they
     * bind (scopeBindingNames: an assignment, an annotated assignment with a value, an import, a def,
     * any binding the syntax shows, reachable or not); a class outside the repo binds it as
     * outsideBinds reads it, with no declarations. Null when no class before A binds it, so D is what
     * the lookup finds, and when R is no one class of the repo, its order cannot be built or holds no
     * A: the call keeps its answer. A name Python mangles is never looked up across classes.
     */
    const nearerBindings = (callee: ParseNode, decls: readonly { uri: Uri; range: Range }[], answer: ToolAnswer): { uri: Uri; range: Range }[] | null => {
      if (!("nodes" in answer) || answer.nodes.length !== 1) return null;
      const name = callee.d.member.d.value as string;
      if (nameMangled(name)) return null;
      const owner = methodClass(decls, answer.nodes[0]!);
      const receiverClass = owner === null ? null : valueClass(callee.d.leftExpr as ParseNode);
      const order = receiverClass === null ? null : orderOf(receiverClass);
      const at = order === null ? -1 : order.indexOf(owner!);
      if (at === -1) return null;
      for (const cls of order!.slice(0, at)) {
        if (typeof cls === "string") {
          if (outsideBinds(cls, name)) return [];
          continue;
        }
        const syntax = repoClassSyntax.get(cls);
        if (syntax === undefined) return [];
        const bound = scopeBindingNames(syntax.node).filter((b) => b.name.d.value === name);
        if (bound.length > 0) return bound.map((b) => declOf(syntax.uri, b.name));
      }
      return null;
    };
    /**
     * The answer for a called attribute from the bindings Python's lookup finds before the def
     * pyright names (nearerBindings), by the called-value rule (calledValue) with those bindings as
     * the callee's declarations. pyright's type of the callee may still be the def's, as when a
     * library types a wrapper by the function it wraps, so a value every binding is read to hold
     * (valueDef, boundFunction's `byValue`) is the answer too, unless a class below the receiver's
     * class rebinds the attribute (reboundBelow). Unresolved when neither proves anything.
     */
    const lookedUp = (file: string, callee: ParseNode, bindings: readonly { uri: Uri; range: Range }[]): ToolAnswer => {
      if (bindings.length === 0) return UNRESOLVED;
      const answer = calledValue(file, callee, bindings);
      if (answer !== UNRESOLVED) return answer;
      const bound = boundFunction(bindings, MAX_ALIAS_STEPS, null);
      return bound?.kind === "function" && bound.byValue && !reboundBelow(file, callee, bindings) ? boundAnswer(bound) : UNRESOLVED;
    };
    /**
     * What a called instance of a type runs, the `__call__` its class gives through its method
     * resolution order, as a must edge: a function node of the repo (functionNode), its `@overload`
     * stubs read as the one implementation after them (heldCall); "outside" when every declaration
     * of it is outside the repo, for the caller to prove external. Unresolved when no class gives it,
     * when a class any callable satisfies gives it (anyCallableSatisfies), or for any other declaration.
     */
    const instanceCall = (type: any): ToolAnswer | "outside" => {
      const member = lookUpObjectMember(type, "__call__", SKIP_INSTANCE_MEMBERS);
      if (member === undefined || !isClass(member.classType) || anyCallableSatisfies(member.classType)) return UNRESOLVED;
      const declared = member.symbol.getDeclarations() as ({ uri: Uri; range: Range } | undefined)[];
      if (declared.length === 0 || declared.some((d) => d === undefined)) return UNRESOLVED;
      const called = declared.flatMap((d) => sourcesOf(d!));
      if (called.length > 0 && called.every((d) => !inRepo(d.uri))) return "outside";
      return functionNode(heldCall(called));
    };
    /**
     * A class's `__call__` declarations as the one function a call of its instance runs: of several,
     * the one heldDeclaration takes, the implementation that comes last after `@overload` stubs of
     * the same class body, when every binding of `__call__` the syntax shows there is one of them
     * (syntaxBindings); else the declarations as given, which functionNode refuses when they are more than one.
     */
    const heldCall = (called: { uri: Uri; range: Range }[]): { uri: Uri; range: Range }[] => {
      if (called.length <= 1) return called;
      const read = syntaxBindings(called, null);
      const held = read.complete ? heldDeclaration([...called, ...read.decls]) : null;
      return held === null ? called : [held];
    };

    /**
     * The inner call of a call whose callee is a call, `f(…)(x)` or `m.f(…)(x)`, with the inner
     * call's callee, a name or a dotted name ending in `name`; null for any other shape. `row` is the
     * call's name as the built-in parser recorded it, its callee's text on one line, and must be the
     * inner call's whole text, never cut short, so the answer is this outer call's.
     */
    const innerCallOf = (text: string, name: ParseNode, row: string): { callee: ParseNode; inner: ParseNode } | null => {
      let callee = name;
      while (callee.parent?.nodeType === NODE.MemberAccess && callee.parent.d.leftExpr === callee) callee = callee.parent;
      const inner = callee.parent;
      if (inner?.nodeType !== NODE.Call || inner.d.leftExpr !== callee) return null;
      const outer = inner.parent;
      if (outer?.nodeType !== NODE.Call || outer.d.leftExpr !== inner) return null;
      const written = oneLine(text.slice(inner.start, inner.start + inner.length));
      return written.length > CALLEE_TEXT_MAX || written !== row ? null : { callee, inner };
    };
    /**
     * The answer for a call whose callee is a call of a function, `f(…)(x)` or `m.f(…)(x)` (README.md,
     * "Calls"): Python runs what `f(…)` returned. Only when the inner callee resolves to one def G of
     * the repo (DecoratorFacts.calledDef) that is proven to return a def nested in a function, or a
     * lambda (factoryReturned): a must edge to the named symbol around it (usedNode). A step on G's
     * `self` or `cls` is looked up from the class of the instance `m` is (DecoratorFacts.receiverClass).
     * When that class is known, G must also be what Python's lookup of `f` finds on it
     * (DecoratorFacts.attributeDef), since the class may bind `f` nearer than the def pyright names.
     * Unresolved for anything else.
     */
    const calledReturned = (file: string, callee: ParseNode): ToolAnswer => {
      const receiver = decoratorFacts.receiverClass(file, callee);
      const named = decoratorFacts.calledDef(file, callee);
      const g = named !== null && receiver !== null && decoratorFacts.attributeDef(receiver, callee.d.member.d.value as string)?.def !== named.def ? null : named;
      const w = g === null ? null : factoryReturned(g, decoratorFacts, receiver);
      const node = w === null ? null : usedNode(w);
      return node === null ? UNRESOLVED : { nodes: [node] };
    };
    /**
     * A decorator line's call `@g(args)` with the named symbol around the def `g` is proven to return
     * appended as a must edge (README.md, "A call of a decorated def"): Python runs `g(args)`, then
     * its result with the decorated def, so the line runs that def too. Only for a resolved call
     * whose callee resolves to one def G of the repo (DecoratorFacts.calledDef) proven to return a
     * def nested in a function, or a lambda (factoryReturned), by usedNode, so the line written in
     * that same named symbol adds nothing; nothing is added twice.
     */
    const decoratorCallRun = (file: string, callee: ParseNode, answer: ToolAnswer): ToolAnswer => {
      const site = callee.parent;
      if (!("nodes" in answer) || site?.nodeType !== NODE.Call || site.parent?.nodeType !== FIXTURE_NODE.Decorator || site.parent.d.expr !== site) return answer;
      const run = calledReturned(file, callee);
      if (!("nodes" in run) || answer.nodes.includes(run.nodes[0]!)) return answer;
      return { ...answer, nodes: [...answer.nodes, run.nodes[0]!] };
    };

    /**
     * The answer for a call whose callee is a construction, `C(…)(x)` or `m.C(…)(x)` (README.md,
     * "Calls"): Python runs `__call__` on the new instance. Only when the inner call's callee is a
     * name or a dotted name whose definition is exactly one class C of the repo (classDeclared),
     * pyright's type of the inner call is an instance of that same class (valueClass), and nothing
     * may make the construction give another value: C gets `__new__` from `object` and its metaclass
     * gets `__call__` from `type`. The answer is then the `__call__` a called instance of C runs
     * (instanceCall), a must edge; unresolved for anything else, a `__call__` outside the repo among
     * them, since the instance holds whatever C's own `__init__` stored. `callee` and `inner` are
     * innerCallOf's.
     */
    const calledConstruction = (file: string, lines: unknown, callee: ParseNode, inner: ParseNode): ToolAnswer => {
      const cls = classDeclared(definitionsAt(uriOf(file), convertOffsetToPosition(lastNameAt(callee)!, lines)));
      if (cls === null) return UNRESOLVED;
      const type = program.evaluator?.getType(inner);
      if (type === undefined || !isClassInstance(type) || valueClass(inner) !== cls.index) return UNRESOLVED;
      const made = lookUpObjectMember(type, "__new__", SKIP_INSTANCE_MEMBERS);
      if (made === undefined || !isClass(made.classType) || !ClassType.isBuiltIn(made.classType, "object")) return UNRESOLVED;
      const meta = type.shared.effectiveMetaclass;
      const metaCall = meta !== undefined && isClass(meta) ? lookUpClassMember(meta, "__call__") : undefined;
      if (metaCall === undefined || !isClass(metaCall.classType) || !ClassType.isBuiltIn(metaCall.classType, "type")) return UNRESOLVED;
      const runs = instanceCall(type);
      return runs === "outside" ? UNRESOLVED : runs;
    };

    /**
     * Whether a binding of a called value builds it by a call that is passed a value not proven
     * outside the repo, at any call of a chained call such as `wrap(...)(f)`: a library object built
     * so may run that value, a function or class of the repo among them, when called, so it is not
     * proven outside the repo. Read from the syntax of every binding (syntaxBindings) and pyright's
     * definition of each argument (provenArgument).
     */
    const builtFromRepoCallable = (decls: readonly { uri: Uri; range: Range }[], use: { uri: Uri; node: ParseNode }): boolean => {
      const read = syntaxBindings(decls, use);
      return [...decls, ...read.decls].some((d) => {
        if (!inRepo(d.uri)) return false;
        const value = assignedValue(d.uri, d.range);
        return value !== null && value.nodeType === NODE.Call && !chainArgumentsProven(rel(d.uri), value);
      });
    };
    /** Whether every argument of a call, and of every call its callee is chained from, is written as a plain or keyword argument that provenArgument takes; a starred argument or a keyword-argument unpacking is not. */
    const chainArgumentsProven = (file: string, expression: ParseNode): boolean => {
      for (let e: ParseNode | undefined = expression; e !== undefined && (e.nodeType === NODE.Call || e.nodeType === NODE.MemberAccess); e = e.d.leftExpr as ParseNode | undefined) {
        if (e.nodeType !== NODE.Call) continue;
        for (const arg of e.d.args as ParseNode[]) {
          if (arg.d.argCategory !== SIMPLE_ARGUMENT || !provenArgument(file, arg.d.valueExpr as ParseNode)) return false;
        }
      }
      return true;
    };
    /**
     * Whether an argument is proven outside the repo or a literal: a number, a string with no
     * expression in it, or a constant such as `None`; a name whose declarations pyright's definition
     * gives are all outside the repo, with no binding the syntax shows that pyright did not give
     * (syntaxBindings); an attribute `a.b` of such a receiver whose declarations are all outside the
     * repo. Anything else, a parameter, a name of the repo, a call or a lambda among them, is not.
     */
    const provenArgument = (file: string, e: ParseNode): boolean => {
      if (e.nodeType === NODE.Number || e.nodeType === NODE.Constant) return true;
      if (e.nodeType === NODE.StringList) return (e.d.strings as ParseNode[]).every((part) => part.nodeType === FIXTURE_NODE.String);
      if (e.nodeType === NODE.MemberAccess && !provenArgument(file, e.d.leftExpr as ParseNode)) return false;
      if (e.nodeType !== NODE.Name && e.nodeType !== NODE.MemberAccess) return false;
      const defined = declarationsAt(file, lastNameAt(e)!, "definition");
      if (defined.length === 0 || defined.some((d) => inRepo(d.uri))) return false;
      if (e.nodeType === NODE.MemberAccess) return true;
      const read = syntaxBindings(defined, { uri: uriOf(file), node: e });
      const given = new Set(defined.map(declKey));
      return read.complete && read.decls.every((d) => given.has(declKey(d)));
    };

    /**
     * The may edges of a call `recv.m(...)` whose must edge goes to `B.m`, a method a class of the
     * repo defines (CODE_GRAPH.md, "Edges on proof"): each method named `m` defined directly in a class
     * below the value's class, the class pyright's type evaluator gives as the type of `recv`, else
     * `B`. None for a call the value's class does not pick: `super().m()`, or a receiver whose
     * declaration is a class.
     */
    const overridesOf = (file: string, receiver: ParseNode, decls: readonly { uri: Uri; range: Range }[], must: number): number[] => {
      const name = input.nodes[must]!.name;
      if (nameMangled(name)) return [];
      const owner = methodClass(decls, must);
      if (owner === null) return [];
      if (receiver.nodeType === NODE.Call && receiver.d.leftExpr.nodeType === NODE.Name && receiver.d.leftExpr.d.value === "super") return [];
      const at = lastNameAt(receiver);
      if (at !== null) {
        const defined = declarationsAt(file, at, "definition");
        if (defined.length === 0 || defined.some(isClassDeclaration)) return [];
      }
      return overridesBelow(classesOfRepo(), valueClass(receiver) ?? owner, name, must, classChildrenOfRepo());
    };

    /** The standard library's `overload`, under both modules that give it (The Python Standard Library, `typing.overload`). */
    const OVERLOAD_NAMES = ["typing.overload", "typing_extensions.overload"] as const;
    /** Whether a def is an `@overload` stub: one of its decorators is proven the standard library's `overload` where the def is written. */
    const isOverloadStub = (file: string, fn: ParseNode): boolean =>
      ((fn.d.decorators as ParseNode[] | undefined) ?? []).some((decorator) => OVERLOAD_NAMES.some((name) => decoratorFacts.isStandard(file, decorator.d.expr as ParseNode, name)));
    /**
     * The one declaration a name holds, of the declarations of its bindings: the one declaration
     * there is; or, when they are all defs of the repo in one scope, every one but the last an
     * `@overload` stub (isOverloadStub) and the last no stub, that last def, since Python binds the
     * name to each in turn and the last one stays. Null otherwise: a stub after the definition, two
     * definitions, or any other binding, such as an assignment or an import.
     */
    const heldDeclaration = (decls: readonly { uri: Uri; range: Range }[]): { uri: Uri; range: Range } | null => {
      const unique = [...new Map(decls.map((d) => [declKey(d), d])).values()];
      if (unique.length === 1) return unique[0]!;
      if (unique.length === 0 || unique.some((d) => !inRepo(d.uri))) return null;
      const defs = unique.map((d) => ({ d, fn: declaredAt(d.uri, d.range) }));
      if (defs.some(({ fn }) => fn?.nodeType !== NODE.Function)) return null;
      const scope = scopeOf(defs[0]!.fn!);
      if (defs.some(({ d, fn }) => d.uri.getFilePath() !== defs[0]!.d.uri.getFilePath() || scopeOf(fn!) !== scope)) return null;
      defs.sort((a, b) => a.fn!.start - b.fn!.start);
      const file = rel(defs[0]!.d.uri);
      const last = defs[defs.length - 1]!;
      if (isOverloadStub(file, last.fn!) || defs.slice(0, -1).some(({ fn }) => !isOverloadStub(file, fn!))) return null;
      return last.d;
    };

    /** What the called-fixture rule (decorators.ts, valueDef) and the overload-stub rule ask pyright. */
    const decoratorFacts: DecoratorFacts = {
      defNamed: (file, expr) => {
        const at = lastNameAt(expr);
        if (at === null) return null;
        const decls = declarationsAt(file, at, "definition");
        if (decls.length === 0 || decls.some((d) => !inRepo(d.uri))) return null;
        // Every binding the syntax shows of the name, reachable or not, is that one def, or `@overload` stubs before it.
        const read = syntaxBindings(decls, { uri: uriOf(file), node: expr });
        const held = read.complete ? heldDeclaration([...decls, ...read.decls]) : null;
        const declared = held === null ? null : declaredAt(held.uri, held.range);
        if (declared?.nodeType !== NODE.Function) return null;
        if (reboundBelow(file, expr, decls)) return null;
        return { file: rel(held!.uri), def: declared };
      },
      isStandard: (file, expr, fullName) => {
        if ((expr.nodeType !== NODE.Name && expr.nodeType !== NODE.MemberAccess) || !provenArgument(file, expr)) return false;
        const type = program.evaluator?.getType(expr);
        if (type === undefined) return false;
        // typeshed declares some standard functions, such as `typing.cast`, overloaded: each overload must be that function, declared outside the repo.
        if (isOverloaded(type)) {
          const each = [...OverloadedType.getOverloads(type), ...[OverloadedType.getImplementation(type)].filter((f) => f !== undefined && isFunction(f))];
          return each.length > 0 && each.every((f: any) => f.shared.fullName === fullName && f.shared.declaration !== undefined && !inRepo(f.shared.declaration.uri));
        }
        return (isFunction(type) || isInstantiableClass(type)) && type.shared.fullName === fullName;
      },
      declaredOutside: (scope, name) => namesDeclaredOutside(scope).has(name),
      calledDef: (file, callee) => {
        const at = lastNameAt(callee);
        const decls = at === null ? [] : declarationsAt(file, at, "definition");
        if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return null;
        const declared = declaredAt(decls[0]!.uri, decls[0]!.range);
        return declared?.nodeType === NODE.Function ? { file: rel(decls[0]!.uri), def: declared } : null;
      },
      receiverClass: (_file, callee) => {
        if (callee.nodeType !== NODE.MemberAccess) return null;
        const receiver = callee.d.leftExpr as ParseNode;
        // `super()` is the instance the method runs on, of a class below the one pyright names.
        if (receiver.nodeType === NODE.Call && receiver.d.leftExpr.nodeType === NODE.Name && receiver.d.leftExpr.d.value === "super") return null;
        const evaluator = program.evaluator;
        const type = evaluator?.getType(receiver);
        // A method called on a class itself is given its instance as an argument, not as the receiver.
        if (type === undefined || !isClassInstance(evaluator.makeTopLevelTypeVarsConcrete(type))) return null;
        return valueClass(receiver);
      },
      attributeDef: (cls, name) => {
        if (nameMangled(name)) return null;
        // Python's lookup on an instance walks its class's order, the class included, as nearerBindings walks it (README.md, "What it reads").
        const order = orderOf(cls);
        if (order === null) return null;
        for (const c of order) {
          if (typeof c === "string") {
            if (outsideBinds(c, name)) return null;
            continue;
          }
          const syntax = repoClassSyntax.get(c);
          if (syntax === undefined) return null;
          const bound = scopeBindingNames(syntax.node).filter((b) => b.name.d.value === name);
          if (bound.length === 0) continue;
          const def = bound.length === 1 ? bound[0]!.node : null;
          return def?.nodeType === NODE.Function ? { file: rel(syntax.uri), def } : null;
        }
        return null;
      },
    };

    /**
     * The called-fixture rule (README.md, "A called fixture parameter"): a call `p(…)` of a parameter
     * `p` that the fixture module fills from a fixture F resolves, as a must edge, to the def W every
     * value of F holds (calledFixtureValues, valueDef), by W's own node, or by the named symbol around
     * W when W is nested in a function or is a lambda (usedNode). Only for a call written in the def's own scope, not in a def, lambda, class or
     * comprehension nested in it, and only when the parameter is the name's one binding there: no
     * other binding, no `global` or `nonlocal` naming it anywhere under the def, and no
     * comprehension of the def's own body that binds it. Null otherwise: the call is answered as before.
     */
    const calledFixture = (file: string, name: ParseNode): ToolAnswer | null => {
      const fn = scopeOf(name);
      if (fn?.nodeType !== NODE.Function) return null;
      let up = name;
      while (up.parent !== fn) up = up.parent!;
      if (up !== fn.d.suite) return null;
      const p = name.d.value as string;
      const bindings = scopeBindingNames(fn).filter((b) => b.name.d.value === p);
      const param = bindings.length === 1 && bindings[0]!.node?.nodeType === FIXTURE_NODE.Parameter ? bindings[0]!.name : null;
      if (param === null || namesDeclaredOutside(fn).has(p) || comprehensionBinds(fn, p)) return null;
      const fact = calledFixtures.get(calledFixtureKey(file, param.start));
      if (fact === undefined) return null;
      const parsed = program.getParseResults(uriOf(fact.file));
      const at = parsed === undefined ? undefined : (findNodeByOffset(parsed.parserOutput.parseTree, fact.offset) as ParseNode | undefined);
      const fixture = at?.parent;
      if (fixture?.nodeType !== NODE.Function || fixture.d.name !== at) return null;
      const values = calledFixtureValues(fixture);
      if (values === null) return null;
      let held: Def | null = null;
      for (const value of values) {
        const d = valueDef({ file: fact.file, def: fixture }, value, decoratorFacts);
        if (d === null || (held !== null && (d.def !== held.def || d.file !== held.file))) return null;
        held = d;
      }
      const node = usedNode(held!);
      return node === null ? null : { nodes: [node] };
    };
    /** Whether a comprehension written in a def's own body, not in a def, class or lambda nested in it, binds `name` as a target. */
    const comprehensionBinds = (fn: ParseNode, name: string): boolean => {
      const visit = (n: ParseNode): boolean => {
        if (n !== fn && (n.nodeType === NODE.Function || n.nodeType === NODE.Class || n.nodeType === NODE.Lambda)) return false;
        if (n.nodeType === NODE.Comprehension && bindsInline(n, name)) return true;
        return childrenOf(n).some(visit);
      };
      return visit(fn.d.suite as ParseNode);
    };

    /**
     * A call's answer with the nodes a module-level variable's value runs, appended as must edges
     * (README.md, "Calls"): only for an answer of exactly one node that every declaration pyright
     * gives for it names as a global variable, not as a def or class. The called-value rule
     * (calledValue) is asked for the same callee and declarations, with its proof over every binding
     * of the name in the module unchanged; when it proves nodes of the repo, the variable's node stays
     * the call's target and those nodes follow it, with the may edges the rule gives. An instance's
     * `__call__` is taken only when every binding of the variable constructs it, `x = C(...)`, from
     * the class pyright's type of the callee is, so a value a factory returns or a subclass's
     * instance held under a base class's type adds nothing. Anything else, the value external or
     * unresolved, leaves the answer as it was.
     */
    const heldByVariable = (file: string, callee: ParseNode, decls: readonly { uri: Uri; range: Range }[], answer: ToolAnswer): ToolAnswer => {
      if (!("nodes" in answer) || answer.nodes.length !== 1) return answer;
      const variable = answer.nodes[0];
      const naming = decls.filter((d) => inRepo(d.uri) && nodesOf(d.uri, d.range).includes(variable));
      if (naming.length === 0 || naming.some((d) => declaredAt(d.uri, d.range) !== null)) return answer;
      const held = calledValue(file, callee, decls);
      if (!("nodes" in held)) return answer;
      const type = program.evaluator?.getType(callee);
      const use = { uri: uriOf(file), node: callee };
      if (type !== undefined && isClassInstance(type) && boundFunction(decls, MAX_ALIAS_STEPS, use)?.kind !== "function" && !constructedAsTyped(callee, decls, use)) return answer;
      const added = held.nodes.filter((n) => n !== variable);
      if (added.length === 0) return answer;
      return held.may !== undefined && held.may.length > 0 ? { nodes: [variable, ...added], may: held.may, rule: held.rule } : { nodes: [variable, ...added] };
    };
    /** Whether every binding of a called value, each declaration and every binding the syntax shows (syntaxBindings), is `x = C(...)` with `C` pyright's definition names as one class of the repo, the class pyright's type of the callee is. */
    const constructedAsTyped = (callee: ParseNode, decls: readonly { uri: Uri; range: Range }[], use: { uri: Uri; node: ParseNode }): boolean => {
      const typed = valueClass(callee);
      if (typed === null) return false;
      const read = syntaxBindings(decls, use);
      if (!read.complete) return false;
      return [...decls, ...read.decls].every((d) => {
        if (!inRepo(d.uri)) return false;
        const value = assignedValue(d.uri, d.range);
        if (value?.nodeType !== NODE.Call) return false;
        const at = lastNameAt(value.d.leftExpr as ParseNode);
        return at !== null && classDeclared(declarationsAt(rel(d.uri), at, "definition"))?.index === typed;
      });
    };
    /**
     * A call's answer with the `__init__` a construction runs appended as a must edge (README.md,
     * "Calls"): only for an answer of exactly one class C of the repo. Python's `C(...)` runs the
     * `__init__` of the first class in C's method resolution order (orderOf) whose body binds it;
     * the rule adds that def only when Python's lookup proves it runs (constructionRunsInit), and
     * the class stays the call's target. Anything else leaves the answer as it was. The caller asks
     * only for a class proven as one class: its own name written at the call, by import or through a
     * module's attribute, or a module-level variable bound to it so (writtenAsClass, Bound's `written`).
     */
    const constructionInit = (answer: ToolAnswer): ToolAnswer => {
      if (!("nodes" in answer) || answer.nodes.length !== 1) return answer;
      const init = constructionRunsInit(answer.nodes[0]!);
      return init === null || init === answer.nodes[0] ? answer : { ...answer, nodes: [answer.nodes[0]!, init] };
    };
    /**
     * A call's answer with the named symbol around the wrapper a decorated def's name holds appended
     * as a must edge (README.md, "A call of a decorated def"): only for an answer of exactly one
     * node that is a def of the repo by its one declaration, so `@overload` stubs, which are several,
     * stay as they are. The wrapper is decoratedWrapper's, by usedNode, so the call written in that
     * same named symbol adds nothing; the def stays the call's target, and nothing is added twice.
     */
    const wrapperRun = (decls: readonly { uri: Uri; range: Range }[], answer: ToolAnswer): ToolAnswer => {
      if (!("nodes" in answer) || answer.nodes.length !== 1 || decls.length !== 1 || !inRepo(decls[0]!.uri)) return answer;
      const declared = declaredAt(decls[0]!.uri, decls[0]!.range);
      if (declared?.nodeType !== NODE.Function || !nodesOf(decls[0]!.uri, decls[0]!.range).includes(answer.nodes[0]!)) return answer;
      const wrapper = decoratedWrapper({ file: rel(decls[0]!.uri), def: declared }, decoratorFacts);
      const node = wrapper === null ? null : usedNode(wrapper);
      return node === null || answer.nodes.includes(node) ? answer : { ...answer, nodes: [...answer.nodes, node] };
    };
    /**
     * The node of the one `__init__` def a construction of a class of the repo runs, proven from the
     * class's method resolution order, or null. Walking the order, every class before the deciding
     * one is a class of the repo whose body and methods bind no `__init__` in any way
     * (classBindingsOfRepo); the deciding class, the first that binds it, binds it exactly once, as
     * an undecorated `def` written directly in its body, not under `if` or `try`, and no method binds
     * `self.__init__`. No class up to and including the deciding one has a class decorator, which may
     * give the class another `__init__` than the source shows, binds `__new__`, names a metaclass
     * other than `type`, or has its `__init__` rebound after its body anywhere in the repo, no class
     * anywhere in the order has a rebinding that may land on it or any class below it, a metaclass's
     * rebinding leaves only classes of plain `type`, and no
     * rebinding of an `__init__` anywhere has a receiver that names no one class (initRebindings).
     * The class gets `__new__` from `object`, or from the standard library's `BaseException`, which
     * returns an instance of the class and leaves its `__init__` to run; no other builtin `__new__`,
     * such as `tuple`'s or `str`'s, whose classes read their arguments there. Its metaclass gets
     * `__call__` from `type`, as calledConstruction requires. An order that cannot be built, or a
     * class outside the repo before the deciding one, is null: `object.__init__` or a library's runs.
     * The def is a node no function holds (namedFunctionNode), so a class written in a function adds none.
     */
    const constructionRunsInit = (cls: ClassNode): number | null => {
      classesOfRepo();
      const syntax = repoClassSyntax.get(cls);
      const order = syntax === undefined ? null : orderOf(cls);
      if (order === null || syntax === undefined) return null;
      const evaluator = program.evaluator;
      const type = evaluator?.getType(syntax.node.d.name);
      if (type === undefined || !isInstantiableClass(type)) return null;
      const made = lookUpClassMember(type, "__new__");
      if (made === undefined || !isClass(made.classType)) return null;
      // BaseException is the builtins declaration pyright's own lookup gives, never a class matched by its name.
      const exception = evaluator.getBuiltInType(syntax.node, "BaseException");
      const fromException = exception !== undefined && isInstantiableClass(exception) && ClassType.isSameGenericClass(made.classType, exception);
      if (!ClassType.isBuiltIn(made.classType, "object") && !fromException) return null;
      const meta = type.shared.effectiveMetaclass;
      const metaCall = meta !== undefined && isClass(meta) ? lookUpClassMember(meta, "__call__") : undefined;
      if (metaCall === undefined || !isClass(metaCall.classType) || !ClassType.isBuiltIn(metaCall.classType, "type")) return null;
      const rebound = initRebindings();
      if (rebound.unknown) return null;
      // A rebinding through a metaclass's method may land on any class whose metaclass is not plain `type`.
      if (rebound.metaclass && !(meta !== undefined && isClass(meta) && ClassType.isBuiltIn(meta, "type"))) return null;
      // A rebinding that may land on a class or any class below it reaches every class whose order holds that class.
      if (order.some((key) => typeof key !== "string" && rebound.below.has(key))) return null;
      for (const key of order) {
        if (typeof key === "string") return null;
        const at = repoClassSyntax.get(key);
        const bound = classBindingsOfRepo().get(key);
        if (at === undefined || bound === undefined || bound.has("__new__") || rebound.classes.has(key)) return null;
        if (((at.node.d.decorators as ParseNode[] | undefined) ?? []).length > 0 || namesMetaclass(at.uri, at.node)) return null;
        if (!bound.has("__init__")) continue;
        const bindings = scopeBindingNames(at.node).filter((b) => b.name.d.value === "__init__");
        const def = bindings.length === 1 ? bindings[0]!.node : null;
        if (def?.nodeType !== NODE.Function || def.parent !== at.node.d.suite || ((def.d.decorators as ParseNode[] | undefined) ?? []).length > 0) return null;
        if (selfBound(at.node).includes("__init__")) return null;
        const fn = namedFunctionNode([declOf(at.uri, def.d.name as ParseNode)]);
        return "nodes" in fn ? fn.nodes[0]! : null;
      }
      return null;
    };
    /** Whether a class statement names a metaclass, `metaclass=M`, other than the standard library's `type`. */
    const namesMetaclass = (uri: Uri, cls: ParseNode): boolean =>
      (cls.d.arguments as ParseNode[]).some((arg) => arg.d.name?.d.value === "metaclass" && !decoratorFacts.isStandard(rel(uri), arg.d.valueExpr as ParseNode, "builtins.type"));

    /**
     * Whether an expression is proven a value an import of a library brings in: a name, or an
     * attribute chain rooted at one (`lib.sub.C`), whose one binding Python's lookup reaches from
     * there (onlyBinding) is an `import` or `from … import` statement, `as` included, of an absolute
     * module that pyright's own import resolution for that statement leads to no file the graph
     * reads: unresolved, or resolved outside the repo only. A relative import, a module of the
     * repo, a part of the module found as a folder alone (a namespace package, which may be the
     * repo's), and a name bound any other way as well prove nothing.
     */
    const importedFromLibrary = (uri: Uri, e: ParseNode): boolean => {
      let root = e;
      while (root.nodeType === NODE.MemberAccess) root = root.d.leftExpr as ParseNode;
      if (root.nodeType !== NODE.Name) return false;
      const binding = onlyBinding(root);
      const statement = binding?.nodeType === FIXTURE_NODE.ImportAs ? binding : binding?.nodeType === FIXTURE_NODE.ImportFromAs ? binding.parent : undefined;
      const module = statement?.d.module as ParseNode | undefined;
      if (module === undefined || module.d.leadingDots !== 0) return false;
      // pyright records an import's resolution as it binds the file; the tree asked is the one it bound.
      program.getBoundSourceFile(uri);
      let top: ParseNode = module;
      while (top.parent !== undefined) top = top.parent;
      if (program.getParseResults(uri)?.parserOutput.parseTree !== top) return false;
      const resolution = getImportInfo(module, getInfoReader(program)) as { resolvedUris: Uri[] } | undefined;
      return resolution !== undefined && resolution.resolvedUris.every((u) => !u.isEmpty() && !inRepo(u));
    };
    /**
     * The one binding of a name that Python's lookup reaches from where it is written (lookedUpBindings);
     * null when that scope binds it more than once, or when the lookup proves no scope.
     */
    const onlyBinding = (name: ParseNode): ParseNode | null => {
      const entries = lookedUpBindings(name);
      return entries !== null && entries.length === 1 ? entries[0]!.node : null;
    };
    /**
     * Every binding of a name that Python's lookup reaches from where it is written: of the nearest
     * scope that binds it, each binding there (scopeBindingNames). A class's body is skipped from a
     * def, lambda or comprehension nested in it, as Python's lookup skips it, whatever it binds. Null
     * when a `global` or `nonlocal` statement under the scope names it, a lambda or comprehension
     * binds it, or no scope of the file does.
     */
    const lookedUpBindings = (name: ParseNode): { name: ParseNode; node: ParseNode | null }[] | null => {
      const written = name.d.value as string;
      let nested = false;
      for (let scope = scopeOf(name); scope !== undefined; scope = scopeOf(scope)) {
        if (scope.nodeType === NODE.Lambda || scope.nodeType === NODE.Comprehension) {
          if (bindsInline(scope, written)) return null;
          nested = true;
          continue;
        }
        if (scope.nodeType === NODE.Class && nested) continue;
        if (namesDeclaredOutside(scope).has(written)) return null;
        const entries = scopeBindingNames(scope).filter((b) => b.name.d.value === written);
        if (entries.length > 0) return entries;
        nested = true;
      }
      return null;
    };
    /**
     * The rebindings of `__init__` after a class body, which replace what a construction runs, read
     * from every file the graph reads, tests and plugins included: an assignment, annotated or
     * augmented, or a `del` of `<recv>.__init__`, and a call `setattr(<recv>, "__init__", ...)` or
     * `delattr(<recv>, "__init__")`, under any receiver, `monkeypatch.setattr` too, with the name a
     * plain string. Each receiver is the class of the repo pyright's definition at it names, or the
     * class whose instance method has it as its first parameter (`self`, as selfBound reads it); a receiver
     * every declaration of which is outside the repo is left out, since a library class in the order
     * already stops the rule, and so is one an import of a library brings in (importedFromLibrary),
     * which the library being installed or not must not change; any other receiver names no one
     * class, and `unknown` is then true. A receiver that may be the class it is written in or any
     * class below it, the first parameter of a classmethod, of `__init_subclass__` or of
     * `__class_getitem__`, or `self.__class__` in an instance method, puts that class in `below`, which
     * stands for it and every class of the repo below it; the first parameter of a method of a
     * metaclass, a class deriving from `type`, may be any class that metaclass makes, and sets
     * `metaclass`. Read once, with one walk of every file, on the first construction that needs it; pyright is
     * asked only at each rebinding found.
     */
    let rebindings: { classes: Set<ClassNode>; below: Set<ClassNode>; metaclass: boolean; unknown: boolean } | null = null;
    const initRebindings = (): { classes: ReadonlySet<ClassNode>; below: ReadonlySet<ClassNode>; metaclass: boolean; unknown: boolean } => {
      if (rebindings !== null) return rebindings;
      const found = { classes: new Set<ClassNode>(), below: new Set<ClassNode>(), metaclass: false, unknown: false };
      const plainString = (e: ParseNode): string | null =>
        e.nodeType === NODE.StringList && (e.d.strings as ParseNode[]).every((part) => part.nodeType === FIXTURE_NODE.String) ? (e.d.strings as ParseNode[]).map((part) => part.d.value as string).join("") : null;
      for (const file of input.files.keys()) {
        const uri = uriOf(file);
        const parsed = program.getParseResults(uri);
        if (parsed === undefined) continue;
        const lines = parsed.tokenizerOutput.lines;
        /** The method and its class when a name is the first parameter of a method it is written in, a lambda in it included. */
        const firstParameterOf = (name: ParseNode): { method: ParseNode; cls: ParseNode } | null => {
          let method = scopeOf(name);
          while (method !== undefined && method.nodeType === NODE.Lambda) method = scopeOf(method);
          const cls = method?.nodeType === NODE.Function ? scopeOf(method) : undefined;
          if (cls?.nodeType !== NODE.Class || (method!.d.params as ParseNode[])[0]?.d.name?.d.value !== name.d.value) return null;
          return { method: method!, cls };
        };
        /**
         * What a method's first parameter holds: any class a metaclass makes, in a method of a class
         * deriving from `type`; the class or any class below it, in a classmethod, `__init_subclass__`
         * or `__class_getitem__`, which Python makes classmethods; an instance otherwise.
         */
        const firstParameterHolds = (method: ParseNode, cls: ParseNode): "made class" | "class or below" | "instance" => {
          const type = program.evaluator?.getType(cls.d.name as ParseNode);
          if (type !== undefined && isInstantiableClass(type) && (type.shared.mro as unknown[]).some((m) => isClass(m) && ClassType.isBuiltIn(m, "type"))) return "made class";
          const named = method.d.name.d.value as string;
          if (named === "__init_subclass__" || named === "__class_getitem__") return "class or below";
          const decorators = (method.d.decorators as ParseNode[] | undefined) ?? [];
          return decorators.some((d) => decoratorFacts.isStandard(rel(uri), d.d.expr as ParseNode, "builtins.classmethod")) ? "class or below" : "instance";
        };
        const markBelow = (cls: ParseNode): void => {
          const own = nodeNamed(uri, cls.d.name as ParseNode, lines);
          if (own !== null) found.below.add(own);
          else found.unknown = true;
        };
        const receiverClass = (receiver: ParseNode): void => {
          // `self.__class__` names the instance's own class, which may be any class below the method's.
          if (receiver.nodeType === NODE.MemberAccess && receiver.d.member.d.value === "__class__" && (receiver.d.leftExpr as ParseNode).nodeType === NODE.Name) {
            const at = firstParameterOf(receiver.d.leftExpr as ParseNode);
            if (at !== null && firstParameterHolds(at.method, at.cls) === "instance") return markBelow(at.cls);
          }
          if (receiver.nodeType === NODE.Name) {
            const at = firstParameterOf(receiver);
            if (at !== null) {
              const holds = firstParameterHolds(at.method, at.cls);
              if (holds === "made class") found.metaclass = true;
              else if (holds === "class or below") markBelow(at.cls);
              else {
                const own = nodeNamed(uri, at.cls.d.name as ParseNode, lines);
                if (own !== null) found.classes.add(own);
                else found.unknown = true;
              }
              return;
            }
          }
          const at = lastNameAt(receiver);
          const decls = at === null ? [] : declarationsAt(file, at, "definition");
          const cls = classDeclared(decls);
          if (cls !== null) found.classes.add(cls.index);
          else if ((decls.length === 0 || decls.some((d) => inRepo(d.uri))) && !importedFromLibrary(uri, receiver)) found.unknown = true;
        };
        const visit = (n: ParseNode): void => {
          if (n.nodeType === NODE.MemberAccess && n.d.member.d.value === "__init__" && writtenTo(n)) receiverClass(n.d.leftExpr as ParseNode);
          if (n.nodeType === NODE.Call) {
            const callee = n.d.leftExpr as ParseNode;
            const named = callee.nodeType === NODE.Name ? callee.d.value : callee.nodeType === NODE.MemberAccess ? callee.d.member.d.value : null;
            const args = n.d.args as ParseNode[];
            if ((named === "setattr" || named === "delattr") && args.length >= 2 && args.slice(0, 2).every((a) => a.d.argCategory === SIMPLE_ARGUMENT && a.d.name === undefined)) {
              if (plainString(args[1]!.d.valueExpr as ParseNode) === "__init__") receiverClass(args[0]!.d.valueExpr as ParseNode);
            }
          }
          for (const child of childrenOf(n)) visit(child);
        };
        visit(parsed.parserOutput.parseTree as ParseNode);
      }
      rebindings = found;
      return found;
    };
    /**
     * pyright's answer for one call. It names what is written at a position; it answers for the
     * call asked only when a name is written there and that name is what the call calls, alone or
     * after a dot. Another call there, one whose callee is no name such as `f()()` or `h[k]()`, is
     * not the one it answers for: that is unresolved, but for a called construction `C(…)(x)`
     * (calledConstruction) and a call of what a function proven to return a nested def returned,
     * `f(…)(x)` (calledReturned).
     */
    /** Each call answerOf found written as a call of a name or an attribute, with its callee and its site: the call, or a bare decorator. */
    const calledSites = new Map<number, { file: string; uri: Uri; name: ParseNode; callee: ParseNode; site: ParseNode }>();
    const answerOf = (call: ToolCall, index: number): ToolAnswer => {
      const uri = uriOf(call.path);
      const parsed = program.getParseResults(uri);
      if (parsed === undefined) return UNRESOLVED;
      // In a file the fixture module gives pyright a copy of, the call is where the copy moved it.
      const pos = overlays.get(call.path)?.toOverlay(call.pos) ?? call.pos;
      const name = findNodeByOffset(parsed.parserOutput.parseTree, pos) as ParseNode | undefined;
      if (name === undefined || name.nodeType !== NODE.Name || name.start !== pos) return UNRESOLVED;
      const written = name.d.value as string;
      const owner = enclosingNamedDef(name);
      callOwner = owner === null ? null : nodeNamed(uri, owner.d.name as ParseNode, parsed.tokenizerOutput.lines);
      if (call.name !== written && originalsOf(call.path, parsed.parserOutput.parseTree).get(written) !== call.name) {
        // A call whose callee is no name is recorded at its callee's start by its callee's text.
        const chained = innerCallOf(parsed.text as string, name, call.name);
        if (chained === null) return UNRESOLVED;
        const constructed = calledConstruction(call.path, parsed.tokenizerOutput.lines, chained.callee, chained.inner);
        return constructed !== UNRESOLVED ? constructed : calledReturned(call.path, chained.callee);
      }
      const parent = name.parent;
      // What is called: the name, or the attribute it ends; and where: a written call of it, or a bare
      // decorator `@expr`, which Python calls with the def or class below (CODE_GRAPH.md, "What a call site is").
      const callee = parent?.nodeType === NODE.MemberAccess && parent.d.member === name ? parent : name;
      const site = callee.parent;
      const called = (site?.nodeType === NODE.Call && site.d.leftExpr === callee) || (site?.nodeType === FIXTURE_NODE.Decorator && site.d.expr === callee);
      if (!called) return UNRESOLVED;
      calledSites.set(index, { file: call.path, uri, name, callee, site: site! });
      return answerAt(call.path, uri, name, callee);
    };
    /**
     * What a call of `callee`, the name `name` or an attribute ending in it, written where it is in
     * a file, resolves to: answerOf's reading of a call, and the reading the parameter rule gives an
     * argument as if it were called there (parameterMayEdges).
     */
    const answerAt = (file: string, uri: Uri, name: ParseNode, callee: ParseNode): ToolAnswer => {
      const parsed = program.getParseResults(uri)!;
      const decls = definitionsAt(uri, convertOffsetToPosition(name.start, parsed.tokenizerOutput.lines));
      const answer = answerFrom(decls);
      // A class before the def's class in the receiver class's order that binds the attribute another way is what Python's lookup finds.
      const nearer = callee.nodeType === NODE.MemberAccess ? nearerBindings(callee, decls, answer) : null;
      if (nearer !== null) return lookedUp(file, callee, nearer);
      // A class named by a name the syntax binds more than pyright says is unresolved, as the called-value rule leaves it.
      if (callee === name && "nodes" in answer && boundUnseen(file, name, decls)) return UNRESOLVED;
      // A callee whose declarations are the repo's and name no node, such as a variable, a parameter or
      // an attribute, is a value: its type is asked, and only then, so a call that resolves asks nothing more.
      if (answer === UNRESOLVED) {
        const own = decls.filter((d) => inRepo(d.uri));
        if (own.length > 0 && own.every((d) => nodesOf(d.uri, d.range).length === 0)) {
          // A called fixture parameter is answered before the called-value rule.
          const fixture = callee === name ? calledFixture(file, name) : null;
          return fixture ?? calledValue(file, callee, decls);
        }
      }
      const held = heldByVariable(file, callee, decls, answer);
      // A class reached through an attribute of an instance or a class may be another one at run time: it adds no `__init__`.
      const constructed = writtenAsClass(uri, callee) ? constructionInit(held) : held;
      // Every call site runs the wrapper a decorated def's name holds, a decorator line's too: the written
      // call of `@f(args)` and the bare `@g` are calls like any other (CODE_GRAPH.md, "A decorator's calls").
      // A decorator line `@g(args)` also runs, with the decorated def, what `g(args)` is proven to return.
      const valued = decoratorCallRun(file, callee, wrapperRun(decls, constructed));
      if (!("nodes" in answer) || answer.nodes.length !== 1 || callee.nodeType !== NODE.MemberAccess) return valued;
      const may = overridesOf(file, callee.d.leftExpr as ParseNode, decls, answer.nodes[0]);
      return may.length === 0 ? valued : { ...valued, may: [...new Set([...may, ...("may" in valued ? (valued.may ?? []) : [])])], rule: OVERRIDE_RULE };
    };

    /** Each node of the repo that is a def or a class, by "Node labels", not a variable: what a parameter's may edge may go to. Read once, on the first call of a parameter. */
    let defNodes: Set<number> | null = null;
    const isDefNode = (index: number): boolean => {
      if (defNodes === null) {
        defNodes = new Set();
        for (const file of input.files.keys()) {
          const uri = uriOf(file);
          const parsed = program.getParseResults(uri);
          if (parsed === undefined) continue;
          const visit = (n: ParseNode): void => {
            if (n.nodeType === NODE.Function || n.nodeType === NODE.Class) {
              const node = nodeNamed(uri, n.d.name as ParseNode, parsed.tokenizerOutput.lines);
              if (node !== null) defNodes!.add(node);
            }
            for (const child of childrenOf(n)) visit(child);
          };
          visit(parsed.parserOutput.parseTree as ParseNode);
        }
      }
      return defNodes.has(index);
    };

    /** Whether a def is a method that takes its receiver: a def in a class body, not a `staticmethod`. */
    const takesReceiver = (file: string, fn: ParseNode): boolean =>
      scopeOf(fn)?.nodeType === NODE.Class &&
      !((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => decoratorFacts.isStandard(file, d.d.expr as ParseNode, "builtins.staticmethod"));
    /** Whether a method takes its class as its receiver however it is called: a `classmethod`, or one Python makes so. */
    const takesClass = (file: string, fn: ParseNode): boolean =>
      IMPLICIT_CLASSMETHODS.has(fn.d.name.d.value as string) ||
      ((fn.d.decorators as ParseNode[] | undefined) ?? []).some((d) => decoratorFacts.isStandard(file, d.d.expr as ParseNode, "builtins.classmethod"));

    /**
     * The parameter a called name is, for the parameter rule (CODE_GRAPH.md, "Edges on proof"): the
     * one declaration pyright gives for the name is a plain parameter `p` of a def F of the repo that
     * is a node, never `*args` or `**kwargs`, never the receiver of a method, and nothing in F, or in
     * a def inside it by `nonlocal`, binds `p` again. Null for anything else.
     */
    const parameterOf = (uri: Uri, name: ParseNode): Parameter | null => {
      const parsed = program.getParseResults(uri)!;
      const decls = definitionsAt(uri, convertOffsetToPosition(name.start, parsed.tokenizerOutput.lines));
      if (decls.length !== 1 || !inRepo(decls[0]!.uri)) return null;
      const declUri = decls[0]!.uri;
      const declared = nameAt(declUri, decls[0]!.range);
      const param = declared?.parent;
      const fn = param?.parent;
      if (param?.nodeType !== FIXTURE_NODE.Parameter || param.d.name !== declared || param.d.category !== SIMPLE_PARAMETER || fn?.nodeType !== NODE.Function) return null;
      const params = fn.d.params as ParseNode[];
      const index = params.indexOf(param);
      const file = rel(declUri);
      if (index === 0 && takesReceiver(file, fn)) return null;
      const written = declared!.d.value as string;
      if (scopeBindingNames(fn).filter((b) => b.name.d.value === written).length !== 1 || namesDeclaredOutside(fn).has(written)) return null;
      const node = nodeNamed(declUri, fn.d.name as ParseNode, program.getParseResults(declUri)!.tokenizerOutput.lines);
      return node === null ? null : { file, uri: declUri, fn, node, param, index, name: written };
    };

    /**
     * Where a call site binds a parameter, by Python's rule (Language Reference, "Calls"): the
     * argument written for it by keyword, or by position after the receiver the call binds; the def
     * or class below a bare decorator `@f`, which Python passes first. Null when no argument is
     * written for it, when a `*` or `**` argument could fill it, or when its place cannot be told.
     * `construction` is true when the call constructs F's class, so F, its `__init__` or `__new__`,
     * gets the new instance or the class first.
     */
    const boundArgument = (site: { file: string; callee: ParseNode; site: ParseNode }, p: Parameter, construction: boolean): ParseNode | null => {
      const params = p.fn.d.params as ParseNode[];
      // A bare `/` ends the positional-only parameters; `*` or `*args` starts the keyword-only ones.
      const slash = params.findIndex((q) => q.d.category === SIMPLE_PARAMETER && q.d.name === undefined);
      const star = params.findIndex((q) => q.d.category === ARGS_PARAMETER);
      const positional = star === -1 || p.index < star;
      const byKeyword = p.index > slash;
      const offset = receiverOffset(site.file, site.callee, p.fn, construction);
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
     * through an instance, `super()` included; none for a method called through its class, as
     * `C.m(obj, x)`, or `__new__` called by its name. Null when it cannot be told: a method called
     * by a bare name, or through a receiver of no known type.
     */
    const receiverOffset = (file: string, callee: ParseNode, fn: ParseNode, construction: boolean): number | null => {
      if (!takesReceiver(file, fn)) return 0;
      if (construction) return 1;
      if (fn.d.name.d.value === "__new__") return 0;
      if (takesClass(file, fn)) return 1;
      if (callee.nodeType !== NODE.MemberAccess) return null;
      const receiver = callee.d.leftExpr as ParseNode;
      if (receiver.nodeType === NODE.Call && receiver.d.leftExpr.nodeType === NODE.Name && receiver.d.leftExpr.d.value === "super") return 1;
      const type = program.evaluator?.getType(receiver);
      if (type === undefined || isAnyOrUnknown(type)) return null;
      return isInstantiableClass(type) ? 0 : 1;
    };

    /**
     * The parameter rule's may edges (CODE_GRAPH.md, "Edges on proof"): a call of a parameter `p`
     * of a def F (parameterOf) that no proof resolves gets a may edge to each function, method or
     * class the repo's callers pass for `p`. The callers are the calls with a must edge to F, or a
     * may edge to it by dispatch to an override; each binds its argument by Python's rule
     * (boundArgument). An argument, and `p`'s default, is a candidate when it is a name or an
     * attribute that answerAt reads, as if it were called there, to a def or a class of the repo:
     * the first such node of its answer, so a variable bound to a function gives the function and a
     * class gives itself, not its `__init__`. An argument that is a parameter of its own def by the
     * same test is followed to that def's callers, at most MAX_PARAMETER_STEPS steps; a parameter
     * reached twice ends the walk. Anything else gives nothing: a lambda, a call, a literal, a
     * subscript. The call stays unresolved; its may edges are labelled with the number of candidates.
     */
    const parameterMayEdges = (answers: ToolAnswer[]): ToolAnswer[] => {
      // The calls that run each def as their callee, with whether each constructs the def's class.
      const callersOf = new Map<number, { call: number; construction: boolean }[]>();
      const runs = (node: number, call: number, construction: boolean): void => {
        const known = callersOf.get(node) ?? [];
        known.push({ call, construction });
        callersOf.set(node, known);
      };
      answers.forEach((answer, call) => {
        if (!calledSites.has(call)) return;
        if ("nodes" in answer) {
          // The def or class the callee names, first after a variable that holds it; a class's `__init__` follows it.
          const target = answer.nodes.find(isDefNode);
          if (target !== undefined) {
            runs(target, call, false);
            const init = answer.nodes[answer.nodes.indexOf(target) + 1];
            if (init !== undefined && CONSTRUCTORS.has(input.nodes[init]!.name) && isDefNode(init)) runs(init, call, true);
          }
        }
        if ("may" in answer && answer.rule === OVERRIDE_RULE) for (const node of answer.may) runs(node, call, false);
      });

      const candidatesOf = (p: Parameter, steps: number, seen: Set<string>): Set<number> => {
        const found = new Set<number>();
        const key = `${p.node}:${p.name}`;
        if (seen.has(key)) return found;
        seen.add(key);
        const take = (file: string, uri: Uri, value: ParseNode): void => {
          for (const node of argumentCandidates(file, uri, value, steps, seen)) found.add(node);
        };
        if (p.param.d.defaultValue !== undefined) take(p.file, p.uri, p.param.d.defaultValue as ParseNode);
        for (const { call, construction } of callersOf.get(p.node) ?? []) {
          const site = calledSites.get(call)!;
          const value = boundArgument(site, p, construction);
          if (value !== null) take(site.file, site.uri, value);
        }
        return found;
      };
      const argumentCandidates = (file: string, uri: Uri, value: ParseNode, steps: number, seen: Set<string>): number[] => {
        // A def or class below a bare decorator is written by its name.
        const declared = value.parent;
        if (value.nodeType === NODE.Name && (declared?.nodeType === NODE.Function || declared?.nodeType === NODE.Class) && declared.d.name === value) {
          const node = nodeNamed(uri, value, program.getParseResults(uri)!.tokenizerOutput.lines);
          return node === null ? [] : [node];
        }
        if (value.nodeType !== NODE.Name && value.nodeType !== NODE.MemberAccess) return [];
        if (value.nodeType === NODE.Name) {
          const passedOn = parameterOf(uri, value);
          if (passedOn !== null) return steps < MAX_PARAMETER_STEPS ? [...candidatesOf(passedOn, steps + 1, seen)] : [];
        }
        const owner = enclosingNamedDef(value);
        callOwner = owner === null ? null : nodeNamed(uri, owner.d.name as ParseNode, program.getParseResults(uri)!.tokenizerOutput.lines);
        const name = value.nodeType === NODE.MemberAccess ? (value.d.member as ParseNode) : value;
        const answer = answerAt(file, uri, name, value);
        const node = "nodes" in answer ? answer.nodes.find(isDefNode) : undefined;
        return node === undefined ? [] : [node];
      };

      return answers.map((answer, call) => {
        const site = calledSites.get(call);
        if (site === undefined || site.callee !== site.name || !("state" in answer) || answer.state !== "unresolved" || answer.may !== undefined) return answer;
        const p = parameterOf(site.uri, site.name);
        if (p === null) return answer;
        const may = candidatesOf(p, 0, new Set());
        return may.size === 0 ? answer : { state: "unresolved", may: [...may], rule: PARAMETER_RULE };
      });
    };

    return parameterMayEdges(input.calls.map(answerOf));
  } finally {
    service.dispose();
  }
}

/** pyright, the type-based tool for Python. */
export const pyright: LanguageTool = {
  name: "pyright",
  // tmb's pinned copy, in its tools folder, installed on ask; never the user's.
  copy: { library: "pyright", what: "pyright", holds: PYRIGHT_HOLDS, release: PYRIGHT_PIN },
  reads: (file: string) => file.endsWith(STUB_EXTENSION) || SETTINGS_FILES.has(path.posix.basename(file)) || PYTEST_CONFIG_FILES.has(file),
  async open(repoDir: string, found: FoundCopy): Promise<OpenedTool> {
    const copy = await pyrightAt(found.path);
    if ("unavailable" in copy) return copy;
    // The Python on the PATH is asked where its packages are once per open.
    const asked = new Map<string, ReturnType<typeof askPackagePaths>>();
    const machine: Machine = {
      pythonOnPath: () => pythonOn(machinePlaces().searchPath),
      tracked: gitTracks,
      askPackagePaths: (program) => {
        const known = asked.get(program) ?? askPackagePaths(program);
        asked.set(program, known);
        return known;
      },
    };
    return {
      answer: (input: ToolInput, _note: (text: string) => void, readFrom: (places: readonly string[]) => void) => answerCalls(copy, repoDir, input, readFrom, machine),
    };
  },
  // The find order gives pyright's copy and its version. What decides the environment besides the
  // commit: which folders at the top of the repo are environments and whether git tracks each, and,
  // when no folder decides, the Python on the PATH, so a layer built with none, or with another, is
  // stale once that changes. Then what the environment read installs, at the places it read.
  builtWith(repoDir: string, places: readonly string[]): BuiltWith {
    const root = path.resolve(repoDir);
    const tops = topEnvironments(root).map((name) => (environmentTracked(path.join(root, name)) ? `${name} (tracked)` : name));
    // The PATH decides only with no folder at the top and none the config names: places then are
    // none, or the interpreter it found and the folders it named.
    const pathDecides = tops.length === 0 && (places.length === 0 || places.some(isFile));
    const onPathNow = pathDecides ? [`python on the PATH: ${pythonOn(machinePlaces().searchPath) ?? "none"}`] : [];
    return { packages: [`environments: ${tops.join(" ")}`, ...onPathNow, ...places.map(installedAt)].join("\n") };
  },
};

/** What answerCalls reads of the machine beyond the commit and the repo's folder, for choosing and asking the environment. */
type Machine = { pythonOnPath: () => string | null; tracked: (file: string) => boolean; askPackagePaths: (program: string) => ReturnType<typeof askPackagePaths> };

/** Whether a path is a file on disk. */
function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * What one place read says is installed: an interpreter by the program it is, a virtual
 * environment by its packages and whether git tracks it, a folder of an interpreter's import path
 * by its entries, and a place that is not there as having none.
 */
function installedAt(place: string): string {
  if (isFile(place)) return `${place}: interpreter ${realpathSync(place)}`;
  if (isFolder(place) && sitePackagesOf(place).length === 0 && !existsSync(path.join(place, ENVIRONMENT_MARK))) return `${place}: ${readdirSync(place).sort().join(" ")}`;
  return `${installedIn(place)}${isFolder(place) && environmentTracked(place) ? " (tracked)" : ""}`;
}

/**
 * The folders of a virtual environment that hold its installed packages: `site-packages` under
 * `lib/<python>` (`lib64` too) on POSIX and under `Lib` on Windows, as Python's install schemes lay
 * a virtual environment out (sysconfig, "venv").
 */
function sitePackagesOf(environment: string): string[] {
  const out: string[] = [];
  for (const lib of ["lib", "lib64", "Lib"]) {
    const dir = path.join(environment, lib);
    if (isFolder(path.join(dir, SITE_PACKAGES))) out.push(path.join(dir, SITE_PACKAGES));
    let inner: string[];
    try {
      inner = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const name of inner) if (isFolder(path.join(dir, name, SITE_PACKAGES))) out.push(path.join(dir, name, SITE_PACKAGES));
  }
  return out;
}

/**
 * What an environment has installed: the entries of each of its `site-packages` folders, each
 * package, module and record of an installed project (a `.dist-info` folder named for the project
 * and its version, PyPA "Recording installed projects"). An environment that is not there has none.
 */
function installedIn(environment: string): string {
  const each = sitePackagesOf(environment).map((dir) => `${dir}: ${readdirSync(dir).sort().join(" ")}`);
  return `${environment}: ${each.length === 0 ? "none" : each.join("; ")}`;
}
