// The tests of the modules a change touches, for a review, a merge queue group and a lane:
//
//   bun run test:changed <base ref> [--cli]
//   bun run test:changed <base> <tip> [--deep [--after-merge]] [--report <path>]
//
// Takes the files changed since the merge base with <base ref>, committed or not, and runs
// tests/lint whole and the unit tests of each changed module. A module is a folder under src/,
// tested by tests/unit/<module>; scripts/ and prompts/ pair with their tests/unit folder the same
// way. Each folder directly under a module of SPLIT_MODULES, the engine, is a module of its own, tested by
// tests/unit/engine/<part> and the test files directly under tests/unit/engine, which run with any part. A
// changed file directly under src/engine, or in a part with no tests folder, takes all of tests/unit/engine
// as one module. Within those folders `bun test --changed` narrows by import graph, and the tests that import
// nothing of their module, which start or read it by path, all run. A changed, moved or deleted
// helper under tests/lib also runs the tests that use it in the changed modules or, when no module
// changed, those in tests/unit/lib, and a line counts the users left out. Only a helper that
// bunfig.toml's preload loads runs every unit test. A changed file that is not
// code (.ts or .tsx) runs the unit tests of any module that name its path in a string, themselves or
// through other files under tests/. The path can be joined from several strings, and one middle
// segment can be a variable. When a file under src/ imports the changed file, the exported values built
// from it count as its names too. A test that sees its words only in the output of a function is not
// selected, and the path of a file at the repo's top, a bare name, selects none.
// The three tests that try every order of kept and sent changes (ORDER_TESTS) take minutes: they run only when
// src/syncer, one of them or a helper only they use changed, and a line names those left out.
// With one base ref and --cli, it also runs CLI integration tests when the combined diff reaches
// them, with the merge queue's timeout and retry. TMB_TEST_PARALLEL lowers the number of workers
// for the regular runs on a busy machine.
//
// With both commits, for tmb's comparison of a branch's tip with its base (pr_tests), it picks the
// tests that the change from the merge base to <tip> reaches from <tip>'s own files, whatever is checked
// out, and runs those that exist in the checkout, all of them, whether one fails or not: so a
// checkout of either commit reports the same tests. --report writes their JUnit XML report,
// where a test file that did not load stands as a failing test, named the same way whatever bun's version.
// With --report, up to TRIED_AGAIN_LIMIT files that failed run once more, one at a time, as a busy machine fails tests that no
// change broke: the lone run's results replace the first ones, and a line names the files that passed only alone. An error
// outside any test, which bun 1.4 tells only in its output, stands in the report as a failing test too.
//
// A later review round names the branch's last clean commit as <base>, which is not in origin/dev as a first round's
// base is. The change is then a fix, and only the unit tests it touches directly run beside tests/lint, unless it
// reaches every test: each changed test file, the tests that import a changed file themselves, those named after one
// (tests/unit/engine/graph/find*.test.ts for src/engine/graph/find.ts), and those that name a changed file by its path
// or use a changed helper, themselves. A string that is the file's name or a path ending with it counts too, unless
// another file of the tip has that name. A changed code file with no such test takes the nearest ones: those that touch
// the files that import it in the same way or, when these have none, the files that import those, and so on outwards to
// the first step with a test. With none at any step, and for a deleted file or one that is not code, it takes the wide
// pick, a first round's, for that file. A line names each such file that adds tests, which of the two it takes and how
// many. A file that the tip holds as its merge base with origin/dev does came in with a merge of dev and does not count.
// A line says so. The merge queue runs the wide pick on the combined result, and the run after a merge
// runs the affected unit tests across modules.
// When origin/dev cannot be read, the pick is the wide one.
//
// --deep, which takes both commits, runs integration and workflow tests, and the unit tests that the run without it
// would add if the engine were one module: those of its other parts that the change reaches. A line says how many
// files that adds. Integration and workflow tests start the
// whole program: tests/integration/<module> runs when src/<module> or a file of its own changed,
// and the CLI folder uses the same dependency check as --cli. The workflow tests and the test files
// directly under tests/integration always run. All run when every unit test would. A script used by a
// non-CLI deep test adds the non-CLI integration folders. A deep review runs the command without
// --deep first, then this one, so the two share no test file.
//
// --after-merge, with --deep, runs the deep layers and the wide unit pick for the push, plus the unit
// tests of the engine's other parts and the tests that import a changed file through any files. A queue
// build can include several changes together, so the push does not show which unit tests ran there.
// A test that builds the path it imports as it runs, as many in tests/unit/dashboard do, is not found
// by following imports.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { JunitParseError, parseJunit } from "../src/engine/gates/pr-tests.ts";

/** The branch that this repo's changes merge into, as last fetched. */
const DEV = "refs/remotes/origin/dev";
const UNIT = "tests/unit";
/** Its tests build the paths they import as they run, so `--changed` cannot narrow them. */
const DASHBOARD = `${UNIT}/dashboard`;
/** The folders of src/ whose own folders are each a module, tested by the folder of the same name under tests/unit. */
const SPLIT_MODULES = ["engine"];
const INTEGRATION = "tests/integration";
const CLI = `${INTEGRATION}/cli`;
const WORKFLOW = "tests/workflow";
// The disposable parent directory owned by test:queue, which also enables retries without --report.
const queueScratch = process.env.TMB_QUEUE_CHECK_SCRATCH;
/** Inputs also loaded by path, through hooks, adapters, build tools or CLI test fixtures. */
const CLI_RUNTIME_PATHS = [
  CLI, "src/cli", "src/adapters", "src/engine", "src/dashboard/web",
  "prompts/roles", "prompts/rules", "prompts/skills",
  "native/botob-enrollment", "tests/lib/host-runs",
];
const TEST_FILE = /\.test\.tsx?$/;
/** Every unit test can depend on these: all of them run. */
const REACHES_EVERY_TEST = /^(package\.json|bun\.lock|bunfig\.toml|(src\/.*\/)?tsconfig[^/]*\.json)$/;
/** The shared test helpers, whose users the script finds itself. */
const HELPERS = "tests/lib/";

/** Any other file is text or data, which a test reads by path or imports as text. */
const CODE = /\.tsx?$/;
const SCRIPT_CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Run or read by path and never imported, so `--changed` cannot narrow by one. */
const SHELL_SCRIPT = /\.(sh|ps1)$/;

/** The tests that try the events around a kept or sent change in every order, or in hundreds of random ones. */
const ORDER_TESTS = ["pending-changes-orders", "pending-posts-orders", "close-random-orders"].map((name) => `${UNIT}/syncer/${name}.test.ts`);

let isQuiet = false;

/** Prints a line about the pick, unless `quietly` runs. */
function say(line: string): void {
  if (!isQuiet) console.log(`test:changed: ${line}`);
}

/** What `pick` returns, without its lines: for a pick that is only compared with. */
function quietly<Picked>(pick: () => Picked): Picked {
  isQuiet = true;
  try {
    return pick();
  } finally {
    isQuiet = false;
  }
}

