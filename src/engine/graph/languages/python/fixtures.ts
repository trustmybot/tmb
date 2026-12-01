// The fixture module of Python's way B (README.md, "The fixture module"). pytest fills a test's
// parameter `app` with the fixture named `app`; no type checker knows that, so a call on `app`
// gets no answer. This module tells pyright each such parameter's type and lets pyright answer:
// 1. It finds the fixtures: a def decorated by any decorator whose last dotted name is `fixture`,
//    named by its `name=` argument, else by the def's name.
// 2. It finds the consumers, the test functions (a `test*` method only in a `Test*` class with no
//    `__init__` or `__new__` in it or a base) and the fixtures, and resolves each of their parameters
//    as pytest looks a fixture up: each class around it, innermost first, by the first class of its
//    method resolution order whose body binds the name, each base named by pyright; the same module;
//    then `conftest.py` in the same folder and in each folder above. A class whose base pyright
//    cannot name gets nothing.
// 3. It types each fixture by asking pyright the type definition of the value its last `return` or
//    `yield` gives, in an in-memory copy of the file, and keeps a type only when it is exactly one
//    class of the graph that an import can name. A fixture that takes fixtures is typed in a later
//    round, once those are, up to ROUNDS rounds.
// 4. It annotates each fixture parameter with its fixture's class, and appends the class's import
//    at the end of the file, so no line moves. An import pyright cannot resolve types nothing. A
//    parameter whose fixture depends on one the consumer's scope overrides with another class, or
//    parametrizes, gets nothing: pytest looks a fixture's own parameters up from the test's scope.
// Each rule is pytest's (docs.pytest.org, "How to use fixtures"), never one repo's. The module only
// changes what pyright reads, in memory; pyright's answer stands, and nothing on disk changes.
import path from "node:path";

/**
 * The kinds of pyright's syntax tree the module reads, as pyright 1.1.414, the version tmb pins,
 * numbers them (`ParseNodeType`). A test reads them back off a tree pyright parses.
 */
export const FIXTURE_NODE = {
  Argument: 1,
  Assignment: 3,
  AssignmentExpression: 4,
  AugmentedAssignment: 5,
  Call: 9,
  Class: 10,
  Comprehension: 11,
  Decorator: 16,
  Del: 17,
  ImportAs: 24,
  ImportFromAs: 26,
  Except: 28,
  For: 29,
  Index: 27,
  Function: 31,
  Lambda: 33,
  List: 34,
  MemberAccess: 35,
  Name: 38,
  Parameter: 41,
  Return: 44,
  StatementList: 47,
  StringList: 48,
  String: 49,
  Tuple: 52,
  TypeAnnotation: 54,
  Unpack: 56,
  WithItem: 59,
  Yield: 60,
} as const;

/** A node of pyright's syntax tree, as far as the module reads it. */
export type ParseNode = { nodeType: number; start: number; length: number; parent?: ParseNode; d: Record<string, any> };

/** A parameter written as a name alone, neither `*args` nor `**kwargs` (pyright's `ParamCategory.Simple`). */
const SIMPLE_PARAMETER = 0;
/** An argument written as a value alone, not unpacked (pyright's `ArgCategory.Simple`). */
const SIMPLE_ARGUMENT = 0;

/** How many rounds of typing: a fixture that takes fixtures is typed in the round after them. */
export const ROUNDS = 4;

/** The file pytest reads every folder's shared fixtures from. */
const CONFTEST = "conftest.py";

/** What every edit the module makes in a file's copy is named with, so a reader of the copy sees whose it is. */
const OVERLAY_MARK = "# tmb fixture overlay";

/** Whether pytest's default discovery reads a file: `test_*.py`, `*_test.py`, and `conftest.py`. */
export function isTestFile(file: string): boolean {
  const name = path.posix.basename(file);
  return name === CONFTEST || (name.endsWith(".py") && (name.startsWith("test_") || name.endsWith("_test.py")));
}

/** A class of the graph that a fixture gives: its file and its name inside the file, outermost first. */
export type FixtureType = { file: string; qualified: readonly string[] };

/** What the module asks of pyright. Each offset is in the text pyright reads now, in UTF-16 code units. */
export interface FixtureTool {
  /** pyright's syntax tree of a file as the commit holds it. */
  tree(file: string): ParseNode | undefined;
  /** Gives pyright these texts of these files, and every other file its own text. */
  show(texts: ReadonlyMap<string, string>): void;
  /**
   * The class pyright names at an offset: its type definition, or its definition. A class only when
   * the answer is exactly one class that is a node of the graph and no function holds it; else null.
   */
  classAt(file: string, offset: number, ask: "type" | "definition"): FixtureType | null;
  /**
   * What a class's base names, by pyright's definition at an offset of the file as the commit holds
   * it: a class as `classAt` names one; "external" when every declaration is outside the repo; else null.
   */
  baseAt(file: string, offset: number): FixtureType | "external" | null;
}

