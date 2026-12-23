// The tests a change can reach, for a pull request and for a lane:
//
//   bun run test:changed <base ref>
//
// Takes the files changed since the merge base with <base ref>, committed or not, and runs
// tests/lint whole and the tests/unit files that `bun test --changed` selects by import graph.
// What the import graph cannot see is added here. It never runs tests/integration or
// tests/workflow. TMB_TEST_PARALLEL lowers bun's number of workers on a busy machine.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const UNIT = "tests/unit";
const DASHBOARD = `${UNIT}/dashboard`;
const TEST_FILE = /\.test\.tsx?$/;
/** Every unit test can depend on these, and the import graph does not say which. */
const REACHES_EVERY_TEST = /^(package\.json|bun\.lock|bunfig\.toml|(src\/.*\/)?tsconfig[^/]*\.json|tests\/lib\/.*)$/;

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
function reasonForAll(changes: Change[]): string | undefined {
  const shared = changes.find(({ file }) => REACHES_EVERY_TEST.test(file));
  if (shared) return `${shared.file} changed, which any test can depend on`;
  // `bun test --changed` drops a deleted file, so the tests that used it are not known.
  const gone = changes.find(({ file, deleted }) => deleted && /^(src|scripts)\//.test(file));
  if (gone) return `${gone.file} was deleted or moved, and its tests cannot be told from a file that is gone`;
  return undefined;
}

function testFiles(folder: string, root: string): string[] {
  if (!existsSync(path.join(root, folder))) return [];
  return [...new Bun.Glob("**/*.test.{ts,tsx}").scanSync(path.join(root, folder))].map((file) => `${folder}/${file}`);
}

/**
 * The spellings by which a test names a file under prompts/ or docs/, or a folder above it:
 * "docs/a/b.md", or the arguments of a path.join: "docs", "a", "b.md".
 */
function namesOf(file: string): RegExp {
  const parts = file.split("/").map((part) => RegExp.escape(part));
  const quoted = (part: string) => `["'\`]${part}["'\`]`;
  // The top folder alone is a common word, so it counts only as the last argument of a path.join.
  const spellings = [`join\\([^()]*,\\s*${quoted(parts[0]!)}\\s*\\)`];
  for (let length = 2; length <= parts.length; length++) {
    const prefix = parts.slice(0, length);
    spellings.push(`["'\`/]${prefix.join("\\/")}(?![\\w-])`, prefix.map(quoted).join("\\s*,\\s*"));
  }
  return new RegExp(spellings.join("|"));
}

/** The unit tests to run beyond what the import graph selects. */
function unseenByImports(changes: Change[], root: string): string[] {
  const found = new Set<string>();
  const unitTests = testFiles(UNIT, root);
  for (const { file } of changes) {
    // The dashboard's tests build the paths they import as they run.
    if (file.startsWith("src/dashboard/")) found.add(DASHBOARD);
    if (/^(prompts|docs)\//.test(file)) {
      const names = namesOf(file);
      for (const test of unitTests) if (names.test(readFileSync(path.join(root, test), "utf8"))) found.add(test);
    }
    // A helper or fixture is often spawned or read by path: run the tests beside it.
    if (file.startsWith(`${UNIT}/`) && !TEST_FILE.test(file) && !file.endsWith(".md")) {
      let folder = path.posix.dirname(file);
      while (folder !== UNIT && testFiles(folder, root).length === 0) folder = path.posix.dirname(folder);
      found.add(folder);
    }
  }
  return [...found].filter((target) => existsSync(path.join(root, target)));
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
const reason = reasonForAll(changes);
if (changes.length === 0) {
  console.log(`test:changed: no file changed since ${base}, so no unit test is selected.`);
} else if (reason) {
  console.log(`test:changed: running all of ${UNIT}: ${reason}.`);
  runs.push([`./${UNIT}`]);
} else {
  const extra = unseenByImports(changes, root);
  const covered = extra.includes(DASHBOARD) ? [`--path-ignore-patterns=${DASHBOARD}/**`] : [];
  runs.push([`--changed=${mergeBase}`, ...covered, `./${UNIT}`]);
  if (extra.length > 0) runs.push(extra.map((target) => `./${target}`));
}
process.exit(runs.every((args) => bunTest(args, root)) ? 0 : 1);