function fail(message: string): never {
  console.error(`test:changed: ${message}`);
  process.exit(1);
}

function git(args: string[], cwd: string, env = process.env): string {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail(`git ${args.join(" ")} failed: ${result.stderr?.trim() || result.error?.message}`);
  return result.stdout;
}

interface Change {
  file: string;
  deleted: boolean;
}

/** The files that differ between two commits, or between one and the working folder's tracked files. */
function changesBetween(commits: string[], root: string): Change[] {
  // A rename is listed as a delete and an add, so the old path is seen.
  const fields = git(["diff", "--name-status", "--no-renames", "-z", ...commits], root).split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ file: fields[i + 1]!, deleted: fields[i] === "D" });
  return changes;
}

/** The files that differ from `commit` in the working folder, untracked ones included. */
function changesSince(commit: string, root: string): Change[] {
  const changes = changesBetween([commit], root);
  for (const file of git(["ls-files", "--others", "--exclude-standard", "-z"], root).split("\0")) {
    if (file) changes.push({ file, deleted: false });
  }
  return changes;
}

/** The changed files under tests/lib, deleted ones included. */
const helpersIn = (changes: Change[]): string[] => changes.map(({ file }) => file).filter((file) => file.startsWith(HELPERS));

/** Why every unit test must run, or undefined when the changed files say which do. */
function reasonForAll(changes: Change[], root: string): string | undefined {
  const shared = changes.find(({ file }) => REACHES_EVERY_TEST.test(file));
  if (shared) return `${shared.file} changed, which any test can depend on`;
  const helpers = helpersIn(changes);
  const preloaded = helpers.length > 0 ? preloadUses(root, helpers) : new Set();
  const loaded = helpers.find((file) => preloaded.has(path.join(root, file)));
  if (loaded) return `${loaded} changed, which bunfig.toml's preload loads for every test`;
  const loose = changes.find(({ file }) => /^src\/[^/]+$/.test(file));
  return loose && `${loose.file} changed, which is in no module`;
}

function testFiles(folder: string, root: string): string[] {
  if (!existsSync(path.join(root, folder))) return [];
  return [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync(path.join(root, folder))].map((file) => `${folder}/${file}`);
}

/** The tests/unit folder that tests the module `file` is in, if it is in one. */
function moduleTests(file: string): string | undefined {
  const name = /^src\/([^/]+)\//.exec(file)?.[1] ?? /^(scripts|prompts)\//.exec(file)?.[1];
  return name && `${UNIT}/${name}`;
}

/** As moduleTests, but the part's own folder for a file in a part, with tests, of a module in `split`. */
function partTests(file: string, root: string, split: string[]): string | undefined {
  const [, name, part] = /^src\/([^/]+)\/([^/]+)\//.exec(file) ?? [];
  const folder = `${UNIT}/${name}/${part}`;
  return name && split.includes(name) && testFiles(folder, root).length > 0 ? folder : moduleTests(file);
}

/** The test files beside the part folders among `folders`, which run with any part. */
function testsBesideParts(folders: string[], root: string): string[] {
  const modules = SPLIT_MODULES.map((name) => `${UNIT}/${name}`).filter((module) => folders.some((folder) => path.posix.dirname(folder) === module));
  return modules.flatMap((module) => testFiles(module, root).filter((test) => path.posix.dirname(test) === module));
}

// Unused and type-only imports are dropped, as `bun test --changed` drops them.
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", trimUnusedImports: true }),
  tsx: new Bun.Transpiler({ loader: "tsx", trimUnusedImports: true }),
};

function transpilerFor(file: string): Bun.Transpiler | undefined {
  if (!SCRIPT_CODE.test(file)) return undefined;
  return file.endsWith("sx") ? transpilers.tsx : transpilers.ts;
}