/** A fixture: its def, where it is, the name pytest knows it by, and the value it returns or yields last. */
type Fixture = { index: number; fn: ParseNode; file: string; classes: readonly string[]; name: string; value: ParseNode | null };

/**
 * A function whose parameters pytest fills: a test function, or a fixture itself; `steps` holds its
 * lookup's class steps, innermost first, each the method resolution order of a class around it, by
 * key; `given` the names `parametrize` gives it, which no fixture fills.
 */
type Consumer = { file: string; steps: readonly (readonly string[])[]; params: readonly ParseNode[]; given: ReadonlySet<string>; fixture: Fixture | null };

/** A node's children, in pyright's tree. */
export function childrenOf(node: ParseNode): ParseNode[] {
  const out: ParseNode[] = [];
  for (const value of Object.values(node.d ?? {})) {
    for (const child of Array.isArray(value) ? value : [value]) if (child !== null && typeof child === "object" && typeof child.nodeType === "number" && child.parent === node) out.push(child);
  }
  return out;
}

/** The last dotted name of a decorator, called or not: `fixture` of `@pytest.fixture(...)`. */
function lastName(expr: ParseNode): string | null {
  const callee = expr.nodeType === FIXTURE_NODE.Call ? (expr.d.leftExpr as ParseNode) : expr;
  if (callee.nodeType === FIXTURE_NODE.Name) return callee.d.value as string;
  if (callee.nodeType === FIXTURE_NODE.MemberAccess) return callee.d.member.d.value as string;
  return null;
}

/** A string literal's value, its parts joined; null for anything else, an f-string included. */
function stringValue(expr: ParseNode | undefined): string | null {
  if (expr?.nodeType !== FIXTURE_NODE.StringList) return null;
  const parts = expr.d.strings as ParseNode[];
  return parts.every((s) => s.nodeType === FIXTURE_NODE.String) ? parts.map((s) => s.d.value as string).join("") : null;
}

/** The value of a call's argument by its keyword, else its first positional argument when `positional`. */
function argument(call: ParseNode, keyword: string, positional: boolean): ParseNode | undefined {
  const args = call.d.args as ParseNode[];
  const named = args.find((a) => a.d.name?.d.value === keyword);
  if (named !== undefined) return named.d.valueExpr as ParseNode;
  const first = args[0];
  return positional && first !== undefined && first.d.name === undefined && first.d.argCategory === SIMPLE_ARGUMENT ? (first.d.valueExpr as ParseNode) : undefined;
}

/** The name pytest knows a def by when a `fixture` decorator marks it: its `name=`, else its own; null when none does. */
function fixtureName(fn: ParseNode): string | null {
  for (const decorator of fn.d.decorators as ParseNode[]) {
    const expr = decorator.d.expr as ParseNode;
    if (lastName(expr) !== "fixture") continue;
    const named = expr.nodeType === FIXTURE_NODE.Call ? stringValue(argument(expr, "name", false)) : null;
    return named ?? (fn.d.name.d.value as string);
  }
  return null;
}

/**
 * The names the `pytest.mark.parametrize` marks among these expressions give, as one string of names
 * split by commas or as a list or tuple of strings, by its first argument or `argnames=`.
 */
function parametrized(marks: readonly ParseNode[]): Set<string> {
  const out = new Set<string>();
  for (const expr of marks) {
    if (expr.nodeType !== FIXTURE_NODE.Call || lastName(expr) !== "parametrize") continue;
    const names = argument(expr, "argnames", true);
    const one = stringValue(names);
    if (one !== null) for (const name of one.split(",")) if (name.trim() !== "") out.add(name.trim());
    if (names?.nodeType === FIXTURE_NODE.List || names?.nodeType === FIXTURE_NODE.Tuple) {
      for (const item of names.d.items as ParseNode[]) {
        const name = stringValue(item);
        if (name !== null) out.add(name);
      }
    }
  }
  return out;
}

/** The expressions of a def's or a class's decorators. */
const decoratorMarks = (node: ParseNode): ParseNode[] => (node.d.decorators as ParseNode[]).map((decorator) => decorator.d.expr as ParseNode);

/** pyright's `OperatorType.AddEqual`, the operator of `+=`. */
export const ADD_EQUAL = 1;

