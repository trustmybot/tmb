// What makes a command a quick check that tmb may suggest: one that reads the project and changes nothing, ends by
// itself, and needs no browser, container or login. Used for package.json's scripts and for a CI's steps alike.

const fromNpm = (name: string): string => `npm install -g ${name}`;
const fromPip = (name: string): string => `pip install ${name}`;
const NODE = "install Node.js from https://nodejs.org";
const PYTHON = "install Python from https://www.python.org/downloads";
const GO = "install Go from https://go.dev/doc/install";
/** How to install each tool a suggestion may need. */
const INSTALL: Record<string, string> = {
  actionlint: "see https://github.com/rhysd/actionlint/blob/main/docs/install.md",
  biome: fromNpm("@biomejs/biome"),
  black: fromPip("black"),
  bun: "install Bun from https://bun.sh",
  bunx: "install Bun from https://bun.sh",
  cargo: "install Rust from https://rustup.rs",
  "cargo-clippy": "rustup component add clippy",
  "cargo-fmt": "rustup component add rustfmt",
  "cargo-nextest": "cargo install cargo-nextest --locked",
  deno: "install Deno from https://deno.com",
  depcruise: fromNpm("dependency-cruiser"),
  eslint: fromNpm("eslint"),
  flake8: fromPip("flake8"),
  go: GO,
  gofmt: GO,
  "golangci-lint": "see https://golangci-lint.run/welcome/install",
  isort: fromPip("isort"),
  jest: fromNpm("jest"),
  knip: fromNpm("knip"),
  markdownlint: fromNpm("markdownlint-cli"),
  "markdownlint-cli2": fromNpm("markdownlint-cli2"),
  mocha: fromNpm("mocha"),
  mypy: fromPip("mypy"),
  node: NODE,
  npm: NODE,
  npx: NODE,
  oxlint: fromNpm("oxlint"),
  pnpm: fromNpm("pnpm"),
  poetry: "see https://python-poetry.org/docs/#installation",
  prettier: fromNpm("prettier"),
  pylint: fromPip("pylint"),
  pyright: fromPip("pyright"),
  pytest: fromPip("pytest"),
  python: PYTHON,
  python3: PYTHON,
  ruff: fromPip("ruff"),
  shellcheck: "see https://www.shellcheck.net",
  staticcheck: "go install honnef.co/go/tools/cmd/staticcheck@latest",
  stylelint: fromNpm("stylelint"),
  tsc: fromNpm("typescript"),
  uv: "see https://docs.astral.sh/uv/getting-started/installation",
  uvx: "see https://docs.astral.sh/uv/getting-started/installation",
  vitest: fromNpm("vitest"),
  yamllint: fromPip("yamllint"),
  yarn: fromNpm("yarn"),
};

/** Programs that do nothing but check, and those that check only under the subcommands named. */
const CHECK_PROGRAMS = new Set(["actionlint", "black", "depcruise", "eslint", "flake8", "isort", "jest", "knip", "markdownlint", "markdownlint-cli2", "mocha", "mypy", "oxlint", "prettier", "pylint", "pyright", "pytest", "shellcheck", "staticcheck", "stylelint", "tsc", "vitest", "yamllint"]);
const CHECK_SUBCOMMANDS: Record<string, readonly string[]> = {
  biome: ["check", "ci", "format", "lint"],
  bun: ["test"],
  cargo: ["check", "clippy", "fmt", "nextest", "test"],
  deno: ["check", "fmt", "lint", "test"],
  go: ["test", "vet"],
  "golangci-lint": ["run"],
  node: ["--test"],
  ruff: ["check", "format"],
};

/** Words that start another program, which is the one to judge. */
const DISPATCHERS: readonly (readonly string[])[] = [["npx"], ["bunx"], ["uvx"], ["uv", "run"], ["poetry", "run"], ["pnpm", "exec"], ["yarn", "exec"], ["npm", "exec"], ["python", "-m"], ["python3", "-m"]];
const DISPATCHER_FLAGS = new Set(["--", "--bun", "--no", "--no-install", "--yes", "-y"]);

const PACKAGE_RUNNERS = new Set(["bun", "npm", "pnpm", "yarn"]);