/** The relative paths `file` imports, as written. Throws when it does not parse. */
function relativeImports(file: string): string[] {
  const transpiler = transpilerFor(file);
  if (!transpiler) return [];
  return transpiler
    .scanImports(readFileSync(file, "utf8").replace(/^#![^\r\n]*/, ""))
    .map((found) => found.path)
    .filter((found) => found.startsWith("."));
}

/** `read`, with its answer kept for each file: no file changes while the tests are picked, and each fallback asks again. */
function once<Answer>(read: (file: string) => Answer): (file: string) => Answer {
  const answers = new Map<string, Answer>();
  return (file) => {
    if (!answers.has(file)) answers.set(file, read(file));
    return answers.get(file)!;
  };
}

/** The files `file` imports. One that is not there, as one a build makes or one the change deleted, is named by its path: the others still count. */
const resolvedImports = once((file: string): string[] =>
  relativeImports(file).map((each) => {
    try {
      return Bun.resolveSync(each, path.dirname(file));
    } catch {
      return path.resolve(path.dirname(file), each);
    }
  }));

const importsOf = once((file: string): string[] => {
  try {
    return resolvedImports(file);
  } catch {
    return [];
  }
});

/** The code of `file` without its comments, which name files without using them. */
const codeOf = once((file: string): string => {
  const transpiler = transpilerFor(file);
  if (!transpiler || !existsSync(file)) return "";
  const text = readFileSync(file, "utf8");
  try {
    return transpiler.transformSync(text);
  } catch {
    // A file that does not parse: its comments count too, which only adds tests.
    return text;
  }
});

function helperFiles(root: string): string[] {
  const folder = path.join(root, HELPERS);
  if (!existsSync(folder)) return [];
  return [...new Bun.Glob("**/*.{ts,tsx}").scanSync(folder)].map((helper) => HELPERS + helper);
}

function namedHelpers(code: string, helpers: string[]): string[] {
  return helpers.filter((helper) => {
    const name = path.basename(helper).replaceAll(".", "\\.");
    // The name starts a string, or follows lib/, ./, ../ or ${...}/. Another folder means another file.
    return new RegExp(`(?:(?<=["'\`])|(?<=(?<![\\w-])(?:lib|\\.|\\.\\.|[^/"'\`]*\\})/))${name}(?![\\w-])`).test(code);
  });
}

/** The files `file` imports, and the helpers under tests/lib that a string in it names, to start or read by path: those there, and the `changed` ones, which may be deleted. */
function usesOf(file: string, root: string, changed: string[] = []): string[] {
  const code = codeOf(file);
  if (!code) return [];
  const named = namedHelpers(code, [...helperFiles(root), ...changed]);
  return [...importsOf(file), ...named.map((helper) => path.join(root, helper))];
}

/** What `start` uses, itself or through other files under tests/, as `read` reads one file. */
function* reachedFrom(start: string, root: string, read: (file: string) => string[]): Generator<string, void> {
  const tests = path.join(root, "tests") + path.sep;
  // A Set is walked in the order added, the files added on the way included.
  const reached = new Set([start]);
  for (const file of reached) {
    for (const used of read(file)) {
      yield used;
      if (used.startsWith(tests)) reached.add(used);
    }
  }
}

/** The files bunfig.toml's preload loads, and all they use. */
function preloadUses(root: string, changed: string[]): Set<string> {
  const config = path.join(root, "bunfig.toml");
  if (!existsSync(config)) return new Set();
  const { test } = Bun.TOML.parse(readFileSync(config, "utf8")) as { test?: { preload?: string | string[] } };
  const preloads = [test?.preload ?? []].flat().map((file) => path.join(root, file));
  return new Set(preloads.flatMap((file) => [file, ...reachedFrom(file, root, (from) => usesOf(from, root, changed))]));
}

/**
 * The unit test files that use each changed file under tests/ that is no test. One that is not code counts as used with
 * any file beside it, since a helper can build its name. With `direct`, only the tests that use it themselves.
 */
function usersOf(changes: Change[], root: string, direct = false): Map<string, string[]> {
  const support = changes.map(({ file }) => file).filter((file) => file.startsWith("tests/") && !TEST_FILE.test(file));
  const users = new Map(support.map((file) => [file, [] as string[]]));
  if (support.length === 0) return users;
  const helpers = helpersIn(changes);
  const read = new Map<string, string[]>();
  const uses = (file: string) => read.get(file) ?? read.set(file, usesOf(file, root, helpers)).get(file)!;
  for (const test of testFiles(UNIT, root)) {
    const start = path.join(root, test);
    const reached = new Set(direct ? uses(start) : reachedFrom(start, root, uses));
    const folders = new Set([...reached].map((file) => path.dirname(file)));
    for (const [file, tests] of users) {
      const at = path.join(root, file);
      if (CODE.test(file) ? reached.has(at) : folders.has(path.dirname(at))) tests.push(test);
    }
  }
  return users;
}

const inside = (file: string, folders: string[]): boolean => folders.some((folder) => file === folder || file.startsWith(`${folder}/`));

/**
 * The users of the changed helpers in `folders`, those the rest of the change selects, and in tests/unit/lib when no
 * module changed. A line counts them and the others. With `direct`, what usersOf gives for the tests that use a helper
 * themselves, only those count for each helper that has one to run.
 */
function testsOfHelpers(changes: Change[], folders: string[], orders: Orders, direct?: Map<string, string[]>): string[] {
  const helpers = helpersIn(changes);
  if (helpers.length === 0) return [];
  const near = changes.some(({ file }) => moduleTests(file)) ? folders : [...folders, `${UNIT}/lib`];
  const runs = (test: string) => orders.run.includes(test) || (inside(test, near) && !orders.leftOut.includes(test));
  const usersFor = (helper: string) => {
    const themselves = direct?.get(helper) ?? [];
    return themselves.some(runs) ? themselves : (orders.users.get(helper) ?? []);
  };
  const users = [...new Set(helpers.flatMap(usersFor))];
  const run = users.filter(runs);
  say(`${helpers.join(", ")} changed: ${run.length} test files under ${UNIT} that use it run, and ${users.length - run.length} in other modules are left out.`);
  return run;
}

/** Between two string arguments, as the transpiler prints them: it keeps backticks and can break a line. */
const NEXT_STRING = "[\"'`]\\s*,\\s*[\"'`]";

/** A pattern for code that names one of `files`: its path in one string, or joined from several, with at most one middle segment a variable. */
function namePattern(files: string[]): RegExp {
  const paths = (separator: string, variable: string) =>
    files
      .flatMap((file) => {
        const segments = file.split("/").map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const middle = segments.slice(1, -1).map((_, i) => `${segments.slice(0, i + 1).join(separator)}${variable}${segments.slice(i + 2).join(separator)}`);
        return [segments.join(separator), ...middle];
      })
      .join("|");
  // The path starts a string or a word in one, after any ../, or follows ${...}/. Another folder before or after it means another file.
  const start = "(?:(?<=[\"'`]/|\\}/)|(?<![\\w./-]))(?:\\.\\.?/)*";
  const end = "(?![\\w/-]|\\.\\w)";
  const template = "\\$\\{[^}]*\\}";
  const whole = `${start}(?:${paths("/", `/${template}/`)})${end}`;
  const either = `(?:/|${NEXT_STRING})`;
  const argument = "[\"'`]\\s*,\\s*[A-Za-z_$][\\w$.?[\\]]*\\s*,\\s*[\"'`]";
  // In a join, a string argument before the path, other than one that ends in .. or ${...}, or one after it is another folder.
  const joined = `(?<!(?<![\"'\`/]\\.\\.?|\\})${NEXT_STRING})${start}(?:${paths(either, `(?:${either}${template}${either}|${argument})`)})${end}(?!${NEXT_STRING})`;
  return new RegExp(`${whole}|${joined}`);
}

interface Constant {
  name: string;
  exported: boolean;
  /** Every word of its initializer. */
  words: string[];
}

/** An initializer that is a function, whose parameters can hold one level of parentheses. */
const FUNCTION = /^(?:async\s*)?(?:function\b|[\w$]+\s*=>|\((?:[^()]|\([^()]*\))*\)\s*=>)/;

/** The top-level constants of `code` that are not functions. The transpiler starts each top-level statement, and nothing nested, at a line's start. */
function constantsOf(code: string): Constant[] {
  return code.split(/^(?=(?:export|import|const|let|var|function|async|class)\b)/m).flatMap((statement) => {
    const [head, exported, name] = /^(export )?const ([\w$]+) = /.exec(statement) ?? [];
    const value = statement.slice(head?.length);
    return name && !FUNCTION.test(value) ? [{ name, exported: exported !== undefined, words: value.match(/[\w$]+/g) ?? [] }] : [];
  });
}

/**
 * The exported names that carry the text of one of `files`: all that a file under src/ which imports it exports, and each
 * exported constant under src/ built from one of those, through any number of constants. A function that uses one is not
 * followed, as that would reach most of the engine.
 */
function valuesBuiltFrom(files: string[], root: string): Set<string> {
  const targets = new Set(files.map((file) => path.join(root, file)));
  const sources = existsSync(path.join(root, "src")) ? [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(root)].map((file) => path.join(root, file)) : [];
  const values = new Set<string>();
  for (const source of sources.filter((file) => importsOf(file).some((used) => targets.has(used)))) {
    // A default export has no name of its own.
    for (const name of transpilers.tsx.scan(codeOf(source)).exports) if (name !== "default") values.add(name);
  }
  if (values.size === 0) return values;
  // One that is not exported counts in its own file only.
  const modules = sources.map((file) => ({ constants: constantsOf(codeOf(file)), own: new Set<string>() }));
  for (let before = -1, size = 0; size !== before; ) {
    before = size;
    for (const { constants, own } of modules) {
      for (const { name, exported, words } of constants) {
        if (words.some((word) => values.has(word) || own.has(word))) (exported ? values : own).add(name);
      }
    }
    size = modules.reduce((total, { own }) => total + own.size, values.size);
  }
  return values;
}

/**
 * The unit test files that name a changed file that is not code by its path, or an exported value built from it, themselves
 * or through files under tests/, and a line that says how many. The path of a file at the repo's top counts for none: tests
 * write files of such a bare name, as README.md, in projects of their own.
 */
function testsThatName(changes: Change[], root: string): string[] {
  const files = changes.map(({ file }) => file).filter((file) => !CODE.test(file) && !file.startsWith(HELPERS));
  const inFolders = files.filter((file) => file.includes("/"));
  const values = valuesBuiltFrom(files, root);
  if (inFolders.length === 0 && values.size === 0) return [];
  const named = inFolders.length > 0 ? namePattern(inFolders) : undefined;
  const names = (code: string) => named?.test(code) || (code.match(/[\w$]+/g) ?? []).some((word) => values.has(word));
  const users = testsWhoseCode(names, testFiles(UNIT, root), root);
  if (users.length > 0) say(`${users.length} test files under ${UNIT} name a changed file that is not code, or a value built from it.`);
  return users;
}

/** Those of `among` whose code, or that of a file under tests/ they use, `names` accepts. */
function testsWhoseCode(names: (code: string) => boolean | undefined, among: string[], root: string): string[] {
  const read = new Map<string, { uses: string[]; names: boolean | undefined }>();
  const reading = (file: string) => read.get(file) ?? read.set(file, { uses: usesOf(file, root), names: names(codeOf(file)) }).get(file)!;
  const tests = path.join(root, "tests") + path.sep;
  return among.filter((test) => {
    const start = path.join(root, test);
    if (reading(start).names) return true;
    return reachedFrom(start, root, (file) => reading(file).uses).some((file) => file.startsWith(tests) && reading(file).names);
  });
}

/**
 * The test files of `folder` that import no file of the module it tests, for a part the whole module it is in,
 * themselves or through helpers under tests/. `bun test --changed` can never select them for a change to that module.
 */
function testsByPath(folder: string, root: string): string[] {
  const name = folder.split("/")[2]!;
  const source = path.join(root, name === "scripts" || name === "prompts" ? name : `src/${name}`) + path.sep;
  return testFiles(folder, root).filter((test) => !reachedFrom(path.join(root, test), root, importsOf).some((file) => file.startsWith(source)));
}

interface Orders {
  run: string[];
  leftOut: string[];
  /** What usersOf gives for the change. */
  users: Map<string, string[]>;
}

/** Which of ORDER_TESTS a change runs: all for a change to src/syncer, else each that changed itself or uses a changed file under tests/ that only they use. */
function orderTests(changes: Change[], root: string): Orders {
  const users = usersOf(changes, root);
  const there = ORDER_TESTS.filter((test) => existsSync(path.join(root, test)));
  if (changes.some(({ file }) => file.startsWith("src/syncer/"))) return { run: there, leftOut: [], users };
  const own = [...users.values()].filter((tests) => tests.every((test) => ORDER_TESTS.includes(test))).flat();
  const run = there.filter((test) => own.includes(test) || changes.some(({ file }) => file === test));
  return { run, leftOut: there.filter((test) => !run.includes(test)), users };
}

/** Says which of ORDER_TESTS the whole change leaves out. */
function reportLeftOut({ leftOut }: Orders): void {
  if (leftOut.length > 0) say(`left out ${leftOut.join(", ")}: neither src/syncer nor what only they use changed.`);
}

/** Keeps bun from running `files` within the folders it is given. */
const ignoring = (files: string[]): string[] => files.map((file) => `--path-ignore-patterns=${file}`);

interface Selection {
  /** Run as far as `--changed` selects. */
  narrowed: string[];
  /** Left out of the narrowed run, so that none runs twice. */
  byPath: string[];
  /** Run whole, but for the order tests left out. */
  whole: string[];
}

function select(changes: Change[], root: string, orders: Orders, split: string[]): Selection {
  const narrowed = new Set<string>();
  const whole = new Set<string>();
  for (const { file, deleted } of changes) {
    const tests = partTests(file, root, split);
    if (tests === DASHBOARD) whole.add(tests);
    else if (tests && (deleted || SHELL_SCRIPT.test(file))) {
      // `bun test --changed` drops a deleted file, so the tests that used it are not known.
      say(`running all of ${tests}: ${file} ${deleted ? "was deleted or moved" : "is a shell script, which no test imports"}.`);
      whole.add(tests);
    } else if (tests) narrowed.add(tests);
    // A helper or fixture is often spawned or read by path: run the tests beside it.
    if (file.startsWith(`${UNIT}/`) && !TEST_FILE.test(file) && !file.endsWith(".md")) {
      let folder = path.posix.dirname(file);
      while (folder !== UNIT && testFiles(folder, root).length === 0) folder = path.posix.dirname(folder);
      whole.add(folder);
    }
  }
  // A changed test file always runs, even one whose module did not change.
  for (const { file } of changes) {
    if (file.startsWith(`${UNIT}/`) && TEST_FILE.test(file) && !inside(file, [...narrowed, ...whole])) whole.add(file);
  }
  const present = (target: string) => existsSync(path.join(root, target));
  const holding = [...narrowed, ...whole];
  const isOutermost = (target: string) => !holding.some((other) => other !== target && inside(target, [other]));
  const folders = [...narrowed].filter((folder) => !whole.has(folder) && isOutermost(folder));
  // Folders inside a narrowed one that run whole, as a part with a deleted file beside a change to the entry file.
  const nested = [...whole].filter((target) => inside(target, folders)).flatMap((target) => testFiles(target, root));
  const beside = testsBesideParts(holding, root);
  // A set: a test can be a by-path test of its module, use a changed helper and name a changed file.
  const byPath = [...new Set([...folders.flatMap((folder) => testsByPath(folder, root)), ...beside, ...testsOfHelpers(changes, [...holding, ...beside], orders), ...testsThatName(changes, root), ...orders.run])].filter((file) => !orders.leftOut.includes(file));
  for (const file of byPath) if (!inside(file, [...whole])) whole.add(file);
  const leftOut = [...new Set([...byPath, ...nested])];
  return {
    // A folder with no test left would fail bun's run.
    narrowed: folders.filter((folder) => testFiles(folder, root).some((file) => !leftOut.includes(file) && !orders.leftOut.includes(file))),
    byPath: leftOut,
    whole: [...whole].filter((target) => present(target) && ![...whole].some((other) => other !== target && inside(target, [other]))),
  };
}

/** Whether `test` is one of the changed files or imports one, through any files: what `bun test --changed` asks. */
function reachesChange(test: string, changed: ReadonlySet<string>, read = importsOf): boolean {
  const reached = new Set([test]);
  for (const file of reached) {
    if (changed.has(file)) return true;
    for (const used of read(file)) reached.add(used);
  }
  return false;
}

/** The changes since `base` that are the branch's own, not brought in by a merge of dev, when `base` is a commit of the branch; undefined when it is in dev, or git cannot tell. */
function fixSince(base: string, tip: string, changes: Change[], root: string): Change[] | undefined {
  // Exit code 1 is git's no; any other but 0 is an error, such as no origin/dev.
  if (spawnSync("git", ["merge-base", "--is-ancestor", base, DEV], { cwd: root }).status !== 1) return undefined;
  const fork = spawnSync("git", ["merge-base", DEV, tip], { cwd: root, encoding: "utf8" });
  if (fork.status !== 0) return undefined;
  const own = new Set(changesBetween([fork.stdout.trim(), tip], root).map(({ file }) => file));
  return changes.filter(({ file }) => own.has(file));
}

/** The files that import each file, over the code files of `tree` that are no tests. */
function importersIn(tree: string): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(tree)) {
    if (TEST_FILE.test(file)) continue;
    const importer = path.join(tree, file);
    for (const used of new Set(importsOf(importer))) importers.set(used, [...(importers.get(used) ?? []), importer]);
  }
  return importers;
}