/**
 * The marks a module's or a class's `pytestmark` gives every test in it, read from the statements
 * directly in its body as Python binds the name: `pytestmark = ...` and `pytestmark: list = ...` set
 * it, a mark alone or a list of marks, and `pytestmark += [...]` extends a list ("Marking whole
 * classes or modules"). A tuple is no list of marks to pytest, which raises on it, so it gives none.
 */
function pytestmarks(statements: readonly ParseNode[]): ParseNode[] {
  let marks: ParseNode[] = [];
  let isList = false;
  const named = (target: ParseNode): boolean => {
    const name = target.nodeType === FIXTURE_NODE.TypeAnnotation ? (target.d.valueExpr as ParseNode) : target;
    return name.nodeType === FIXTURE_NODE.Name && name.d.value === "pytestmark";
  };
  for (const statement of statements) {
    if (statement.nodeType !== FIXTURE_NODE.StatementList) continue;
    for (const simple of statement.d.statements as ParseNode[]) {
      if (simple.nodeType === FIXTURE_NODE.Assignment && named(simple.d.leftExpr as ParseNode)) {
        const value = simple.d.rightExpr as ParseNode;
        isList = value.nodeType === FIXTURE_NODE.List;
        marks = isList ? [...(value.d.items as ParseNode[])] : value.nodeType === FIXTURE_NODE.Tuple ? [] : [value];
      } else if (simple.nodeType === FIXTURE_NODE.AugmentedAssignment && simple.d.operator === ADD_EQUAL && isList && named(simple.d.leftExpr as ParseNode)) {
        // A list extended by any sequence stays a list.
        const value = simple.d.rightExpr as ParseNode;
        if (value.nodeType === FIXTURE_NODE.List || value.nodeType === FIXTURE_NODE.Tuple) marks.push(...(value.d.items as ParseNode[]));
      }
    }
  }
  return marks;
}

/** The names a binding target binds: a name, each name of a tuple or list, starred or annotated. */
function targetNames(target: ParseNode): ParseNode[] {
  if (target.nodeType === FIXTURE_NODE.Name) return [target];
  if (target.nodeType === FIXTURE_NODE.TypeAnnotation) return targetNames(target.d.valueExpr as ParseNode);
  if (target.nodeType === FIXTURE_NODE.Unpack) return targetNames(target.d.expr as ParseNode);
  if (target.nodeType === FIXTURE_NODE.Tuple || target.nodeType === FIXTURE_NODE.List) return (target.d.items as ParseNode[]).flatMap(targetNames);
  return [];
}

/**
 * The names a class's body binds, as Python's "Naming and binding" lists the binding operations: a
 * def or class, an assignment's targets, `+=` and the like, a walrus, a `for` target, `with ... as`,
 * `except ... as` and an import; `del` unbinds. Each name maps to the node of its last binding by
 * place, a def by its own node. A nested def, class, lambda or comprehension is a scope of its own.
 */
export function classBindings(cls: ParseNode): Map<string, ParseNode> {
  const found: { at: number; name: string; node: ParseNode | null }[] = [];
  const bind = (name: ParseNode, node: ParseNode | null): void => {
    found.push({ at: name.start, name: name.d.value as string, node });
  };
  const visit = (node: ParseNode): void => {
    switch (node.nodeType) {
      case FIXTURE_NODE.Function:
      case FIXTURE_NODE.Class:
        bind(node.d.name as ParseNode, node);
        return;
      case FIXTURE_NODE.Lambda:
      case FIXTURE_NODE.Comprehension:
        return;
      case FIXTURE_NODE.Assignment:
        for (const name of targetNames(node.d.leftExpr as ParseNode)) bind(name, node);
        break;
      case FIXTURE_NODE.AugmentedAssignment:
        for (const name of targetNames(node.d.leftExpr as ParseNode)) bind(name, node);
        break;
      case FIXTURE_NODE.AssignmentExpression:
        bind(node.d.name as ParseNode, node);
        break;
      case FIXTURE_NODE.For:
        for (const name of targetNames(node.d.targetExpr as ParseNode)) bind(name, node);
        break;
      case FIXTURE_NODE.WithItem:
        if (node.d.target !== undefined) for (const name of targetNames(node.d.target as ParseNode)) bind(name, node);
        break;
      case FIXTURE_NODE.Except:
        if (node.d.name !== undefined) bind(node.d.name as ParseNode, node);
        break;
      case FIXTURE_NODE.ImportAs: {
        // `import a.b` binds `a`; `import a.b as q` binds `q`.
        const name = (node.d.alias as ParseNode | undefined) ?? (node.d.module.d.nameParts as ParseNode[])[0];
        if (name !== undefined) bind(name, node);
        return;
      }
      case FIXTURE_NODE.ImportFromAs:
        bind((node.d.alias as ParseNode | undefined) ?? (node.d.name as ParseNode), node);
        return;
      case FIXTURE_NODE.Del:
        for (const target of node.d.targets as ParseNode[]) for (const name of targetNames(target)) bind(name, null);
        return;
    }
    for (const child of childrenOf(node)) visit(child);
  };
  for (const statement of cls.d.suite.d.statements as ParseNode[]) visit(statement);
  const out = new Map<string, ParseNode>();
  for (const { name, node } of found.sort((a, b) => a.at - b.at)) {
    if (node === null) out.delete(name);
    else out.set(name, node);
  }
  return out;
}

