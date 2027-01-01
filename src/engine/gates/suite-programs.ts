// The programs a review's suite starts, for the reuse of its result (pr-tests.ts): each one up to a test runner or a file
// the tested commits pin. It reads a small part of the shell's grammar and a package script's text at each commit. Whatever
// it cannot read throws, and the suite then runs again.
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { runGit } from "../platform/index.ts";
import type { TestSuite } from "../workspace/index.ts";

const SHELL_BUILTINS = new Set(["[", "done", "echo", "exit", "false", "fi", "printf", "test", "true"]);
const SHELL_PREFIXES = new Set(["do", "elif", "else", "if", "then", "until", "while"]);
/** The one form of assignment that tmb read before it read package scripts. */
const COUNTER_ASSIGNMENT = /^[a-z][a-z0-9_]*=[0-9]+$/;
const SHELL_ASSIGNMENT = /^([A-Za-z_]\w*)=[\w.,:/@%+-]*$/;
/** Variables that can change which program a name finds, what a runtime loads first, or the settings a program starts with. */
const UNREAD_VARIABLE = /^(?:ENV|IFS|PS4|HOME|XDG_.*|BASH.*|SHELL.*|ZDOTDIR|LD_.*|DYLD_.*|BUN_.*|DENO_.*|NODE_(?!ENV$).*|NPM_.*|PNPM_.*|YARN_.*|COREPACK_.*|GIT_.*|PYTHON.*|PERL.*|RUBY.*|.*(?:PATH|OPTIONS|OPTS|FLAGS|PRELOAD|WRAPPER))$/i;
const SHELL_WRAPPERS = new Set([".", "alias", "bash", "builtin", "cd", "command", "dash", "enable", "env", "eval", "exec", "export", "fish", "hash", "ksh", "local", "nice", "read", "readonly", "set", "sh", "source", "time", "timeout", "trap", "typeset", "unalias", "unset", "xargs", "zsh"]);
const SHELL_TOKEN = /"(?:[^"`\\]|\\.)*"|'[^']*'|&&|\|\||>>?|[<;|()]|[^\s"';&|<>()`\\]+/gy;
const SHELL_OPERATORS = new Set([";", "&&", "||", "|"]);
/** The shells a package manager may run a script with. */
const SCRIPT_SHELLS = ["bash", "sh", "zsh"];

const PACKAGE_DISPATCHERS = new Set(["bunx", "corepack", "npx", "npx-cli.js", "pnpx", "yarnpkg"]);
/** Installed programs that start other scripts or programs: one on PATH behind them would change unseen. */
const SCRIPT_LAUNCHERS = new Set([
  "concurrently", "cross-env", "cross-env-shell", "dotenv", "dotenv-cli", "env-cmd", "lerna", "npm-run-all", "npm-run-all2", "nr", "nx",
  "run-p", "run-s", "server-test", "start-server-and-test", "start-test", "turbo", "wireit",
]);
/** Programs that start what their words or a file of theirs name: in a package script, a change of that program would go unseen. */
const PROGRAM_LAUNCHERS = new Set(["arch", "caffeinate", "doas", "find", "git", "gmake", "just", "make", "ninja", "nohup", "perl", "ruby", "script", "setsid", "stdbuf", "sudo"]);
const PYTHON = /^python[\d.]*$/;
/** A word of a python call that is, or can become, its flag for a module. */
const PYTHON_MODULE = /^-[A-Za-z]*m|\$/;
/**
 * Folders directly in node_modules where tools keep what they derive from files the snapshot or the commit counts already, so
 * a run that writes there changes no dependency. Other dot folders hold packages or generated clients, and count.
 */