/** The tests that `testsOf` gives for the files that import `file` or, when it gives none, for those that import these, and so on outwards; none when no step has a test. */
function nearestTests(file: string, importers: Map<string, string[]>, testsOf: (file: string) => string[]): string[] {
  const seen = new Set([file]);
  for (let step = [file]; step.length > 0; ) {
    step = [...new Set(step.flatMap((each) => importers.get(each) ?? []))].filter((each) => !seen.has(each));
    for (const each of step) seen.add(each);
    const tests = [...new Set(step.flatMap(testsOf))];
    if (tests.length > 0) return tests;
  }
  return [];
}

/**
 * The unit test files that `changes` touch directly: changed themselves, importing, naming or using a changed file
 * themselves, or named after one. A changed code file that touches none adds the tests of the nearest files that import
 * it; one that no importer's test reaches, or that is deleted or not code, adds its wide pick. A line names each.
 */
function testsTouched(changes: Change[], tree: string, orders: Orders, split: string[]): string[] {
  const tests = testFiles(UNIT, tree)
    .filter((test) => !orders.leftOut.includes(test))
    .map((test) => ({ test, code: codeOf(path.join(tree, test)), imports: new Set(importsOf(path.join(tree, test))) }));
  const users = usersOf(changes, tree, true);
  const files = [...new Bun.Glob("**/*").scanSync({ cwd: tree, dot: true })];
  const touchedBy = (file: string): string[] => {
    const stem = moduleTests(file) && `${UNIT}/${file.slice(0, file.length - path.extname(file).length).replace(/^src\//, "")}`;
    const isNamedAfter = (test: string) => stem !== undefined && test.startsWith(stem) && !test.slice(stem.length).includes("/");
    // As in testsThatName, the bare name of a file at the repo's top counts for none.
    const name = file.includes("/") ? namePattern([file]) : undefined;
    // Every form of the path ends in it, and to look for it first is far quicker than the pattern.
    const last = path.posix.basename(file);
    // A test can join the path from a constant, so its last string alone names the file, unless the tip has another file of that name.
    const isUniqueName = name !== undefined && files.every((each) => (path.posix.basename(each) === last) === (each === file));
    const endsWithName = isUniqueName ? new RegExp(`["'\`/]${last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`) : undefined;
    const using = users.get(file) ?? [];
    return tests.filter(({ test, code, imports }) => test === file || isNamedAfter(test) || imports.has(path.join(tree, file)) || using.includes(test) || (code.includes(last) && (name?.test(code) || endsWithName?.test(code)))).map(({ test }) => test);
  };
  // Those that use a changed helper under tests/lib are kept to the changed modules, by testsOfHelpers.
  const folders = changes.flatMap(({ file }) => partTests(file, tree, split) ?? []);
  const touched = new Set(testsOfHelpers(changes, [...folders, ...testsBesideParts(folders, tree)], orders, users));
  const untouched = changes.filter(({ file }) => {
    if (file.startsWith(HELPERS)) return false;
    const found = touchedBy(file);
    for (const test of found) touched.add(test);
    return found.length === 0;
  });
  if (untouched.length === 0) return [...touched];
  const importers = importersIn(tree);
  for (const change of untouched) {
    const { file, deleted } = change;
    const nearest = deleted || !CODE.test(file) ? [] : nearestTests(path.join(tree, file), importers, (each) => touchedBy(path.relative(tree, each)));
    const found = nearest.length > 0 ? nearest : widePick([change], tree, orderTests([change], tree), split);
    for (const test of found) touched.add(test);
    if (found.length > 0) say(`no unit test touches ${file} directly, so its ${nearest.length > 0 ? "nearest tests run, those of the files that import it" : "wide pick runs"}: ${found.length} test files.`);
  }
  return [...touched];
}