/** Whether a class's own body defines `__init__` or `__new__`, either of which keeps pytest from collecting it. */
const definesConstructor = (cls: ParseNode): boolean =>
  (cls.d.suite.d.statements as ParseNode[]).some((s) => s.nodeType === FIXTURE_NODE.Function && (s.d.name.d.value === "__init__" || s.d.name.d.value === "__new__"));

/**
 * Python's method resolution order (C3 linearization): the merge of the bases' own orders and the
 * list of the bases, each class by its key; null when no order exists, where Python raises.
 */
export function c3Merge(lists: readonly (readonly string[])[]): string[] | null {
  const pending = lists.map((list) => [...list]).filter((list) => list.length > 0);
  const out: string[] = [];
  while (pending.length > 0) {
    const head = pending.map((list) => list[0]!).find((candidate) => pending.every((list) => !list.slice(1).includes(candidate)));
    if (head === undefined) return null;
    out.push(head);
    for (const list of pending) if (list[0] === head) list.shift();
    for (let k = pending.length - 1; k >= 0; k--) if (pending[k]!.length === 0) pending.splice(k, 1);
  }
  return out;
}

/** The value a fixture's last `return` or `yield` gives, by place; a function, class or lambda inside it is not its own. */
function lastValue(fn: ParseNode): ParseNode | null {
  let last: ParseNode | null = null;
  const visit = (node: ParseNode): void => {
    for (const child of childrenOf(node)) {
      if (child.nodeType === FIXTURE_NODE.Function || child.nodeType === FIXTURE_NODE.Class || child.nodeType === FIXTURE_NODE.Lambda) continue;
      if ((child.nodeType === FIXTURE_NODE.Return || child.nodeType === FIXTURE_NODE.Yield) && child.d.expr !== undefined) {
        const value = child.d.expr as ParseNode;
        if (last === null || value.start > last.start) last = value;
      }
      visit(child);
    }
  };
  visit(fn.d.suite as ParseNode);
  return last;
}

/**
 * The parameters pytest fills with a fixture: each written as a name alone, with no default and no
 * annotation, past `self` or `cls` first in a method, and not a name `parametrize` gives.
 */
function fixtureParameters(fn: ParseNode, inClass: boolean, given: ReadonlySet<string>): ParseNode[] {
  return (fn.d.params as ParseNode[]).filter((p, k) => {
    const name = p.d.name?.d.value as string | undefined;
    if (p.d.category !== SIMPLE_PARAMETER || name === undefined) return false;
    if (p.d.defaultValue !== undefined || p.d.annotation !== undefined || p.d.annotationComment !== undefined) return false;
    if (k === 0 && inClass && (name === "self" || name === "cls")) return false;
    return !given.has(name);
  });
}

const scopeKey = (file: string, classes: readonly string[]): string => `${file}\0${classes.join(".")}`;

/** A class of the repo the module reads: its file, its name inside the file, outermost first, and its node. */
type ClassInfo = { file: string; classes: readonly string[]; node: ParseNode };

/** A def in a module or class body of a test file, before it is known to be a consumer. */
type Def = { file: string; classes: readonly string[]; fn: ParseNode; fixture: Fixture | null };

/** The fixtures and consumers of the repo's test files, and pytest's lookup of a parameter. */
class FixtureIndex {
  readonly fixtures: Fixture[] = [];
  readonly consumers: Consumer[] = [];
  /** Each scope's fixtures by name: a class of a file, or the file itself. */
  private readonly scopes = new Map<string, Map<string, Fixture>>();
  private readonly classInfo = new Map<string, ClassInfo>();
  private readonly scanned = new Set<string>();
  /** Each class's method resolution order by key, itself first; null when it is not known. */
  private readonly orders = new Map<string, string[] | null>();
  private readonly defs: Def[] = [];
  /** Each class's body's bindings by key, read once. */
  private readonly bindings = new Map<string, Map<string, ParseNode>>();
  /** Each fixture's own scope as a consumer, by its index: where its def's parameters are looked up; null when unknown. */
  private readonly defScopes = new Map<number, Consumer | null>();

