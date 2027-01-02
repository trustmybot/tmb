// Suggests the checks a project can run: those its own files and its CI name, and each language's usual ones.
// It runs none of them. A suggestion only: the Human confirms or replaces it in .tmb/config.toml, or the planner with settings_set.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { GIT_ENV, isObject, runGit } from "../platform/index.ts";
import { ciCheck, isCheckScript, type MissingTool, missingTool, type Scripts } from "./check-commands.ts";
import { ciSteps } from "./ci-steps.ts";
import { shellQuote } from "./pre-push-hook.ts";

export type CheckSuggestion = {
  command: string;
  /** The file that names it, or `usual for <language>`. */
  from: string;
  /** Whether the repo or its CI names the command; a usual one counts only once it passed on the base branch. */
  proven: boolean;
  /** The tool it needs that is not on PATH; absent when it is there. */
  missing?: MissingTool;
};

/** `notes`: what was not read or was left out of the list, one line each. */
export type DetectedChecks = { suggestions: CheckSuggestion[]; notes: string[] };

/** How many folders below the repo's top a project file may be. */
const DEPTH_MAX = 3;
/** The most commands suggested for one repo. */
export const SUGGESTIONS_MAX = 20;
const GIT_OUTPUT_BYTES_MAX = 64 * 1024 * 1024;

/** Folders whose project files are test data or another project's code. */
const SKIPPED_FOLDERS = new Set(["__fixtures__", "example", "examples", "fixture", "fixtures", "node_modules", "test-data", "testdata", "third_party", "vendor"]);