/** The unit test files that `changes` reach, read from `tree`. `--changed` compares with the checked-out files, so the narrowing is done here. */
function widePick(changes: Change[], tree: string, orders: Orders, split: string[]): string[] {
  const { narrowed, byPath, whole } = select(changes, tree, orders, split);
  const changed = new Set(changes.map(({ file }) => path.join(tree, file)));
  const near = narrowed.flatMap((folder) => testFiles(folder, tree)).filter((test) => !byPath.includes(test) && reachesChange(path.join(tree, test), changed));
  const all = whole.flatMap((target) => (TEST_FILE.test(target) ? [target] : testFiles(target, tree)));
  return [...new Set([...near, ...all])].filter((test) => !orders.leftOut.includes(test));
}

/**
 * The test files that `changes` reach or, when `direct`, touch directly, tests/lint's included, read from `tree`, a checkout
 * of the tip. `split` holds the modules whose parts count as modules.
 */
function testsReached(changes: Change[], tree: string, direct: boolean, split = SPLIT_MODULES): string[] {
  const always = testFiles("tests/lint", tree);
  const orders = orderTests(changes, tree);
  reportLeftOut(orders);
  const reason = reasonForAll(changes, tree);
  if (reason) {
    say(`running all of ${UNIT}: ${reason}.`);
    return [...always, ...testFiles(UNIT, tree).filter((test) => !orders.leftOut.includes(test))];
  }
  return [...always, ...(direct ? testsTouched : widePick)(changes, tree, orders, split)];
}

/**
 * The unit tests that --deep adds to the first pick: those it would give too if no module were split.
 * After a merge, also the wide unit pick and unit tests that reach the change by import in any module.
 */
function testsAdded(changes: Change[], tree: string, direct: boolean, afterMerge: boolean): string[] {
  const first = new Set(quietly(() => testsReached(changes, tree, direct)));
  const ofParts = quietly(() => testsReached(changes, tree, direct, [])).filter((test) => !first.has(test));
  say(`the other parts of ${SPLIT_MODULES.map((name) => `src/${name}`).join(", ")} that the change reaches add ${ofParts.length} unit test files.`);
  if (!afterMerge) return ofParts;

  const wideUnits = [...first].filter((test) => test.startsWith(`${UNIT}/`));
  say(`the wide pick adds ${wideUnits.length} unit test files after the merge because the queue's selection may differ.`);
  const { leftOut } = orderTests(changes, tree);
  const picked = new Set([...first, ...ofParts, ...leftOut]);
  const changed = new Set(changes.map(({ file }) => path.join(tree, file)));
  const importers = testFiles(UNIT, tree).filter((test) => !picked.has(test) && reachesChange(path.join(tree, test), changed));
  say(`transitive imports add ${importers.length} more unit test files.`);
  return [...wideUnits, ...ofParts, ...importers];
}