  constructor(
    files: ReadonlyMap<string, string>,
    private readonly tool: FixtureTool,
  ) {
    for (const file of [...files.keys()].sort()) if (isTestFile(file)) this.scanFile(file);
    for (const def of this.defs) this.addConsumer(def);
  }

  /** Reads a file's classes and fixtures once; a file pytest does not discover gives only its classes' fixture methods, as a base. */
  private scanFile(file: string): void {
    if (this.scanned.has(file)) return;
    this.scanned.add(file);
    const module = this.tool.tree(file);
    if (module !== undefined) this.scan(file, module.d.statements as ParseNode[], [], isTestFile(file));
  }

  private scan(file: string, statements: readonly ParseNode[], classes: readonly string[], testFile: boolean): void {
    for (const statement of statements) {
      if (statement.nodeType === FIXTURE_NODE.Class) {
        const inner = [...classes, statement.d.name.d.value as string];
        // A later class of the name binds it, as Python binds a name in a module or class body.
        this.classInfo.set(scopeKey(file, inner), { file, classes: inner, node: statement });
        this.scan(file, statement.d.suite.d.statements as ParseNode[], inner, testFile);
        continue;
      }
      if (statement.nodeType !== FIXTURE_NODE.Function || (!testFile && classes.length === 0)) continue;
      const name = fixtureName(statement);
      let fixture: Fixture | null = null;
      if (name !== null) {
        fixture = { index: this.fixtures.length, fn: statement, file, classes, name, value: lastValue(statement) };
        this.fixtures.push(fixture);
        // A later def of the name binds it, as Python binds a name in a module or class body.
        const key = scopeKey(file, classes);
        const scope = this.scopes.get(key) ?? new Map<string, Fixture>();
        scope.set(name, fixture);
        this.scopes.set(key, scope);
      }
      if (testFile) this.defs.push({ file, classes, fn: statement, fixture });
    }
  }

  /**
   * A class's method resolution order, C3's, of the classes of the repo: each base resolved by
   * pyright's definition at it, a base outside the repo left out. null when a base is no class
   * pyright names, is unpacked, or has no order itself, or when no order exists.
   */
  private order(key: string): string[] | null {
    if (this.orders.has(key)) return this.orders.get(key)!;
    // A class that is its own base, through a cycle, has no order.
    this.orders.set(key, null);
    const info = this.classInfo.get(key)!;
    const bases: string[] = [];
    for (const arg of info.node.d.arguments as ParseNode[]) {
      if (arg.d.name !== undefined) continue;
      if (arg.d.argCategory !== SIMPLE_ARGUMENT) return null;
      let expr = arg.d.valueExpr as ParseNode;
      while (expr.nodeType === FIXTURE_NODE.Index) expr = expr.d.leftExpr as ParseNode;
      const at = expr.nodeType === FIXTURE_NODE.Name ? expr.start : expr.nodeType === FIXTURE_NODE.MemberAccess ? (expr.d.member as ParseNode).start : null;
      if (at === null) return null;
      const base = this.tool.baseAt(info.file, at);
      if (base === "external") continue;
      if (base === null) return null;
      this.scanFile(base.file);
      const baseKey = scopeKey(base.file, base.qualified);
      if (!this.classInfo.has(baseKey)) return null;
      bases.push(baseKey);
    }
    const baseOrders: string[][] = [];
    for (const base of bases) {
      const known = this.order(base);
      if (known === null) return null;
      baseOrders.push(known);
    }
    const merged = c3Merge([...baseOrders, bases]);
    const out = merged === null ? null : [key, ...merged];
    this.orders.set(key, out);
    return out;
  }

  /**
   * Whether pytest collects a class, by its default `python_classes` ("Conventions for Python test
   * discovery"): a class named `Test*` in a test file other than `conftest.py`, inside classes it
   * collects alone, with no `__init__` or `__new__` in it or any class of its order. A class with no
   * known order is taken as not collected.
   */
  private collects(file: string, classes: readonly string[]): boolean {
    if (path.posix.basename(file) === CONFTEST || !isTestFile(file)) return false;
    for (let depth = 1; depth <= classes.length; depth++) {
      if (!classes[depth - 1]!.startsWith("Test")) return false;
      const order = this.order(scopeKey(file, classes.slice(0, depth)));
      if (order === null || order.some((key) => definesConstructor(this.classInfo.get(key)!.node))) return false;
    }
    return true;
  }