/** Lockfiles and the tool that runs scripts for each, in order of precedence. */
const LOCKFILE_TOOLS: readonly [lockfile: string, tool: string][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** A file's text, or "" when it is missing or cannot be read. */
function textOf(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** A file as an object, or an empty one when it is missing, does not parse or holds something else: it then suggests nothing. */
function parsed(file: string, parse: (text: string) => unknown): Record<string, unknown> {
  try {
    const value = parse(textOf(file));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

const packageOf = (dir: string) => parsed(path.join(dir, "package.json"), JSON.parse);
const tomlOf = (dir: string, name: string) => parsed(path.join(dir, name), Bun.TOML.parse);

/** The scripts of a folder's package.json that hold text. */
function scriptsOf(dir: string): Scripts {
  const { scripts } = packageOf(dir);
  return isObject(scripts) ? Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
}

// --- The usual commands of each language --------------------------------------------------

/** `tool` is the command as its tool is called, which finds a missing one and the same tool named by CI. */
type UsualCommand = { tool: string; command: string };
type Language = { name: string; markers: readonly string[]; commands: (dir: string) => UsualCommand[] };

const plain = (command: string): UsualCommand => ({ tool: command.split(" ").slice(0, 2).join(" "), command });

function rustCommands(dir: string): UsualCommand[] {
  const manifest = tomlOf(dir, "Cargo.toml");
  // With a package of its own or default members, cargo leaves the other members out unless told.
  const workspace = isObject(manifest.workspace) && (manifest.package !== undefined || manifest.workspace["default-members"] !== undefined);
  return [
    { tool: "cargo test", command: workspace ? "cargo test --workspace" : "cargo test" },
    { tool: "cargo fmt", command: workspace ? "cargo fmt --all --check" : "cargo fmt --check" },
    { tool: "cargo clippy", command: workspace ? "cargo clippy --workspace" : "cargo clippy" },
  ];
}

function pythonCommands(dir: string): UsualCommand[] {
  const pyproject = tomlOf(dir, "pyproject.toml").tool;
  const tools = isObject(pyproject) ? pyproject : {};
  const has = (...names: string[]) => names.some((name) => existsSync(path.join(dir, name)));
  const setup = /^\[mypy\]([^[]*)/m.exec(textOf(path.join(dir, "setup.cfg")))?.[1];
  const usesRuff = tools.ruff !== undefined || has("ruff.toml", ".ruff.toml");
  const usesMypy = tools.mypy !== undefined || setup !== undefined || has("mypy.ini", ".mypy.ini");
  // mypy with no target fails unless its config names one.
  const namesTarget =
    (isObject(tools.mypy) && ["files", "packages", "modules"].some((key) => Object.hasOwn(tools.mypy as object, key))) ||
    [setup ?? "", textOf(path.join(dir, "mypy.ini")), textOf(path.join(dir, ".mypy.ini"))].some((text) => /^(?:files|packages|modules)\s*=/m.test(text));
  return [
    plain("pytest"),
    ...(usesRuff ? [plain("ruff check"), plain("ruff format --check")] : []),
    ...(usesMypy ? [{ tool: "mypy", command: namesTarget ? "mypy" : "mypy ." }] : []),
  ];
}

/** Each language's project files and usual commands, the tests first. */
const LANGUAGES: readonly Language[] = [
  { name: "Python", markers: ["pyproject.toml", "setup.cfg"], commands: pythonCommands },
  { name: "Rust", markers: ["Cargo.toml"], commands: rustCommands },
  // gofmt passes when it lists a file, so the list must be empty; the assignment keeps gofmt's own failure.
  { name: "Go", markers: ["go.mod"], commands: () => [{ tool: "go test", command: "go test ./..." }, { tool: "gofmt", command: 'files=$(gofmt -l .) && echo "$files" && test -z "$files"' }, { tool: "go vet", command: "go vet ./..." }] },
];

// --- Where the projects are ---------------------------------------------------------------

const PROJECT_FILES = ["package.json", ...LANGUAGES.flatMap(({ markers }) => markers)];

/** Each project file's folders from the repo's top, "" for the top: the top as it is on disk, the folders below it from the files git tracks. */
function projectFolders(repoDir: string): Map<string, string[]> {
  const listed = runGit(repoDir, ["ls-files", "-z", "--", ...PROJECT_FILES.map((name) => `:(glob)*/**/${name}`)], GIT_ENV, { maxOutputBytes: GIT_OUTPUT_BYTES_MAX });
  const below = listed.stdout.split("\0").filter((file) => {
    const folders = file.split("/").slice(0, -1);
    return folders.length > 0 && folders.length <= DEPTH_MAX && !folders.some((folder) => SKIPPED_FOLDERS.has(folder.toLowerCase())) && existsSync(path.join(repoDir, file));
  });
  const files = [...PROJECT_FILES.filter((name) => existsSync(path.join(repoDir, name))), ...below.sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1))];
  return new Map(PROJECT_FILES.map((name) => [name, files.filter((file) => path.posix.basename(file) === name).map((file) => file.slice(0, -name.length - 1))]));
}

/** `dir` from the folder `root`, or null when it is not below it. */
const below = (root: string, dir: string): string | null => (dir === root ? null : root === "" ? dir : dir.startsWith(`${root}/`) ? dir.slice(root.length + 1) : null);

/** The crates that are their own project: a workspace's members are left to its root. */
function crates(repoDir: string, dirs: readonly string[]): string[] {
  const workspaces = dirs.flatMap((dir) => {
    const { workspace } = tomlOf(path.join(repoDir, dir), "Cargo.toml");
    return isObject(workspace) ? [{ dir, exclude: Array.isArray(workspace.exclude) ? workspace.exclude.map((each) => String(each).replace(/^\.\/|\/+$/g, "")) : [] }] : [];
  });
  return dirs.filter(
    (dir) =>
      workspaces.some((each) => each.dir === dir) ||
      !workspaces.some((each) => {
        const inside = below(each.dir, dir);
        return inside !== null && !each.exclude.some((out) => inside === out || inside.startsWith(`${out}/`));
      }),
  );
}

/** The folder patterns of a JavaScript workspace's members, as package.json or pnpm's file lists them. */
function memberPatterns(dir: string): string[] {
  const { workspaces } = packageOf(dir);
  const listed = isObject(workspaces) ? workspaces.packages : workspaces;
  const { packages } = parsed(path.join(dir, "pnpm-workspace.yaml"), Bun.YAML.parse);
  return [listed, packages].flatMap((each) => (Array.isArray(each) ? each.map((pattern) => String(pattern).replace(/^(!?)\.\//, "$1").replace(/\/+$/, "")) : []));
}

/** The packages that are their own project: a workspace's members are left to its root. */
function packages(repoDir: string, dirs: readonly string[]): string[] {
  const roots = dirs.map((dir) => ({ dir, patterns: memberPatterns(path.join(repoDir, dir)) }));
  const isMember = (patterns: readonly string[], dir: string) =>
    patterns.some((pattern) => !pattern.startsWith("!") && new Bun.Glob(pattern).match(dir)) && !patterns.some((pattern) => pattern.startsWith("!") && new Bun.Glob(pattern.slice(1)).match(dir));
  return dirs.filter((dir) => !roots.some((root) => {
    const inside = below(root.dir, dir);
    return inside !== null && isMember(root.patterns, inside);
  }));
}

/** The tool that runs a package's scripts: that of the nearest lockfile, from its folder up to the repo's top. */
function scriptRunner(repoDir: string, dir: string): string {
  for (let at = dir; ; at = path.posix.dirname(at)) {
    const folder = at === "." ? "" : at;
    const tool = LOCKFILE_TOOLS.find(([lockfile]) => existsSync(path.join(repoDir, folder, lockfile)))?.[1];
    if (tool !== undefined || folder === "") return tool ?? "npm";
  }
}

/** Lint first, then types, the other checks and the tests. */
const scriptRank = (name: string): number => (name === "test" ? 3 : name.startsWith("lint") ? 0 : name.startsWith("type") ? 1 : 2);

// --- The suggestions ----------------------------------------------------------------------

/** One suggestion before its folder and its tool are added. `same` is equal for the same command however it is written; `runs` names its tool. */
type Found = { dir: string; command: string; from: string; proven: boolean; runs: string; same: string };

const inFolder = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);
const quotedFolder = (dir: string): string => (/^[\w@.+/-]+$/.test(dir) ? dir : shellQuote(dir));

function scriptChecks(repoDir: string, dirs: readonly string[]): Found[] {
  return packages(repoDir, dirs).flatMap((dir) => {
    const scripts = scriptsOf(path.join(repoDir, dir));
    const runner = scriptRunner(repoDir, dir);
    return Object.keys(scripts)
      .filter((name) => /^[\w:.@/-]+$/.test(name) && isCheckScript(name, scripts))
      .sort((a, b) => scriptRank(a) - scriptRank(b))
      .map((name) => ({ dir, command: `${runner} run ${name}`, from: inFolder(dir, "package.json"), proven: true, runs: runner, same: `script ${name}` }));
  });
}

function usualChecks(repoDir: string, folders: ReadonlyMap<string, string[]>): Found[] {
  return LANGUAGES.flatMap(({ name, markers, commands }) => {
    const dirs = [...new Set(markers.flatMap((marker) => folders.get(marker)!))];
    const own = markers.includes("Cargo.toml") ? crates(repoDir, dirs) : dirs;
    return own.flatMap((dir) => commands(path.join(repoDir, dir)).map(({ tool, command }) => ({ dir, command, from: `usual for ${name}`, proven: false, runs: tool, same: command })));
  });
}

/**
 * The checks the repo's files and CI name and its languages' usual ones, in the order to offer them: package.json's
 * scripts, CI's commands, then the usual ones whose tool CI does not already run in that folder. None found, an empty list.
 */
export function detectChecks(repoDir: string, searchPath: string = process.env.PATH ?? ""): DetectedChecks {
  const folders = projectFolders(repoDir);
  const ci = ciSteps(repoDir);
  const fromCi = ci.steps.flatMap(({ file, dir, text }): Found[] => {
    const check = ciCheck(text, scriptsOf(path.join(repoDir, dir)));
    return check === null ? [] : [{ dir, command: check.command, from: file, proven: true, runs: check.runs, same: check.script === undefined ? check.command : `script ${check.script}` }];
  });
  const usual = usualChecks(repoDir, folders).filter(({ dir, runs }) => !fromCi.some((each) => each.dir === dir && `${each.runs} `.startsWith(`${runs} `)));
  const once = new Map<string, Found>();
  for (const each of [...scriptChecks(repoDir, folders.get("package.json")!), ...fromCi, ...usual]) {
    const key = `${each.dir}\0${each.same}`;
    if (!once.has(key)) once.set(key, each);
  }
  const all = [...once.values()].map(({ dir, command, from, proven, runs }): CheckSuggestion => {
    const missing = missingTool(proven ? command : runs, searchPath);
    return { command: dir === "" ? command : `cd ${quotedFolder(dir)} && ${command}`, from, proven, ...(missing === null ? {} : { missing }) };
  });
  const cut = all.slice(SUGGESTIONS_MAX);
  return {
    suggestions: all.slice(0, SUGGESTIONS_MAX),
    notes: [
      ...ci.unread.map((line) => `CI not read: ${line}`),
      ...(cut.length === 0 ? [] : [`${cut.length} more ${cut.length === 1 ? "command was" : "commands were"} found and left out, as the list holds ${SUGGESTIONS_MAX}`]),
    ],
  };
}

/** What a missing tool needs, as the rest of a sentence. */
export const missingText = ({ tool, install }: MissingTool): string => `${tool} is not on this machine: ${install}`;

/** The suggestions that may be stored with nobody to judge them, those the repo names and whose tool is here, and why each other one is not. */
export function storableChecks({ suggestions }: DetectedChecks): { checks: string[]; leftOut: string[] } {
  const canStore = ({ proven, missing }: CheckSuggestion) => proven && missing === undefined;
  return {
    checks: suggestions.filter(canStore).map(({ command }) => command),
    leftOut: suggestions.filter((each) => !canStore(each)).map(({ command, from, missing }) => `${command} (${missing === undefined ? `${from}, not tried on the base branch` : missingText(missing)})`),
  };
}