/** The same CLI selection for deep reviews, after a merge, and the required queue check. */
function reasonForCli(changes: Change[], tests: string[], tree: string, shared?: string): string | undefined {
  if (tests.length === 0 || changes.length === 0) return undefined;
  if (shared) return shared;
  const runtime = changes.find(({ file }) => inside(file, CLI_RUNTIME_PATHS) || (inside(file, [`${UNIT}/cli`]) && !TEST_FILE.test(file)));
  if (runtime) return `${runtime.file} is a CLI input`;

  const changed = new Map<string, string>();
  for (const { file, deleted } of changes) {
    const full = path.join(tree, file);
    changed.set(full, file);
    if (deleted && SCRIPT_CODE.test(file)) {
      changed.set(full.replace(SCRIPT_CODE, ""), file);
      if (path.basename(full.replace(SCRIPT_CODE, "")) === "index") changed.set(path.dirname(full), file);
    }
  }
  // A test can start these files by path, so an import graph rooted at the test misses them.
  const fixtures = [CLI, `${UNIT}/cli`].filter((folder) => existsSync(path.join(tree, folder))).flatMap((folder) =>
    [...new Bun.Glob("**/*").scanSync(path.join(tree, folder))]
      .filter((file) => SCRIPT_CODE.test(file) && !file.replace(SCRIPT_CODE, "").endsWith(".test"))
      .map((file) => `${folder}/${file}`));
  const reached = new Set(["src/cli/index.ts", ...tests, ...fixtures].map((file) => path.join(tree, file)));
  const helpers = [...new Set([...helperFiles(tree), ...helpersIn(changes)])];
  const paths = changes.map(({ file }) => file).filter((file) => file.includes("/"));
  const named = paths.length > 0 ? namePattern(paths) : undefined;
  for (const file of reached) {
    const match = changed.get(file);
    if (match) return `${match} is in the CLI dependency graph`;
    if (!file.startsWith(tree + path.sep) || !existsSync(file)) continue;
    const relative = path.relative(tree, file);
    try {
      for (const used of resolvedImports(file)) reached.add(used);
    } catch {
      return `${relative} could not be read for CLI dependency selection`;
    }
    if (!relative.startsWith("tests/")) continue;
    const code = codeOf(file);
    if (named?.test(code)) return `${relative} names a changed file`;
    for (const helper of namedHelpers(code, helpers)) reached.add(path.join(tree, helper));
  }
  return undefined;
}

/** Why script changes select all non-CLI deep tests. */
function reasonForDeepScripts(changes: Change[], tests: string[], tree: string): string | undefined {
  const scripts = changes.map(({ file }) => file).filter((file) => file.startsWith("scripts/"));
  if (scripts.length === 0) return undefined;
  const changed = new Set(scripts.map((file) => path.join(tree, file)));
  const named = namePattern(scripts);
  const user = tests.find((test) => reachesChange(path.join(tree, test), changed)) ?? testsWhoseCode((code) => named.test(code), tests, tree)[0];
  return user && `${user} uses a changed file under scripts/`;
}

