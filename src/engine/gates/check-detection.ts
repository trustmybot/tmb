// Suggests the checks a project already runs, from the files its stack leaves behind.
// A suggestion only: the Human confirms or replaces it in .tmb/config.toml, or the planner with settings_set.
import { readdirSync, readFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { shellQuote } from "./pre-push-hook.ts";

/** package.json scripts offered as checks, in the order they are run. */
const PACKAGE_SCRIPTS = ["lint", "typecheck", "test"] as const;

/** Lockfiles and the tool that runs scripts for each, in order of precedence. */
const LOCKFILE_TOOLS: readonly [lockfile: string, tool: string][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** Marker files and the check each stack runs, in the order they are offered after package.json's. */
const STACK_CHECKS: readonly [markers: string[], check: string][] = [
  [["pyproject.toml", "setup.cfg"], "pytest"],
  [["Cargo.toml"], "cargo test"],
  [["go.mod"], "go test ./..."],
];

const MAX_DEPTH = 8;
const MAX_DIRECTORIES = 2_000;
const IGNORED_DIRECTORIES = new Set([
  "__pycache__", "build", "coverage", "dist", "node_modules", "out", "site-packages", "target", "vendor", "venv",
]);
const IS_WINDOWS = process.platform === "win32";

function directoryEntries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function packageChecks(file: string, runner: string): string[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const scripts = (manifest as { scripts?: unknown } | null)?.scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return [];
  const names = Object.entries(scripts)
    .filter(([name, body]) => !/[^a-zA-Z0-9:._-]/.test(name) && typeof body === "string" && body.trim() !== "")
    .map(([name]) => name)
    .sort();
  return PACKAGE_SCRIPTS.flatMap((base) => {
    const prefix = `${base}:`;
    return names
      .filter((name) => name === base || (name.startsWith(prefix) && name.length > prefix.length))
      .map((name) => `${runner} run ${name}`);
  });
}

function canVisitDirectory(entry: Dirent): boolean {
  const { name } = entry;
  // Quoting protects POSIX paths. cmd.exe still expands % and ! inside double quotes.
  return entry.isDirectory() && !name.startsWith(".") && !IGNORED_DIRECTORIES.has(name.toLowerCase())
    && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) && !(IS_WINDOWS && /[%!"]/.test(name));
}

function checkInDirectory(relative: string, check: string): string {
  if (relative === "") return check;
  const dir = `.${path.sep}${relative}`;
  const changeDirectory = IS_WINDOWS ? `cd /d "${dir}"` : `cd ${shellQuote(dir)}`;
  return `${changeDirectory} && ${check}`;
}

/** The checks suggested by manifests in the project, with root checks first. */
export function detectChecks(projectDir: string): string[] {
  const checks: string[] = [];
  let visited = 0;

  function visit(relative: string, depth: number, inheritedRunner: string): void {
    visited++;
    const dir = path.join(projectDir, relative);
    const entries = directoryEntries(dir);
    if (relative !== "" && entries.some(({ name }) => name === ".git")) return;

    const files = new Set(entries.filter((entry) => entry.isFile()).map(({ name }) => name));
    const runner = LOCKFILE_TOOLS.find(([lockfile]) => files.has(lockfile))?.[1] ?? inheritedRunner;
    const localChecks = files.has("package.json") ? packageChecks(path.join(dir, "package.json"), runner) : [];
    for (const [markers, check] of STACK_CHECKS) {
      if (markers.some((marker) => files.has(marker))) localChecks.push(check);
    }
    for (const check of localChecks) checks.push(checkInDirectory(relative, check));

    if (depth >= MAX_DEPTH) return;
    const directories = entries.filter(canVisitDirectory).map(({ name }) => name).sort();
    for (const name of directories) {
      if (visited >= MAX_DIRECTORIES) break;
      visit(path.join(relative, name), depth + 1, runner);
    }
  }
  visit("", 0, "npm");
  return checks;
}
