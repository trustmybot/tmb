import { readdirSync, readFileSync, type Dirent } from "node:fs";
import path from "node:path";
import { shellQuote } from "./pre-push-hook.ts";
import { workflowChecks, type WorkflowDirectory } from "./check-discovery-workflows.ts";

/** package.json scripts offered as checks, in the order they are run. */
const PACKAGE_SCRIPTS = ["lint", "typecheck", "test", "format:check", "fmt:check"] as const;

/** Lockfiles and the tool that runs scripts for each, in order of precedence. */
const LOCKFILE_TOOLS: readonly [lockfile: string, tool: string][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** Marker files and the check each stack runs, in the order they are offered after package.json's. */
const STACK_CHECKS: readonly [markers: string[], test: string, candidates: string[]][] = [
  [["pyproject.toml", "setup.cfg"], "pytest", ["ruff check .", "ruff format --check ."]],
  [["Cargo.toml"], "cargo test", ["cargo fmt --check", "cargo clippy"]],
  [["go.mod"], "go test ./...", ["go vet ./..."]],
];
const JS_TOOLS: readonly [markers: string[], check: string][] = [
  [["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", ".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.yml", ".eslintrc.yaml"], "eslint ."],
  [[".prettierrc", ".prettierrc.json", ".prettierrc.js", ".prettierrc.yml", ".prettierrc.yaml", "prettier.config.js", "prettier.config.mjs", "prettier.config.cjs"], "prettier --check ."],
];

const TOOL_INSTALLATION: Record<string, string> = {
  bun: "Install Bun and add it to PATH.",
  npm: "Install Node.js with npm and add npm to PATH.",
  pnpm: "Install this project's version of pnpm and add it to PATH.",
  yarn: "Install this project's version of Yarn and add it to PATH.",
  pytest: "Install the project's Python test dependencies and activate its environment.",
  ruff: "Install Ruff in the project's Python environment and activate it.",
  cargo: "Install the Rust toolchain with rustup and add Cargo to PATH.",
  "cargo-fmt": "Install the rustfmt component with rustup component add rustfmt.",
  "cargo-clippy": "Install the Clippy component with rustup component add clippy.",
  go: "Install Go and add it to PATH.",
  eslint: "Install the project's ESLint dependency and make its executable available on PATH.",
  prettier: "Install the project's Prettier dependency and make its executable available on PATH.",
  make: "Install Make and add it to PATH.",
};

export type CheckCandidate = { command: string; source: string; missing_tools: { tool: string; help: string }[] };
export type CheckDiscovery = { checks: string[]; check_candidates: CheckCandidate[] };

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

function packageScripts(file: string): string[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const scripts = (manifest as { scripts?: unknown } | null)?.scripts;
  if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return [];
  return Object.entries(scripts)
    .filter(([name, body]) => /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(name) && typeof body === "string" && body.trim() !== "")
    .map(([name]) => name)
    .sort();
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

/** Commands to use as defaults. Other discoveries require approval and a dry run. */
export function detectChecks(projectDir: string): string[] {
  return discoverChecks(projectDir).checks;
}

/** Reads project files and looks up executables. It never starts a check or installs tools. */
export function discoverChecks(projectDir: string, hasTool: (tool: string) => boolean = (tool) => Bun.which(tool) !== null): CheckDiscovery {
  const checks = new Set<string>();
  const candidates = new Map<string, CheckCandidate>();
  const directories = new Map<string, WorkflowDirectory>();
  const toolAvailability = new Map<string, boolean>();
  let visited = 0;

  function add(relative: string, command: string, source: string, isDefault = false): void {
    const fullCommand = checkInDirectory(relative, command);
    if (checks.has(fullCommand) || candidates.has(fullCommand)) return;
    const [tool, subcommand] = command.split(" ");
    const tools = [tool!];
    if (tool === "cargo" && (subcommand === "fmt" || subcommand === "clippy")) tools.push(`cargo-${subcommand}`);
    const missing_tools = tools.filter((name) => {
      if (!toolAvailability.has(name)) toolAvailability.set(name, hasTool(name));
      return !toolAvailability.get(name);
    }).map((name) => ({ tool: name, help: TOOL_INSTALLATION[name]! }));
    if (isDefault && relative === "" && missing_tools.length === 0) {
      checks.add(fullCommand);
    } else {
      candidates.set(fullCommand, { command: fullCommand, source, missing_tools });
    }
  }

  function visit(relative: string, depth: number, inheritedRunner: string): void {
    visited++;
    const dir = path.join(projectDir, relative);
    const entries = directoryEntries(dir);
    if (relative !== "" && entries.some(({ name }) => name === ".git")) return;

    const files = new Set(entries.filter((entry) => entry.isFile()).map(({ name }) => name));
    const runner = LOCKFILE_TOOLS.find(([lockfile]) => files.has(lockfile))?.[1] ?? inheritedRunner;
    const scripts = files.has("package.json") ? packageScripts(path.join(dir, "package.json")) : [];
    const checkScripts = new Set<string>();
    directories.set(relative, { files, scripts: checkScripts });
    for (const base of PACKAGE_SCRIPTS) {
      for (const name of scripts) {
        if (name !== base && !(name.startsWith(`${base}:`) && name.length > base.length + 1)) continue;
        checkScripts.add(name);
        add(relative, `${runner} run ${name}`, path.join(relative, "package.json"), name === "test" || name === "typecheck");
      }
    }
    for (const [markers, test, extras] of STACK_CHECKS) {
      const marker = markers.find((name) => files.has(name));
      if (marker === undefined) continue;
      const source = path.join(relative, marker);
      add(relative, test, source, true);
      for (const command of extras) add(relative, command, source);
    }
    for (const [markers, check] of JS_TOOLS) {
      const marker = markers.find((name) => files.has(name));
      if (marker !== undefined) add(relative, check, path.join(relative, marker));
    }

    if (depth >= MAX_DEPTH) return;
    const children = entries.filter(canVisitDirectory).map(({ name }) => name).sort();
    for (const name of children) {
      if (visited >= MAX_DIRECTORIES) break;
      visit(path.join(relative, name), depth + 1, runner);
    }
  }

  visit("", 0, "npm");
  const github = directoryEntries(projectDir).find((entry) => entry.name === ".github" && entry.isDirectory());
  const workflows = github === undefined ? undefined : directoryEntries(path.join(projectDir, ".github"))
    .find((entry) => entry.name === "workflows" && entry.isDirectory());
  if (workflows !== undefined) {
    const folder = ".github/workflows";
    const files = directoryEntries(path.join(projectDir, folder))
      .filter((entry) => entry.isFile() && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.ya?ml$/.test(entry.name))
      .map(({ name }) => `${folder}/${name}`).sort();
    for (const { relative, command, source } of workflowChecks(projectDir, files, directories)) {
      add(relative, command, source);
    }
  }
  return { checks: [...checks], check_candidates: [...candidates.values()] };
}