/** The deep tests that `changes` select, by folder, and a line that names the folders left out. */
function deepTests(changes: Change[], tree: string): string[] {
  const integration = testFiles(INTEGRATION, tree);
  const workflow = testFiles(WORKFLOW, tree);
  const shared = reasonForAll(changes, tree);
  if (shared) {
    say(`running all of ${INTEGRATION} and ${WORKFLOW}: ${shared}.`);
    return [...integration, ...workflow];
  }
  const cli = integration.filter((test) => inside(test, [CLI]));
  const other = integration.filter((test) => !inside(test, [CLI]));
  const reason = reasonForDeepScripts(changes, [...other, ...workflow], tree);
  const modules = changes.flatMap(({ file }) => /^(?:src|tests\/integration)\/([^/]+)\//.exec(file)?.[1] ?? []);
  const folders = modules.map((name) => `${INTEGRATION}/${name}`);
  const run = [...workflow, ...other.filter((test) => reason || path.posix.dirname(test) === INTEGRATION || inside(test, folders))];
  if (reason) say(`running the non-CLI deep tests: ${reason}.`);
  const cliReason = reasonForCli(changes, cli, tree);
  if (cliReason) {
    say(`running ${CLI}: ${cliReason}.`);
    run.push(...cli);
  }
  const leftOut = new Set(integration.filter((test) => !run.includes(test)).map((test) => test.split("/").slice(0, 3).join("/")));
  if (leftOut.size > 0) say(`left out ${[...leftOut].sort().join(", ")}: no file of theirs or of the modules they test changed. They run at the rc tag.`);
  return run;
}

/** The tests that the change from `base` to `tip` reaches, or touches directly when `base` is not in dev, or, when `deep`, those it selects of the deep layers and those testsAdded gives, picked from the files of `tip` whatever is checked out. */
function testsBetween(base: string, tip: string, root: string, { deep, afterMerge }: { deep: boolean; afterMerge: boolean }): string[] {
  // The real path, as imports resolve to it.
  const scratch = realpathSync(mkdtempSync(path.join(queueScratch ?? tmpdir(), "tmb-test-changed-tip-")));
  try {
    const tree = path.join(scratch, "tree");
    // An index of its own, so the checkout's is not touched.
    const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
    git(["read-tree", tip], root, env);
    git(["checkout-index", "--all", `--prefix=${tree}/`], root, env);
    const changes = changesBetween([base, tip], root);
    // After a merge, select from the entire push even if a local dev ref has fallen behind.
    const fix = afterMerge ? undefined : fixSince(base, tip, changes, root);
    if (deep) return [...deepTests(changes, tree), ...testsAdded(fix ?? changes, tree, fix !== undefined, afterMerge)].sort();
    if (fix) say(`narrow pick: ${base} is not in origin/dev, so only the tests that the fix since it touches directly run here. The merge queue runs all those of the changed modules and engine parts, and the run after a merge runs the affected unit tests across modules.`);
    return testsReached(fix ?? changes, tree, fix !== undefined).sort();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The arguments that run `args` beside each other. */
function parallel(args: string[], workers = process.env.TMB_TEST_PARALLEL): string[] {
  return ["test", workers ? `--parallel=${workers}` : "--parallel", ...args];
}

/** Runs `bun test` and returns its exit code, null when a signal ended it. */
function bunTest(args: string[], root: string, workers?: string): number | null {
  const command = parallel(args, workers);
  console.log(`$ bun ${command.join(" ")}`);
  return spawnSync(process.execPath, command, { cwd: root, stdio: "inherit" }).status;
}

/** Runs the same selection with a temporary report for the local queue check. */
function queueTest(args: string[], root: string, files?: string[], workers?: string, retryArgs?: string[]): number {
  if (!queueScratch) return bunTest(args, root, workers) === 0 ? 0 : 1;
  const scratch = mkdtempSync(path.join(queueScratch, "retry-"));
  try {
    return bunReported(args, root, path.join(scratch, "initial.xml"), files, workers, retryArgs);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Runs bun with `command` and returns its exit code, null when a signal ended it, and its output, kept in a file in `scratch` as it runs. */
function bunOutput(command: string[], root: string, scratch: string): { status: number | null; output: string } {
  const log = path.join(scratch, "output.txt");
  console.log(`$ bun ${command.join(" ")}`);
  const out = openSync(log, "w");
  const { status } = spawnSync(process.execPath, command, { cwd: root, stdio: ["inherit", out, out] });
  closeSync(out);
  return { status, output: readFileSync(log, "utf8") };
}

const ROOT_END = "</testsuites>";

/** The name bun 1.5 gives an error outside of any test, such as a file that crashes on load. */
const UNHANDLED = "(unhandled error)";

/** With more failed files than this the branch is broken, not the machine busy: none is tried again. */
const TRIED_AGAIN_LIMIT = 20;
/** How many of its last output lines are shown for a file that failed both times. */
const OUTPUT_LINES = 40;

/** Each test of a JUnit report, or undefined when the report does not parse. */
function testsIn(xml: string): { key: string; file?: string; failed: boolean }[] | undefined {
  try {
    const { outcomes, origins } = parseJunit(xml);
    return Object.entries(outcomes).map(([key, outcome]) => ({ key, file: origins[key]?.file, failed: outcome === "failed" }));
  } catch (error) {
    if (error instanceof JunitParseError) return undefined;
    throw error;
  }
}

/** The report without the tests that `drops` picks. */
function withoutTests(xml: string, drops: (key: string, file: string) => boolean): string {
  return xml.replace(/<testcase(?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*(?:\/>|>[\s\S]*?<\/testcase>)/g, (testcase) => {
    const [only] = testsIn(`<testsuites>${testcase}${ROOT_END}`) ?? [];
    return only?.file && drops(only.key, only.file) ? "" : testcase;
  });
}

/** The report with `suites` added at its end. */
function withSuites(xml: string, suites: string): string {
  const end = xml.lastIndexOf(ROOT_END);
  return xml.slice(0, end) + suites + xml.slice(end);
}

/**
 * Puts in the JUnit report at `target` one failing test for each of `files` that did not load. Bun 1.4 leaves such a file
 * out, and writes no report when every file is one; bun 1.5 reports only tests named UNHANDLED for it, which this one
 * replaces. Leaves a report that does not parse as it is.
 */
function reportNotLoaded(target: string, files: string[]): void {
  const xml = existsSync(target) ? readFileSync(target, "utf8") : `<testsuites>${ROOT_END}\n`;
  const tests = testsIn(xml);
  if (!tests) return;
  // A file with a test of its own did load, so an error outside its tests keeps bun's name.
  const loaded = new Set(tests.flatMap(({ key, file }) => (key.endsWith(UNHANDLED) ? [] : [file])));
  const missing = files.filter((file) => !loaded.has(file));
  if (missing.length === 0) return;
  console.log(`test:changed: ${missing.join(", ")} did not load, which counts as a failing test for each.`);
  const suites = missing.map((file) => {
    const name = Bun.escapeHTML(file);
    return `<testsuite name="${name}" file="${name}"><testcase name="the test file did not load" file="${name}"><failure message="${name} did not load, so none of its tests has a result"/></testcase></testsuite>\n`;
  });
  const kept = withoutTests(xml, (key, file) => key.endsWith(UNHANDLED) && missing.includes(file));
  writeFileSync(target, withSuites(kept, suites.join("")));
}

/**
 * The files of `files` with an error outside any test, by bun's output, and whether its count at the end holds more errors
 * than those. Bun prints each such error below the name of its file.
 */
function errorsOutsideTests(output: string, files: string[]): { named: string[]; more: boolean } {
  const candidates = new Set(files);
  const lines = Bun.stripANSI(output).split("\n");
  const named: string[] = [];
  let current: string | undefined;
  lines.forEach((line, at) => {
    const header = /^(?:::group::)?(.+):$/.exec(line)?.[1];
    if (header && candidates.has(header)) current = header;
    if (current && line === "# Unhandled error between tests" && /^-+$/.test(lines[at + 1] ?? "")) named.push(current);
  });
  const count = Number(lines.findLast((line) => /^ \d+ errors?$/.test(line))?.trim().split(" ")[0] ?? 0);
  return { named: [...new Set(named)], more: count > named.length };
}

/**
 * Makes the report at `target`, of a run of `files` that failed, hold a failing test for each fault: bun 1.4 leaves out an
 * error outside any test and a file that did not load. Bun 1.5 reports such an error itself, as a test named UNHANDLED.
 * Leaves a report that does not parse as it is.
 */
function reportFaults(target: string, files: string[], output: string, candidates = files): void {
  const read = (): string => (existsSync(target) ? readFileSync(target, "utf8") : `<testsuites>${ROOT_END}\n`);
  const add = (file?: string): void => {
    const name = Bun.escapeHTML(file ?? "an unknown test file");
    const at = file ? ` file="${name}"` : "";
    writeFileSync(target, withSuites(read(), `<testsuite name="${name}"${at}><testcase name="${UNHANDLED}"${at}><failure message="an error outside any test, which the output shows"/></testcase></testsuite>\n`));
  };
  const tests = testsIn(read());
  if (!tests) return;
  const only = files.length === 1 ? files[0] : undefined;
  if (!tests.some(({ key }) => key.endsWith(UNHANDLED))) {
    const { named, more } = errorsOutsideTests(output, candidates);
    named.forEach(add);
    if (more && !(only && named.includes(only))) add(only);
  }
  reportNotLoaded(target, files);
  // The run failed, so a report with no failure would hide it.
  if (!testsIn(read())?.some(({ failed }) => failed)) add(only);
}

/** Runs `file` alone. Returns whether it passed, its report's suites and its output, or undefined when a signal ended it or its report does not parse. */
function runAlone(file: string, root: string, scratch: string, args: string[]): { passed: boolean; suites: string; output: string } | undefined {
  const alone = path.join(scratch, "report.xml");
  rmSync(alone, { force: true });
  const { status, output } = bunOutput(["test", "--reporter=junit", `--reporter-outfile=${alone}`, ...args, `./${file}`], root, scratch);
  if (status === null) return undefined;
  // Bun writes no report for a file without tests, nor for one that ends the process, even with code 0.
  const passed = status === 0 && (existsSync(alone) || /^Ran 0 tests/m.test(output));
  if (!passed) reportFaults(alone, [file], output);
  const xml = existsSync(alone) ? readFileSync(alone, "utf8") : `<testsuites>${ROOT_END}`;
  if (!testsIn(xml)) return undefined;
  const suites = xml.slice(0, xml.lastIndexOf(ROOT_END)).replace(/^[\s\S]*?<testsuites[^>]*>/, "");
  return { passed, suites, output };
}

/**
 * Runs the files that failed in the report at `target` again, one at a time, and puts each one's lone results in the
 * place of its first ones. Returns whether no failure is left: every one passed, and each failure names its file.
 */
function tryAgainAlone(target: string, root: string, args: string[] = []): boolean {
  const tests = existsSync(target) ? testsIn(readFileSync(target, "utf8")) : undefined;
  const files = [...new Set((tests ?? []).flatMap(({ file, failed }) => (failed && file ? [file] : [])))];
  if (files.length === 0) return false;
  if (files.length > TRIED_AGAIN_LIMIT) {
    console.log(`test:changed: ${files.length} test files failed, more than ${TRIED_AGAIN_LIMIT}, so none is tried again alone.`);
    return false;
  }
  console.log(`test:changed: trying each test file that failed again, alone: ${files.join(", ")}.`);
  const passed: string[] = [];
  const scratch = mkdtempSync(path.join(queueScratch ?? tmpdir(), "tmb-test-changed-alone-"));
  try {
    for (const file of files) {
      const lone = runAlone(file, root, scratch, args);
      if (!lone) {
        console.log(`test:changed: ${file} gave no result alone, so its first one stays.`);
        continue;
      }
      const others = withoutTests(readFileSync(target, "utf8"), (_, of) => of === file);
      writeFileSync(target, withSuites(others, lone.suites));
      if (lone.passed) passed.push(file);
      else console.log(`test:changed: ${file} failed alone too. The end of its output:\n${lone.output.trimEnd().split("\n").slice(-OUTPUT_LINES).join("\n")}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (passed.length > 0) console.log(`test:changed: failed beside other test files and passed only alone: ${passed.join(", ")}.`);
  return passed.length === files.length && !tests?.some(({ file, failed }) => failed && !file);
}

/** Runs the selection with a report and retries failed files. Folder selections let Bun narrow the files itself. */
function bunReported(args: string[], root: string, target: string, files?: string[], workers?: string, retryArgs?: string[]): number {
  const scratch = mkdtempSync(path.join(queueScratch ?? tmpdir(), "tmb-test-changed-run-"));
  let run: ReturnType<typeof bunOutput>;
  try {
    run = bunOutput(parallel(["--reporter=junit", `--reporter-outfile=${target}`, ...args], workers), root, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(run.output);
  if (run.status === 0) return 0;
  // A run a signal ended says nothing of the files it did not reach.
  if (run.status === null) return 1;
  const candidates = files ?? args.filter((arg) => arg.startsWith("./")).flatMap((arg) => {
    const name = arg.slice(2);
    return TEST_FILE.test(name) ? [name] : testFiles(name, root);
  });
  reportFaults(target, files ?? [], run.output, candidates);
  return tryAgainAlone(target, root, retryArgs) ? 0 : 1;
}

function options(): { commits: string[]; report?: string; deep: boolean; afterMerge: boolean; cli: boolean } {
  try {
    const { values, positionals } = parseArgs({ args: process.argv.slice(2), options: { report: { type: "string" }, deep: { type: "boolean", default: false }, cli: { type: "boolean", default: false }, "after-merge": { type: "boolean", default: false } }, allowPositionals: true });
    return { commits: positionals, report: values.report, deep: values.deep, cli: values.cli, afterMerge: values["after-merge"] };
  } catch (error) {
    return fail((error as Error).message);
  }
}

function requireCommit(ref: string, what: string, root: string): void {
  const resolved = spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], { cwd: root });
  if (resolved.status !== 0) fail(`the ${what} ref '${ref}' does not resolve to a commit; fetch it, or name one that exists`);
}

const { commits, report, deep, afterMerge, cli } = options();
const [base, tip] = commits;
if (!base) fail("name the base ref, such as: bun run test:changed origin/dev");
if (commits.length > 2) fail("name at most two commits, the base and the tip");
if (report !== undefined && (!tip || !report)) fail("--report takes both commits and a path, such as: bun run test:changed <base> <tip> --report .tmb-pr-tests.xml");
if (deep && !tip) fail("--deep takes both commits, such as: bun run test:changed <base> <tip> --deep");
if (afterMerge && !deep) fail("--after-merge goes with --deep, such as: bun run test:changed <base> <tip> --deep --after-merge");
if (cli && tip) fail("--cli takes one base ref and compares with the working tree");
const root = git(["rev-parse", "--show-toplevel"], process.cwd()).trim();
requireCommit(base, "base", root);
if (tip) {
  requireCommit(tip, "tip", root);
  const reached = testsBetween(git(["merge-base", base, tip], root).trim(), tip, root, { deep, afterMerge });
  const there = reached.filter((file) => existsSync(path.join(root, file)));
  console.log(`test:changed: the change from ${base} to ${tip} ${deep ? "selects" : "reaches"} ${reached.length} test files${deep && !afterMerge ? " that the command without --deep does not run" : ""}, and ${there.length} of them are in this checkout.`);
  const target = report && path.resolve(root, report);
  if (target) {
    mkdirSync(path.dirname(target), { recursive: true });
    // An old report is never read as this run's.
    rmSync(target, { force: true });
  }
  // Without a file named, bun would run the whole suite.
  if (there.length > 0) {
    const paths = there.map((file) => `./${file}`);
    process.exit(target ? bunReported(paths, root, target, there) : queueTest(paths, root, there));
  }
  if (target) writeFileSync(target, `<testsuites>${ROOT_END}\n`);
  process.exit(0);
}
const mergeBase = git(["merge-base", base, "HEAD"], root).trim();
const changes = changesSince(mergeBase, root);

// The bun test runs, cheapest first; a failure stops there.
const runs = [["./tests/lint"]];
const orders = orderTests(changes, root);
reportLeftOut(orders);
const leaveOut = ignoring(orders.leftOut);
const reason = reasonForAll(changes, root);
if (reason) {
  console.log(`test:changed: running all of ${UNIT}: ${reason}.`);
  runs.push([...leaveOut, `./${UNIT}`]);
} else {
  const { narrowed, byPath, whole } = select(changes, root, orders, SPLIT_MODULES);
  if (narrowed.length > 0) runs.push([`--changed=${mergeBase}`, ...ignoring(byPath), ...leaveOut, ...narrowed.map((folder) => `./${folder}`)]);
  if (whole.length > 0) runs.push([...leaveOut, ...whole.map((target) => `./${target}`)]);
  if (runs.length === 1) console.log(`test:changed: with what changed since ${base}, no unit test is selected.`);
}
if (!runs.every((args) => queueTest(args, root) === 0)) process.exit(1);
if (cli) {
  const why = reasonForCli(changes, testFiles(CLI, root), root, reason);
  if (why) {
    say(`running ${CLI}: ${why}.`);
    const timeout = ["--timeout", "60000"];
    const args = [...timeout, ...(queueScratch ? [] : ["--retry=1"]), `./${CLI}`];
    process.exit(queueTest(args, root, undefined, "4", timeout));
  }
  say(`left out ${CLI}: no CLI dependency changed.`);
}
process.exit(0);