  /**
   * A def as pytest sees it: a fixture at a module's top or in a class pytest collects, or a test;
   * its class steps of the lookup are each class around it, innermost first, as its order runs.
   */
  private addConsumer({ file, classes, fn, fixture }: Def): void {
    const inClass = classes.length > 0;
    if (fixture === null && (!(fn.d.name.d.value as string).startsWith("test") || path.posix.basename(file) === CONFTEST)) return;
    if (inClass && !this.collects(file, classes)) return;
    const steps: string[][] = [];
    const given = new Set(parametrized(decoratorMarks(fn)));
    for (let depth = classes.length; depth >= 1; depth--) {
      const order = this.order(scopeKey(file, classes.slice(0, depth)))!;
      steps.push(order);
      // A class's marks apply to its subclasses too, since pytest 7.2.
      if (fixture === null) for (const key of order) for (const name of this.classMarks(key)) given.add(name);
    }
    if (fixture === null) for (const name of parametrized(pytestmarks(this.tool.tree(file)!.d.statements as ParseNode[]))) given.add(name);
    const consumer = { file, steps, params: fixtureParameters(fn, inClass, given), given, fixture };
    this.consumers.push(consumer);
    if (fixture !== null) this.defScopes.set(fixture.index, consumer);
  }

  /**
   * A fixture's def as a consumer, where its parameters are looked up from: its own consumer, else,
   * for a fixture method only a collected subclass inherits, the classes around its def; null when
   * a class around it has no known order.
   */
  private defScope(fixture: Fixture): Consumer | null {
    if (this.defScopes.has(fixture.index)) return this.defScopes.get(fixture.index)!;
    const steps: string[][] = [];
    for (let depth = fixture.classes.length; depth >= 1; depth--) {
      const order = this.order(scopeKey(fixture.file, fixture.classes.slice(0, depth)));
      if (order === null) {
        this.defScopes.set(fixture.index, null);
        return null;
      }
      steps.push(order);
    }
    const given = new Set<string>();
    const scope = { file: fixture.file, steps, params: fixtureParameters(fixture.fn, fixture.classes.length > 0, given), given, fixture };
    this.defScopes.set(fixture.index, scope);
    return scope;
  }

  /**
   * Whether a consumer's parameter that resolves to `fixture` may hold another class at run time
   * than the one the fixture was typed with. pytest looks a fixture's own parameters up from the
   * requesting test's scope ("Override a fixture on a test module level"), but the fixture is typed
   * once, from its def's scope. So each of its parameters, and theirs in turn, is looked up from the
   * consumer's scope and from its def's: when the two give different fixtures whose types are not
   * the same class, or either is untyped, or the consumer parametrizes the name, it may. A missed
   * edge, never a wrong one; a cycle of fixtures is walked once.
   */
  overridden(consumer: Consumer, fixture: Fixture, types: ReadonlyMap<number, FixtureType>): boolean {
    const seen = new Set<number>();
    const sameClass = (a: Fixture | null, b: Fixture | null): boolean => {
      const ta = a === null ? undefined : types.get(a.index);
      const tb = b === null ? undefined : types.get(b.index);
      return ta !== undefined && tb !== undefined && ta.file === tb.file && ta.qualified.join(".") === tb.qualified.join(".");
    };
    const walk = (current: Fixture): boolean => {
      if (seen.has(current.index)) return false;
      seen.add(current.index);
      const own = this.defScope(current);
      if (own === null) return fixtureParameters(current.fn, current.classes.length > 0, new Set()).length > 0;
      // The parameter is asked for by `current`, so a fixture of its own name skips `current`, as pytest overrides one.
      const asked: Consumer = { file: consumer.file, steps: consumer.steps, params: [], given: consumer.given, fixture: current };
      for (const param of own.params) {
        const name = param.d.name.d.value as string;
        if (consumer.given.has(name)) return true;
        const atConsumer = this.resolve(asked, name);
        const atDef = this.resolve(own, name);
        if (atConsumer !== atDef && !sameClass(atConsumer, atDef)) return true;
        if (atConsumer !== null && walk(atConsumer)) return true;
      }
      return false;
    };
    return walk(fixture);
  }

  /** The names a class's decorators and its own `pytestmark` parametrize. */
  private classMarks(key: string): Set<string> {
    const { node } = this.classInfo.get(key)!;
    return parametrized([...decoratorMarks(node), ...pytestmarks(node.d.suite.d.statements as ParseNode[])]);
  }

  /**
   * What a class's own body gives a name: the fixture of that name whose def is still the last
   * binding of the def's own name, else "plain" when the body binds the name to anything else, else
   * null when it binds nothing of it.
   */
  private classBinding(key: string, name: string): Fixture | "plain" | null {
    let bound = this.bindings.get(key);
    if (bound === undefined) {
      bound = classBindings(this.classInfo.get(key)!.node);
      this.bindings.set(key, bound);
    }
    const fixture = this.scopes.get(key)?.get(name);
    if (fixture !== undefined && bound.get(fixture.fn.d.name.d.value as string) === fixture.fn) return fixture;
    return bound.has(name) ? "plain" : null;
  }