/** Flags that write, or that keep the command running. */
const UNSAFE_FLAG = /^--(?:fix(?:=true)?|fix-type(?:=.*)?|write(?:=true)?|apply|apply-unsafe|watch(?:all|-all)?(?:=true)?|update-?snapshots?|allow-dirty)$/i;
/** Programs whose `-w` writes or watches, or whose `-u` rewrites snapshots; elsewhere the letters mean other things. */
const SHORT_FLAG_PROGRAMS = new Set(["biome", "gofmt", "jest", "mocha", "prettier", "tsc", "vitest"]);
/** Formatters that rewrite files unless a flag says to check only. */
const FORMATTERS = ["cargo fmt", "rustfmt", "ruff format", "black", "isort", "deno fmt", "dprint fmt", "go fmt"];
const CHECK_ONLY_FLAGS = new Set(["--check", "--check-only", "--diff", "-c"]);
/** Programs that need a browser or a container, or that never end. */
const UNSAFE_PROGRAMS = new Set(["cypress", "docker", "docker-compose", "nodemon", "playwright", "podman", "semantic-release", "testcafe", "wdio"]);
const UNSAFE_SUBCOMMANDS = new Set(["deploy", "publish", "release", "watch"]);

/** Words of a script's name that say it changes something, goes on running, or needs more than the project's files. */
const UNSAFE_NAME_WORDS = new Set(["apply", "browser", "container", "cypress", "deploy", "dev", "docker", "e2e", "fix", "install", "integration", "login", "playwright", "publish", "release", "serve", "staged", "start", "update", "updates", "watch", "write"]);
/** Words of a CI step's arguments that say the same. */
const UNSAFE_ARGUMENT = /(?:^|[^a-z0-9])(?:browser|container|cypress|deploy|docker|e2e|integration|login|playwright|publish)(?:[^a-z0-9]|$)/i;

/** First words of the scripts that check whatever follows, and those that check only when `check`, `lint` or the like comes last. */
const CHECK_HEADS = new Set(["check", "lint", "typecheck"]);
const CHECKED_HEADS = new Set(["biome", "code", "eslint", "fmt", "format", "prettier", "style", "test", "ts", "tsc", "type", "types"]);
const CHECK_TAILS = new Set(["check", "lint", "typecheck"]);

/** What `npm init` writes as the test script: it always fails. */
const NO_TEST = "no test specified";

export type Scripts = Record<string, string>;

const wordsOf = (command: string): string[] => command.trim().split(/\s+/).filter((word) => word !== "");

/** The program a command runs and its words, without what only starts it, such as npx or `uv run`. */
function withoutDispatcher(words: readonly string[]): readonly string[] {
  const dispatcher = DISPATCHERS.find((each) => each.every((word, at) => words[at] === word));
  if (dispatcher === undefined) return words;
  const rest = words.slice(dispatcher.length);
  const first = rest.findIndex((word) => !DISPATCHER_FLAGS.has(word));
  return first === -1 ? [] : rest.slice(first);
}

/** The script a package manager's command runs, when `scripts` has it; bun's own `bun test` is not the script. */
function scriptOf(words: readonly string[], scripts: Scripts): { name: string; args: readonly string[] } | null {
  const [runner = "", second = "", third = ""] = words;
  if (!PACKAGE_RUNNERS.has(runner)) return null;
  const explicit = second === "run" || second === "run-script";
  const name = explicit ? third : runner === "npm" ? (second === "test" || second === "t" ? "test" : "") : runner === "bun" && second === "test" ? "" : second;
  return Object.hasOwn(scripts, name) ? { name, args: words.slice(explicit ? 3 : 2) } : null;
}

/** Whether one command writes, watches, releases, or needs a browser or a container. */
function isUnsafe(given: readonly string[]): boolean {
  const words = withoutDispatcher(given.slice(Math.max(0, given.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word)))));
  const [program = "", subcommand = ""] = words;
  if (UNSAFE_PROGRAMS.has(program) || UNSAFE_SUBCOMMANDS.has(subcommand)) return true;
  if (words.some((word) => UNSAFE_FLAG.test(word))) return true;
  if (SHORT_FLAG_PROGRAMS.has(program) && words.some((word) => word === "-w" || word === "-u")) return true;
  return FORMATTERS.some((formatter) => `${words.join(" ")} `.startsWith(`${formatter} `)) && !words.some((word) => CHECK_ONLY_FLAGS.has(word));
}