export const TOOL_CACHE_FOLDERS = new Set([".cache", ".vite", ".vite-temp"]);
/** A runtime or package manager, by the name it is called by or its real file's. */
const TOOL_NAME = /^(bun|deno|node|npm|pnpm|yarn)(?:js|-cli|-profile|-debug|-?\d[\d.]*)?(?:\.exe|\.[cm]?js)?$/;
const RUNTIMES = new Set(["bun", "deno", "node"]);
/** bun's own commands, which win over a package script of that name. */
const BUN_COMMANDS = new Set(["a", "add", "audit", "build", "c", "check", "ci", "create", "dedupe", "exec", "fmt", "help", "i", "info", "init", "install", "link", "list", "outdated", "patch", "patch-commit", "pm", "prune", "publish", "remove", "repl", "rm", "run", "test", "unlink", "update", "upgrade", "why", "x"]);
/** The installs whose packages the commit's lockfile pins. */
const LOCKED_INSTALLS = new Set(["bun install --frozen-lockfile", "npm ci", "pnpm install --frozen-lockfile", "yarn install --frozen-lockfile", "yarn install --immutable"]);
/** The project's own scripts that an install may run. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];
/** A word that cannot become a flag: no expansion, and only the placeholders tmb fills in. */
const PLAIN_ARGUMENT = /^(?:\{(?:base|tip|files)\}|["']?[\w./][^${]*)$/;
const SOURCE_FILE = /^[\w@+/.-]+\.[cm]?[jt]sx?$/;

const PROGRAMS_MAX = 64;
const SCRIPTS_MAX = 64;
const SHEBANG_BYTES_MAX = 256;
const MACH_O_MAGIC = new Set(["feedface", "cefaedfe", "feedfacf", "cffaedfe", "cafebabe", "bebafeca", "cafebabf", "bfbafeca"]);

/** `redirectedFirst` when a redirection stands before the program's first word. */
type ShellCommand = { program: string; args: string[]; redirectedFirst?: true };

/** A word without the quotes around it. */
const unquoted = (word: string | undefined): string => (word ?? "").replace(/^(['"])(.*)\1$/, "$2");

/** The programs `command` starts, each with its words as written and without its redirections. `onNewForm` is called for a group or an assignment that an earlier tmb did not read. */
function shellCommands(command: string, onNewForm: () => void): ShellCommand[] {
  const commands: ShellCommand[] = [];
  // A literal command substitution has its own runner. More complex expansions fall outside this grammar.
  const text = command.replace(/\$\(\([a-z][a-z0-9_]*[+-][0-9]+\)\)/g, "0").replace(/\$\(([^()]+)\)/g, (_, nested: string) => {
    commands.push(...shellCommands(nested, onNewForm));
    return "$SUBSTITUTION";
  }).trim();
  let atCommand = true;
  let groups = 0;
  let afterGroup = false;
  let redirecting = false;
  /** The words of the command being read, and where its last one ended. */
  let args: string[] = [];
  let reading: ShellCommand | undefined;
  let wordEnd = -1;
  for (let offset = 0; offset < text.length;) {
    const start = offset;
    SHELL_TOKEN.lastIndex = offset;
    const word = SHELL_TOKEN.exec(text)?.[0];
    if (word === undefined || (word.startsWith('"') && word.includes("$("))) throw new Error("unknown shell syntax");
    offset = SHELL_TOKEN.lastIndex;
    if (word === "(") {
      if (!atCommand || redirecting || text[offset] === "(") throw new Error("unknown shell syntax");
      groups++;
      onNewForm();
    } else if (word === ")") {
      if (atCommand || redirecting || --groups < 0) throw new Error("unknown shell syntax");
      afterGroup = true;
    } else if (SHELL_OPERATORS.has(word)) {
      if (atCommand || redirecting) throw new Error("unknown shell syntax");
      atCommand = true;
      afterGroup = false;
    } else if (/^[<>]/.test(word)) {
      if (atCommand || redirecting) throw new Error("unknown shell syntax");
      // The number before a redirection is a file descriptor, not a word of the command.
      if (wordEnd === start && /^[0-9]+$/.test(args.at(-1) ?? "")) args.pop();
      if (args.length === 0 && reading !== undefined) reading.redirectedFirst = true;
      redirecting = true;
    } else if (redirecting) {
      redirecting = false;
      wordEnd = -1;
      if (offset < text.length && !/^[ \t;&|<>)]$/.test(text[offset]!)) throw new Error("compound redirection");
    } else if (atCommand) {
      if (offset < text.length && !/^[ \t;&|<>)]$/.test(text[offset]!)) throw new Error("compound runner word");
      const assigned = SHELL_ASSIGNMENT.exec(word)?.[1];
      if (assigned !== undefined && UNREAD_VARIABLE.test(assigned)) throw new Error("unread variable");
      if (assigned !== undefined && !COUNTER_ASSIGNMENT.test(word)) onNewForm();
      atCommand = assigned !== undefined || SHELL_PREFIXES.has(word);
      if (!atCommand) {
        args = [];
        reading = undefined;
        wordEnd = -1;
        if (!SHELL_BUILTINS.has(word)) {
          const program = unquoted(word);
          if (!/^(?:\/)?[\w.+/-]+$/.test(program) || SHELL_WRAPPERS.has(path.basename(program))) throw new Error("unknown suite runner");
          reading = { program, args };
          commands.push(reading);
        }
      }
    } else {
      if (afterGroup) throw new Error("unknown shell syntax");
      if (wordEnd === start) args.push(`${args.pop()}${word}`);
      else args.push(word);
      wordEnd = offset;
    }
    while (/^[ \t]$/.test(text[offset] ?? "")) offset++;
  }
  if (atCommand || redirecting || groups > 0) throw new Error("incomplete shell command");
  return commands;
}

/** Reads the suite's commands at the commits it may run at, and hands each program's file and each script's text to its two callbacks. */
class SuiteReader {
  private readonly found = new Set<string>();
  private readonly packages = new Map<string, Record<string, unknown>>();
  private scriptsRead = 0;
  private readsNewForm = false;
  private readonly searchPath: string;

  constructor(
    private readonly projectDir: string,
    private readonly commits: readonly string[],
    searchPath: string,
    private readonly shared: readonly string[],
    private readonly snapshot: (file: string) => void,
    private readonly record: (value: unknown) => void,
  ) {
    const search = searchPath.split(path.delimiter);
    const relative = search.findIndex((dir) => !path.isAbsolute(dir));
    this.searchPath = (relative < 0 ? search : search.slice(0, relative)).join(path.delimiter);
  }

  /** Returns whether the suite takes a form that tmb did not read before it read package scripts. */
  read(suite: TestSuite): boolean {
    this.binary("/bin/sh");
    for (const command of [suite.command, suite.retry].filter((each) => each !== undefined)) this.command(command, null);
    return this.readsNewForm;
  }

  /** Reads `text`: a command of the setting when `commit` is null, else a package script's at that commit. */
  private command(text: string, commit: string | null): void {
    for (const each of shellCommands(text, () => void (this.readsNewForm = true))) this.start(each, commit);
  }

  private start({ program, args, redirectedFirst }: ShellCommand, commit: string | null): void {
    const installed = commit === null ? null : this.installed(program);
    const file = installed ?? this.resolve(program, commit !== null);
    const target = realpathSync(file);
    const real = path.basename(target);
    const names = [path.basename(program), real];
    if (names.some((name) => PACKAGE_DISPATCHERS.has(name)) || target.includes("/corepack/")) throw new Error("opaque package dispatcher");
    if (commit !== null && names.some((name) => PROGRAM_LAUNCHERS.has(name) || (PYTHON.test(name) && args.some((word) => PYTHON_MODULE.test(word.replace(/["']/g, "")))))) throw new Error("a launcher of other programs");
    const tools = new Set(names.flatMap((name) => TOOL_NAME.exec(name)?.[1] ?? []));
    if (installed !== null) {
      if (tools.size > 0 || names.some((name) => SCRIPT_LAUNCHERS.has(name.replace(/\.[cm]?js$/, "")))) throw new Error("an installed runtime, package manager or launcher");
      this.tool(installed, program, true);
      return;
    }
    const [tool] = tools;
    const first = unquoted(args[0]);
    if (tool === undefined || (tools.size === 1 && (tool === "bun" || tool === "deno") && first === "test")) {
      if (tool !== undefined && redirectedFirst) this.readsNewForm = true;
      this.binary(file);
      return;
    }
    // A real file with another name may be a version manager's, which picks the program itself.
    if (tools.size > 1 || !TOOL_NAME.test(real)) throw new Error("opaque package script runner");
    this.readsNewForm = true;
    this.tool(file, tool, commit !== null);
    for (const at of commit === null ? this.commits : [commit]) this.dispatched(tool, first, args, at);
    if (this.commits.length === 0) throw new Error("no commit to read");
  }

  /** What a runtime or package manager called with `args` starts at `commit`. */
  private dispatched(tool: string, first: string, args: readonly string[], commit: string): void {
    if (LOCKED_INSTALLS.has([tool, ...args].join(" "))) {
      for (const name of INSTALL_SCRIPTS) this.script(name, [], commit, true);
      return;
    }
    const runs = first === "run";
    const name = unquoted(args[runs ? 1 : 0]);
    const rest = args.slice(runs ? 2 : 1);
    if (!RUNTIMES.has(tool)) {
      if (!runs && first !== "test") throw new Error("opaque package dispatch");
      const end = rest.indexOf("--");
      // These managers take their own flags after the script's name too, up to `--`.
      if (!(end < 0 ? rest : rest.slice(0, end)).every((word) => PLAIN_ARGUMENT.test(word))) throw new Error("opaque package dispatch");
      this.scriptWithHooks(name, rest.filter((_, index) => index !== end), commit);
      return;
    }
    if (tool === "bun" && (runs || !BUN_COMMANDS.has(name)) && Object.hasOwn(this.scriptsAt(commit), name)) {
      if (SOURCE_FILE.test(name)) throw new Error("a script named as a file");
      this.scriptWithHooks(name, rest, commit);
      return;
    }
    if (tool === "node" ? runs : tool === "deno" && !runs) throw new Error("opaque runtime dispatch");
    this.source(name, commit);
  }

  /** The file a runtime runs: the commit pins one of its own, and one given by an absolute path counts itself. */
  private source(file: string, commit: string): void {
    // A `..` after a folder that is a link leads elsewhere than git reads it.
    if (!SOURCE_FILE.test(file) || path.normalize(file) !== file.replace(/^\.\//, "")) throw new Error("unknown source file");
    if (!path.isAbsolute(file)) this.blobAt(commit, file);
    else if (statSync(file).isFile()) this.count(file);
    else throw new Error("unknown source file");
  }

  private scriptWithHooks(name: string, args: readonly string[], commit: string): void {
    this.script(`pre${name}`, [], commit, true);
    this.script(name, args, commit);
    this.script(`post${name}`, [], commit, true);
  }

  private script(name: string, args: readonly string[], commit: string, optional = false): void {
    const scripts = this.scriptsAt(commit);
    if (!Object.hasOwn(scripts, name) && optional) return;
    const text = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
    if (typeof text !== "string" || ++this.scriptsRead > SCRIPTS_MAX) throw new Error("unreadable package script");
    this.record([this.commits.indexOf(commit), name, text]);
    for (const shell of SCRIPT_SHELLS) if (Bun.which(shell, { PATH: this.searchPath }) !== null) this.binary(this.resolve(shell, true));
    this.command([text, ...args].join(" "), commit);
  }

  private scriptsAt(commit: string): Record<string, unknown> {
    let scripts = this.packages.get(commit);
    if (scripts === undefined) {
      const shown = runGit(this.projectDir, ["cat-file", "blob", this.blobAt(commit, "package.json")]);
      if (!shown.ok) throw new Error("unreadable package.json");
      const read = (JSON.parse(shown.stdout) as { scripts?: unknown } | null)?.scripts ?? {};
      if (typeof read !== "object") throw new Error("unreadable package scripts");
      scripts = read as Record<string, unknown>;
      this.packages.set(commit, scripts);
    }
    return scripts;
  }

  /** The object of the regular file at `file`, relative to the project's folder, in `commit`; a link or a missing file throws. */
  private blobAt(commit: string, file: string): string {
    const listed = runGit(this.projectDir, ["ls-tree", commit, "--", file]);
    const object = listed.ok ? /^100(?:644|755) blob ([0-9a-f]+)\t[^\n]*$/.exec(listed.stdout)?.[1] : undefined;
    if (object === undefined) throw new Error("no such file in the commit");
    return object;
  }

  /**
   * The project's own node_modules/.bin entry that a package script's `program` starts, null when there is none to read.
   * Only a shared node_modules counts, and only a file inside it and outside its caches: the caller's snapshot holds those.
   */
  private installed(program: string): string | null {
    const modules = path.resolve(this.projectDir, "node_modules");
    if (program.includes("/") || !this.shared.some((name) => path.resolve(this.projectDir, name) === modules)) return null;
    const file = Bun.which(program, { PATH: path.join(modules, ".bin") });
    if (file === null) return null;
    const [top] = path.relative(realpathSync(modules), realpathSync(file)).split(path.sep);
    if (top === undefined || top === ".." || path.isAbsolute(top) || TOOL_CACHE_FOLDERS.has(top)) throw new Error("a program the snapshot does not hold");
    return file;
  }

  /** The file `program` starts. A package script finds the programs of the packages above it first, which this does not read. */
  private resolve(program: string, inScript: boolean): string {
    if (path.isAbsolute(program)) return program;
    if (program.includes("/") || this.searchPath === "") throw new Error("unknown suite runner");
    for (let dir = this.projectDir; inScript; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, "node_modules", ".bin", program))) throw new Error("a package's own program");
      if (dir === path.dirname(dir)) break;
    }
    const file = Bun.which(program, { PATH: this.searchPath });
    if (file === null) throw new Error("unknown suite runner");
    return file;
  }

  /** Counts a runtime, a package manager or an installed program: a binary, or a script with the runtime its first line names. */
  private tool(file: string, tool: string, inScript: boolean): void {
    const shebang = RUNTIMES.has(tool) ? null : /^#!\s*(\/usr\/bin\/env[ \t]+)?(\S+)[ \t]*\r?\n/.exec(headOf(file).toString("latin1"));
    if (shebang === null) {
      this.binary(file);
      return;
    }
    const [, env, program] = shebang;
    if (env === undefined && !path.isAbsolute(program!)) throw new Error("unknown runtime");
    const runtime = this.resolve(program!, inScript);
    if (!RUNTIMES.has(TOOL_NAME.exec(path.basename(realpathSync(runtime)))?.[1] ?? "")) throw new Error("unknown runtime");
    if (env !== undefined) this.binary("/usr/bin/env");
    this.binary(runtime);
    this.count(file);
  }

  private binary(file: string): void {
    if (this.found.has(file)) return;
    const magic = headOf(file).toString("hex", 0, 4);
    if (magic !== "7f454c46" && !(process.platform === "darwin" && MACH_O_MAGIC.has(magic))) throw new Error("opaque suite runner");
    this.count(file);
  }

  private count(file: string): void {
    if (this.found.has(file)) return;
    if (this.found.size >= PROGRAMS_MAX) throw new Error("too many suite runners");
    this.found.add(file);
    this.snapshot(file);
  }
}

/** The first bytes of a regular file. */
function headOf(file: string): Buffer {
  if (!statSync(file).isFile()) throw new Error("unsupported suite runner");
  const descriptor = openSync(file, "r");
  try {
    const head = Buffer.alloc(SHEBANG_BYTES_MAX);
    return head.subarray(0, readSync(descriptor, head));
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Names every program `suite` starts at `commits`, the tip and the base, in the repo at `projectDir`: `snapshot` gets each
 * one's file, and `record` the text of each package script read. `shared` are the project's shared folders, whose every file
 * the caller has in its snapshot already, but for the TOOL_CACHE_FOLDERS of a node_modules. Returns whether the suite takes a
 * form that tmb did not read before it read package scripts. Throws when it cannot name every program.
 */
export function readSuitePrograms(suite: TestSuite, projectDir: string, commits: readonly string[], searchPath: string | undefined, shared: readonly string[], snapshot: (file: string) => void, record: (value: unknown) => void): boolean {
  if (process.platform === "win32" || searchPath === undefined) throw new Error("unknown shell or search path");
  return new SuiteReader(projectDir, commits, searchPath, shared, snapshot, record).read(suite);
}