  /**
   * The fixture pytest gives a consumer's parameter of this name. Each class step, innermost first,
   * takes the name from the first class of its method resolution order whose body binds it, as
   * Python's attribute lookup on an instance does, from which pytest registers a class's fixtures:
   * a fixture is the answer, a binding that is no fixture gives the step nothing, and the consumer
   * itself, a fixture asking for its own name, skips the step, as pytest overrides a fixture. Then
   * the same module, then `conftest.py` in the same folder and in each folder above.
   */
  resolve(consumer: Consumer, name: string): Fixture | null {
    const found = (key: string): Fixture | null => {
      const fixture = this.scopes.get(key)?.get(name);
      return fixture !== undefined && fixture !== consumer.fixture ? fixture : null;
    };
    for (const order of consumer.steps) {
      const first = order.map((key) => this.classBinding(key, name)).find((binding) => binding !== null);
      if (first !== undefined && first !== "plain" && first !== consumer.fixture) return first;
    }
    const inModule = found(scopeKey(consumer.file, []));
    if (inModule !== null) return inModule;
    let dir = path.posix.dirname(consumer.file);
    for (;;) {
      const conftest = dir === "." ? CONFTEST : `${dir}/${CONFTEST}`;
      const fixture = conftest === consumer.file ? null : found(scopeKey(conftest, []));
      if (fixture !== null) return fixture;
      if (dir === ".") return null;
      dir = path.posix.dirname(dir);
    }
  }
}

/**
 * One file's copy as pyright reads it: text inserted at offsets of the file as the commit holds it,
 * and lines appended after its end. No line moves, so a line of the copy is the file's line.
 */
export class Overlay {
  private readonly inserts: { at: number; text: string }[] = [];
  private readonly tail: string[] = [];

  constructor(readonly original: string) {}

  insert(at: number, text: string): void {
    this.inserts.push({ at, text });
  }

  /** Appends a line after the file's end. */
  append(line: string): void {
    this.tail.push(line);
  }

  private body(): string {
    const ordered = this.inserts.map((e, k) => ({ ...e, k })).sort((a, b) => a.at - b.at || a.k - b.k);
    let out = "";
    let from = 0;
    for (const { at, text } of ordered) {
      out += this.original.slice(from, at) + text;
      from = at;
    }
    out += this.original.slice(from);
    return out.length === 0 || out.endsWith("\n") ? out : `${out}\n`;
  }

  /** The copy's text. */
  render(): string {
    return this.body() + this.tail.map((line) => `${line}\n`).join("");
  }

  /** Where the k-th appended line starts in the copy. */
  tailStart(k: number): number {
    return this.body().length + this.tail.slice(0, k).reduce((sum, line) => sum + line.length + 1, 0);
  }

  /** An offset of the file as the commit holds it, in the copy: text inserted at the offset comes before it. */
  toOverlay(offset: number): number {
    return offset + this.inserts.reduce((sum, e) => (e.at <= offset ? sum + e.text.length : sum), 0);
  }
}

/** The import name of a repo file: its name, under each folder above it that holds `__init__.py`. */
export function moduleOf(file: string, files: ReadonlyMap<string, string>): string | null {
  const parts = [path.posix.basename(file, ".py")];
  let dir = path.posix.dirname(file);
  while (dir !== "." && files.has(`${dir}/__init__.py`)) {
    parts.unshift(path.posix.basename(dir));
    dir = path.posix.dirname(dir);
  }
  if (parts[parts.length - 1] === "__init__") parts.pop();
  return parts.length === 0 ? null : parts.join(".");
}

/** An import the copy of a file appends: the class it names and where that name is written in the copy. */
type Imported = { file: string; key: string; type: FixtureType; line: number; nameAt: number };

/** One round's copies, the places to ask a fixture's type at, and the imports the copies append. */
type Plan = { overlays: Map<string, Overlay>; asks: Map<number, { file: string; offset: number }>; imports: Imported[] };

/**
 * The copies for one round: each consumer's parameter whose fixture is typed annotated with its
 * class, an import of the class appended, unless its import is one of `dropped`; and, when `wrap`,
 * the value of each fixture not typed yet wrapped as `(_tmb_fx_N := value)`, or asked at itself when
 * it is a plain name.
 */