const nameWords = (name: string): string[] => name.toLowerCase().split(/[:._-]/);

/** Whether a script, with those it runs and its pre and post scripts, changes nothing and needs only the project's files. */
function isSafeScript(name: string, scripts: Scripts, seen: Set<string> = new Set()): boolean {
  if (seen.has(name)) return true;
  seen.add(name);
  if (nameWords(name).some((word) => UNSAFE_NAME_WORDS.has(word))) return false;
  return [`pre${name}`, name, `post${name}`].every((each) => {
    const body = Object.hasOwn(scripts, each) ? scripts[each]! : "";
    return body.split(/&&|\|\||[;|&\n]/).every((part) => {
      const words = wordsOf(part);
      const inner = scriptOf(words, scripts);
      return !isUnsafe(words) && (inner === null || isSafeScript(inner.name, scripts, seen));
    });
  });
}

/** Whether a script of package.json is a check by its name, and safe by what it runs. */
export function isCheckScript(name: string, scripts: Scripts): boolean {
  const body = Object.hasOwn(scripts, name) ? scripts[name]! : "";
  if (body.trim() === "" || body.includes(NO_TEST)) return false;
  const words = nameWords(name);
  const checks = name === "test" || CHECK_HEADS.has(words[0]!) || (words.length > 1 && CHECKED_HEADS.has(words[0]!) && CHECK_TAILS.has(words.at(-1)!));
  return checks && isSafeScript(name, scripts);
}

/** A command taken from CI: as written, the words that say which tool it runs, and the package script when it runs one. */
export type CiCommand = { command: string; runs: string; script?: string };

/** `text` as a check of CI that runs the same outside it, or null. `scripts` are those of the folder it runs in. */
export function ciCheck(text: string, scripts: Scripts): CiCommand | null {
  // An expression, a variable or a secret, a substitution, a redirection, a pipe and a comment all need more than this one command.
  if (/[$`<>|;&#\\\n(){}]/.test(text) || UNSAFE_ARGUMENT.test(text)) return null;
  const words = wordsOf(text);
  if (isUnsafe(words)) return null;
  const command = words.join(" ");
  const script = scriptOf(words, scripts);
  if (script !== null) {
    // A flag that sends the script to other packages runs none of this folder's.
    const elsewhere = script.args.some((arg) => /^(?:-w|-r|--workspaces?|--recursive|--filter|--prefix)(?:=|$)/.test(arg));
    return !elsewhere && isCheckScript(script.name, scripts) ? { command, runs: command, script: script.name } : null;
  }
  const ran = withoutDispatcher(words);
  const [program = "", subcommand = ""] = ran;
  const isCheck = CHECK_PROGRAMS.has(program) || (Object.hasOwn(CHECK_SUBCOMMANDS, program) && CHECK_SUBCOMMANDS[program]!.includes(subcommand));
  // Without a check flag, prettier prints the files and passes whatever their format.
  if (!isCheck || (program === "prettier" && !ran.some((word) => ["--check", "-c", "--list-different", "-l"].includes(word)))) return null;
  return { command, runs: ran.join(" ") };
}

/** A tool not on PATH, and how to install it. */
export type MissingTool = { tool: string; install: string };

/** The tool that `command` needs and `searchPath` lacks: its program, then the program cargo starts for a subcommand of it. */
export function missingTool(command: string, searchPath: string): MissingTool | null {
  const [program = "", subcommand = ""] = wordsOf(command);
  const needed = [program, ...(program === "cargo" && Object.hasOwn(INSTALL, `cargo-${subcommand}`) ? [`cargo-${subcommand}`] : [])];
  const tool = needed.find((each) => Bun.which(each, { PATH: searchPath }) === null);
  return tool === undefined ? null : { tool, install: INSTALL[tool] ?? `install ${tool}` };
}
