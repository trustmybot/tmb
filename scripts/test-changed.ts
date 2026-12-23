// The tests of the modules a change touches, for a pull request and for a lane:
//
//   bun run test:changed <base ref>
//
// Takes the files changed since the merge base with <base ref>, committed or not, and runs
// tests/lint whole and the unit tests of each changed module. A module is a folder under src/,
// tested by tests/unit/<module>; scripts/ and prompts/ pair with their tests/unit folder the same
// way. Within those folders `bun test --changed` narrows by import graph, and the tests that import
// nothing of their module, which start or read it by path, all run. A changed helper under
// tests/lib also runs the unit tests of any module that use it. It never runs
// tests/integration or tests/workflow. TMB_TEST_PARALLEL lowers bun's number of workers on a
// busy machine.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const UNIT = "tests/unit";
/** Its tests build the paths they import as they run, so `--changed` cannot narrow them. */
const DASHBOARD = `${UNIT}/dashboard`;
const TEST_FILE = /\.test\.tsx?$/;
/** Every unit test can depend on these, and the import graph does not say which. */
const REACHES_EVERY_TEST = /^(package\.json|bun\.lock|bunfig\.toml|(src\/.*\/)?tsconfig[^/]*\.json)$/;
/** The shared test helpers, whose users the script finds itself. */
const HELPERS = "tests/lib/";

/** Run or read by path and never imported, so `--changed` cannot narrow by one. */
const SHELL_SCRIPT = /\.(sh|ps1)$/;

function fail(message: string): never {
  console.error(`test:changed: ${message}`);
  process.exit(1);
}

function git(args: string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) fail(`git ${args.join(" ")} failed: ${result.stderr?.trim() || result.error?.message}`);
  return result.stdout;
}

interface Change {
  file: string;
  deleted: boolean;
}

/** The files that differ from `commit` in the working folder, untracked ones included. */
function changesSince(commit: string, root: string): Change[] {
  // A rename is listed as a delete and an add, so the old path is seen.
  const fields = git(["diff", "--name-status", "--no-renames", "-z", commit], root).split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ file: fields[i + 1]!, deleted: fields[i] === "D" });
  for (const file of git(["ls-files", "--others", "--exclude-standard", "-z"], root).split("\0")) {
    if (file) changes.push({ file, deleted: false });
  }
  return changes;
}

/** Why every unit test must run, or undefined when the changed files say which do. */
function reasonForAll(changes: Change[], root: string): string | undefined {
  const shared = changes.find(({ file }) => REACHES_EVERY_TEST.test(file));
  if (shared) return `${shared.file} changed, which any test can depend on`;
  const preloaded = preloadUses(root);
  for (const { file, deleted } of changes.filter((change) => change.file.startsWith(HELPERS))) {
    if (deleted) return `${file} was deleted or moved, so its users are not known`;
    if (!/\.tsx?$/.test(file)) return `${file} changed, which is not a .ts or .tsx file, so its users are not known`;
    if (preloaded.has(path.join(root, file))) return `${file} changed, which bunfig.toml's preload loads for every test`;
  }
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

// Unused and type-only imports are dropped, as `bun test --changed` drops them.
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", trimUnusedImports: true }),
  tsx: new Bun.Transpiler({ loader: "tsx", trimUnusedImports: true }),
};

/** The files `file` imports by a relative path, as absolute paths. */
function importsOf(file: string): string[] {
  const loader = /\.tsx?$/.exec(file)?.[0].slice(1) as "ts" | "tsx" | undefined;
  if (!loader) return [];
  try {
    return transpilers[loader]
      .scanImports(readFileSync(file, "utf8"))
      .filter((found) => found.path.startsWith("."))
      .map((found) => Bun.resolveSync(found.path, path.dirname(file)));
  } catch {
    // A file that does not parse, or names a missing file: its test runs, and bun reports why.
    return [];
  }
}

/** The files `file` imports, and the helpers under tests/lib that a string in it names, to start or read by path. */
function usesOf(file: string, root: string): string[] {
  const loader = /\.tsx?$/.exec(file)?.[0].slice(1) as "ts" | "tsx" | undefined;
  if (!loader || !existsSync(file)) return [];
  let code = readFileSync(file, "utf8");
  try {
    // Drops the comments, which name helpers without using them.
    code = transpilers[loader].transformSync(code);
  } catch {
    // A file that does not parse: its comments count too, which only adds tests.
  }
  const named = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(path.join(root, HELPERS))].filter((helper) => {
    const name = path.basename(helper).replaceAll(".", "\\.");
    // The name starts a string, or follows lib/, ./, ../ or ${...}/. Another folder means another file.
    return new RegExp(`(?:(?<=["'\`])|(?<=(?<![\\w-])(?:lib|\\.|\\.\\.|[^/"'\`]*\\})/))${name}(?![\\w-])`).test(code);
  });
  return [...importsOf(file), ...named.map((helper) => path.join(root, HELPERS, helper))];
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
function preloadUses(root: string): Set<string> {
  const config = path.join(root, "bunfig.toml");
  if (!existsSync(config)) return new Set();
  const { test } = Bun.TOML.parse(readFileSync(config, "utf8")) as { test?: { preload?: string | string[] } };
  const preloads = [test?.preload ?? []].flat().map((file) => path.join(root, file));
  return new Set(preloads.flatMap((file) => [file, ...reachedFrom(file, root, (from) => usesOf(from, root))]));
}