function plan(index: FixtureIndex, files: ReadonlyMap<string, string>, types: ReadonlyMap<number, FixtureType>, wrap: boolean, dropped: ReadonlySet<string>): Plan {
  const overlays = new Map<string, Overlay>();
  const overlayOf = (file: string): Overlay => {
    const known = overlays.get(file);
    if (known !== undefined) return known;
    const made = new Overlay(files.get(file)!);
    overlays.set(file, made);
    return made;
  };
  const aliases = new Map<string, string>();
  const imports: Imported[] = [];
  for (const consumer of index.consumers) {
    for (const param of consumer.params) {
      const name = param.d.name as ParseNode;
      const fixture = index.resolve(consumer, name.d.value as string);
      const type = fixture === null ? undefined : types.get(fixture.index);
      if (type === undefined || index.overridden(consumer, fixture!, types)) continue;
      let annotation: string;
      if (type.file === consumer.file) {
        annotation = type.qualified.join(".");
      } else {
        const module = moduleOf(type.file, files);
        if (module === null) continue;
        const [top, ...rest] = type.qualified;
        const key = `${consumer.file}\0${module}\0${top}`;
        if (dropped.has(key)) continue;
        let alias = aliases.get(key);
        if (alias === undefined) {
          const line = imports.filter((i) => i.file === consumer.file).length;
          alias = `_tmb_t${line}`;
          aliases.set(key, alias);
          const head = `from ${module} import `;
          overlayOf(consumer.file).append(`${head}${top} as ${alias}  ${OVERLAY_MARK}`);
          imports.push({ file: consumer.file, key, type: { file: type.file, qualified: [top!] }, line, nameAt: head.length });
        }
        annotation = [alias, ...rest].join(".");
      }
      overlayOf(consumer.file).insert(name.start + name.length, `: "${annotation}"`);
    }
  }
  const asks = new Map<number, { file: string; offset: number; wrapped: boolean }>();
  if (wrap) {
    for (const fixture of index.fixtures) {
      const value = fixture.value;
      // A tuple is never one class; a walrus inside one would name its first item.
      if (types.has(fixture.index) || value === null || value.nodeType === FIXTURE_NODE.Tuple) continue;
      if (value.nodeType === FIXTURE_NODE.Name) {
        asks.set(fixture.index, { file: fixture.file, offset: value.start, wrapped: false });
        continue;
      }
      const overlay = overlayOf(fixture.file);
      overlay.insert(value.start, `(_tmb_fx_${fixture.index} := `);
      overlay.insert(value.start + value.length, ")");
      asks.set(fixture.index, { file: fixture.file, offset: value.start, wrapped: true });
    }
  }
  const placed = new Map<number, { file: string; offset: number }>();
  for (const [i, { file, offset, wrapped }] of asks) {
    const overlay = overlays.get(file);
    const inCopy = overlay === undefined ? offset : overlay.toOverlay(offset);
    // The inserted text comes before the offset; the variable starts one past its opening parenthesis.
    placed.set(i, { file, offset: wrapped ? inCopy - `(_tmb_fx_${i} := `.length + 1 : inCopy });
  }
  return { overlays, asks: placed, imports };
}

const rendered = (overlays: ReadonlyMap<string, Overlay>): Map<string, string> => new Map([...overlays].map(([file, overlay]) => [file, overlay.render()]));

/**
 * The copies of the repo's test files that give pyright each fixture parameter's type, by file;
 * pyright is left reading them. A file with no fixture parameter pyright could type has none and is
 * read as the commit holds it.
 */
export function fixtureOverlays(files: ReadonlyMap<string, string>, tool: FixtureTool): ReadonlyMap<string, Overlay> {
  const index = new FixtureIndex(files, tool);
  if (index.fixtures.length === 0) return new Map();
  const types = new Map<number, FixtureType>();
  for (let round = 0; round < ROUNDS; round++) {
    const { overlays, asks } = plan(index, files, types, true, new Set());
    if (asks.size === 0) break;
    tool.show(rendered(overlays));
    let typed = 0;
    for (const [i, at] of asks) {
      const type = tool.classAt(at.file, at.offset, "type");
      if (type === null) continue;
      types.set(i, type);
      typed++;
    }
    if (typed === 0) break;
  }
  // The copies with every typed parameter; an import pyright does not resolve to its class types nothing.
  const dropped = new Set<string>();
  for (;;) {
    const { overlays, imports } = plan(index, files, types, false, dropped);
    tool.show(rendered(overlays));
    const failed = imports.filter((imported) => {
      const named = tool.classAt(imported.file, overlays.get(imported.file)!.tailStart(imported.line) + imported.nameAt, "definition");
      return named === null || named.file !== imported.type.file || named.qualified.join(".") !== imported.type.qualified.join(".");
    });
    if (failed.length === 0) return overlays;
    for (const imported of failed) dropped.add(imported.key);
  }
}