/** The unit test files that use a changed helper, and a line that says how many. */
function testsOfHelpers(changes: Change[], root: string): string[] {
  const helpers = changes.map(({ file }) => file).filter((file) => file.startsWith(HELPERS));
  if (helpers.length === 0) return [];
  const read = new Map<string, string[]>();
  const uses = (file: string) => read.get(file) ?? read.set(file, usesOf(file, root)).get(file)!;
  const unused = new Set(helpers);
  const users = testFiles(UNIT, root).filter((test) => {
    const reached = new Set(reachedFrom(path.join(root, test), root, uses));
    const used = helpers.filter((helper) => reached.has(path.join(root, helper)));
    for (const helper of used) unused.delete(helper);
    return used.length > 0;
  });
  console.log(`test:changed: ${helpers.join(", ")} changed, which ${users.length} test files under ${UNIT} use.`);
  if (unused.size > 0) console.log(`test:changed: no unit test uses ${[...unused].join(", ")}, which selects none.`);
  return users;
}

/**
 * The test files of `folder` that import no file of the module it tests, themselves or through
 * helpers under tests/. `bun test --changed` can never select them for a change to that module.
 */
function testsByPath(folder: string, root: string): string[] {
  const name = folder.slice(UNIT.length + 1);
  const source = path.join(root, name === "scripts" || name === "prompts" ? name : `src/${name}`) + path.sep;
  return testFiles(folder, root).filter((test) => !reachedFrom(path.join(root, test), root, importsOf).some((file) => file.startsWith(source)));
}

interface Selection {
  /** Run as far as `--changed` selects. */
  narrowed: string[];
  /** Left out of the narrowed run, so that none runs twice. */
  byPath: string[];
  /** Run whole. */
  whole: string[];
}

function select(changes: Change[], root: string): Selection {
  const narrowed = new Set<string>();
  const whole = new Set<string>();
  for (const { file, deleted } of changes) {
    const tests = moduleTests(file);
    if (tests === DASHBOARD) whole.add(tests);
    else if (tests && (deleted || SHELL_SCRIPT.test(file))) {
      // `bun test --changed` drops a deleted file, so the tests that used it are not known.
      console.log(`test:changed: running all of ${tests}: ${file} ${deleted ? "was deleted or moved" : "is a shell script, which no test imports"}.`);
      whole.add(tests);
    } else if (tests) narrowed.add(tests);
    // A helper or fixture is often spawned or read by path: run the tests beside it.
    if (file.startsWith(`${UNIT}/`) && !TEST_FILE.test(file) && !file.endsWith(".md")) {
      let folder = path.posix.dirname(file);
      while (folder !== UNIT && testFiles(folder, root).length === 0) folder = path.posix.dirname(folder);
      whole.add(folder);
    }
  }
  const inside = (file: string, folders: Iterable<string>) => [...folders].some((folder) => file === folder || file.startsWith(`${folder}/`));
  // A changed test file always runs, even one whose module did not change.
  for (const { file } of changes) {
    if (file.startsWith(`${UNIT}/`) && TEST_FILE.test(file) && !inside(file, [...narrowed, ...whole])) whole.add(file);
  }
  const present = (target: string) => existsSync(path.join(root, target));
  const folders = [...narrowed].filter((folder) => !inside(folder, whole));
  // A set: a test can be both a by-path test of its module and a user of a changed helper.
  const byPath = [...new Set([...folders.flatMap((folder) => testsByPath(folder, root)), ...testsOfHelpers(changes, root)])];
  for (const file of byPath) if (!inside(file, whole)) whole.add(file);
  return {
    // A folder with no test left would fail bun's run.
    narrowed: folders.filter((folder) => testFiles(folder, root).some((file) => !byPath.includes(file))),
    byPath,
    whole: [...whole].filter(present),
  };
}

function bunTest(args: string[], root: string): boolean {
  const workers = process.env.TMB_TEST_PARALLEL;
  const command = ["test", workers ? `--parallel=${workers}` : "--parallel", ...args];
  console.log(`$ bun ${command.join(" ")}`);
  return spawnSync(process.execPath, command, { cwd: root, stdio: "inherit" }).status === 0;
}

const [base] = process.argv.slice(2);
if (!base) fail("name the base ref, such as: bun run test:changed origin/dev");
const root = git(["rev-parse", "--show-toplevel"], process.cwd()).trim();
const resolved = spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`], { cwd: root });
if (resolved.status !== 0) fail(`the base ref '${base}' does not resolve to a commit; fetch it, or name one that exists`);
const mergeBase = git(["merge-base", base, "HEAD"], root).trim();
const changes = changesSince(mergeBase, root);

// The bun test runs, cheapest first; a failure stops there.
const runs = [["./tests/lint"]];
const reason = reasonForAll(changes, root);
if (reason) {
  console.log(`test:changed: running all of ${UNIT}: ${reason}.`);
  runs.push([`./${UNIT}`]);
} else {
  const { narrowed, byPath, whole } = select(changes, root);
  const ignored = byPath.map((file) => `--path-ignore-patterns=${file}`);
  if (narrowed.length > 0) runs.push([`--changed=${mergeBase}`, ...ignored, ...narrowed.map((folder) => `./${folder}`)]);
  if (whole.length > 0) runs.push(whole.map((target) => `./${target}`));
  if (runs.length === 1) console.log(`test:changed: with what changed since ${base}, no unit test is selected.`);
}
process.exit(runs.every((args) => bunTest(args, root)) ? 0 : 1);
