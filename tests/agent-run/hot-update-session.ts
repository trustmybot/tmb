// The scratch world of one hot-update scenario, and the Claude Code session driven in it. The world
// holds its own HOME, Claude Code config, tmb state, installed tmb and project, and every process
// gets only the variables named here, so nothing of the user's install, record, sessions, config or
// login is read or written.
import { Database } from "bun:sqlite";
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectDbPath } from "../../src/engine/workspace/project.ts";
import { CodeGraphReleases } from "../lib/code-graph-release.ts";
import { writeSettings } from "../lib/config.ts";
import { git, pathOf, tempDir } from "../lib/driver.ts";
import { WorldProcesses } from "./hot-update-processes.ts";
import { script, scriptedModel, type ToolCall } from "./hot-update-model.ts";
import { BUILD_GRAPHS } from "../lib/first-graph.ts";

/** Longer than any step of a scenario takes on a busy machine; a step that takes longer hangs. */
const STEP_TIMEOUT_MS = 60_000;
const END_TIMEOUT_MS = 8_000;
/** The user's variables a process needs to run at all; every other one stays out. */
const PASSED_VARIABLES = ["LANG", "LC_ALL", "USER", "LOGNAME", "SHELL", "TERM"];
/** Nothing listens on the discard port, so no update is looked up or downloaded. */
const NO_SERVER = "http://127.0.0.1:9";
/** Where each scenario's tmb downloads its code-graph. */
const codeGraph = CodeGraphReleases.installed();

/** A session's entry in tmb's state folder; `front` is absent from builds whose front never moves. */
export type SessionEntry = { pid: number; build?: string; front?: string; waitReason?: string; moveError?: string };

export type World = {
  /** The scenario's own temp folder, which holds everything below. */
  root: string;
  project: string;
  installed: string;
  env: Record<string, string>;
  mcpConfig: string;
  /** Every process started in this world, and theirs. */
  processes: WorldProcesses;
  /** Runs a command in the project to its end; throws with its output when it fails. */
  typed(command: string, ...args: string[]): Promise<string>;
  /** Puts `bin` in place of the installed tmb, as an update does. */
  install(bin: string): void;
  /** The running session's entry, or null before it has one. */
  entry(): SessionEntry | null;
  /** The record's schema version. */
  schema(): number;
  /** The session's entry and the record's schema version, in one line. */
  evidence(): string;
};

/** Sets up a git project with the tmb `bin` installed and wired to Claude Code. */
export async function world(name: string, bin: string, claude: string): Promise<World> {
  const root = tempDir(`tmb-hot-update-${name}`);
  const at = (...parts: string[]) => path.join(root, ...parts);
  const processes = new WorldProcesses(root);
  const [home, project, state, installed] = [at("home"), at("project"), at("state"), at("home", ".local", "bin", "tmb-dev")];
  for (const folder of [path.dirname(installed), project, state, at("bin"), at("tmp")]) mkdirSync(folder, { recursive: true });
  symlinkSync(path.resolve(claude), at("bin", "claude"));
  // No language tool is downloaded for the code graph.
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));

  const env: Record<string, string> = {
    PATH: `${at("bin")}${path.delimiter}${pathOf()}`,
    HOME: home,
    CLAUDE_CONFIG_DIR: at("claude-config"),
    CODEX_HOME: at("codex"),
    TMPDIR: at("tmp"),
    // Claude Code keeps its tasks' output in a fixed temp folder, not in TMPDIR.
    CLAUDE_CODE_TMPDIR: at("tmp"),
    TMB_STATE_DIR: state,
    TMB_RELEASES_URL: NO_SERVER,
    TMB_RELEASES_API: NO_SERVER,
    ...codeGraph.env(),
    TMB_NO_FEEDBACK: "1",
  };
  for (const variable of PASSED_VARIABLES) if (process.env[variable] !== undefined) env[variable] = process.env[variable];

  const install = (file: string) => {
    copyFileSync(file, `${installed}.new`, constants.COPYFILE_FICLONE);
    renameSync(`${installed}.new`, installed);
  };
  const typed = async (command: string, ...args: string[]) => {
    const child = Bun.spawn([command, ...args], { cwd: project, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: STEP_TIMEOUT_MS });
    processes.started(child.pid);
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (status !== 0) throw new Error(`${path.basename(command)} ${args.join(" ")} exited ${status}: ${stdout}${stderr}`);
    return stdout.trim();
  };
  const entry = (): SessionEntry | null => {
    const sessions = path.join(state, "sessions");
    const file = existsSync(sessions) ? readdirSync(sessions).find((found) => found.endsWith(".json")) : undefined;
    return file === undefined ? null : (JSON.parse(readFileSync(path.join(sessions, file), "utf8")) as SessionEntry);
  };
  const schema = () => {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    } finally {
      db.close();
    }
  };
  const evidence = () => {
    const found = entry();
    const session = found === null ? "no session entry" : `session entry: build ${found.build ?? "none"}, front ${found.front ?? "none"}, pid ${found.pid}`;
    const why = [found?.waitReason, found?.moveError].filter(Boolean).map((reason) => `, ${reason}`);
    return `${session}${why.join("")}; record user_version ${schema()}`;
  };

  install(bin);
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "tmb hot update");
  git(project, "config", "user.email", "hot-update@example.com");
  writeFileSync(path.join(project, "a.ts"), "export const a = 1;\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "Add a");
  await typed(installed, "init", "--host", "claude-code");
  await typed(installed, ...BUILD_GRAPHS);
  writeSettings(project, { base_branch: "main" });

  const mcpConfig = at("mcp.json");
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { tmb: { command: installed, args: ["mcp", "--host", "claude-code"], env } } }));
  return { root, project, installed, env, mcpConfig, processes, typed, install, entry, schema, evidence };
}

export type Answer = { error: boolean; text: string };
/** One tool call the session made: `answer` settles with its result, and `answered` says whether it has. */
export type Call = { answered: boolean; answer: Promise<Answer> };

type StreamBlock = { type: string; id?: string; name?: string; tool_use_id?: string; is_error?: boolean; content?: string | { text?: string }[] };
type StreamMessage = { type: string; parent_tool_use_id?: string | null; message?: { content: string | StreamBlock[] } };

/** One Claude Code session on the scripted model, open for several turns until `end`. */
export class Session {
  readonly model = scriptedModel();
  private readonly child;
  private readonly listeners = new Set<(message: StreamMessage) => void>();
  private stderr = "";

  /** `env` holds variables for claude beside the world's own. */
  constructor(at: World, env: Readonly<Record<string, string>> = {}) {
    const args = ["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--model", "haiku", "--no-session-persistence"];
    args.push("--setting-sources", "project,local", "--mcp-config", at.mcpConfig, "--strict-mcp-config", "--allowedTools", "mcp__tmb__*,Agent,ToolSearch");
    this.child = Bun.spawn([path.join(at.root, "bin", "claude"), ...args], {
      cwd: at.project,
      // The key is no key: the scripted model reads none, and a value keeps claude from looking for a login.
      env: { ...at.env, ANTHROPIC_BASE_URL: this.model.url, ANTHROPIC_API_KEY: "not-a-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    at.processes.started(this.child.pid);
    void this.read();
    void new Response(this.child.stderr).text().then((text) => (this.stderr = text));
  }

  private async read(): Promise<void> {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of this.child.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines.filter((text) => text.trim() !== "")) {
        const message = JSON.parse(line) as StreamMessage;
        for (const listener of [...this.listeners]) listener(message);
      }
    }
  }

  /** The first value `pick` finds in a later message; rejects when `what` never comes or claude exits. */
  private next<T>(what: string, pick: (message: StreamMessage) => T | undefined): Promise<T> {
    const found = new Promise<T>((resolve, reject) => {
      const listener = (message: StreamMessage) => {
        const value = pick(message);
        if (value !== undefined) settle(() => resolve(value));
      };
      const timer = setTimeout(() => settle(() => reject(new Error(`${what} did not come in ${STEP_TIMEOUT_MS / 1000} s`))), STEP_TIMEOUT_MS);
      const settle = (done: () => void) => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        done();
      };
      this.listeners.add(listener);
      void this.child.exited.then((status) => settle(() => reject(new Error(`claude exited ${status} before ${what}: ${this.stderr.trim()}`))));
    });
    // A scenario that failed on one wait leaves the others behind.
    found.catch(() => {});
    return found;
  }

  /** The next call of `tool` that a subagent makes, or the main session does; resolves once it is made. */
  private async made(tool: string, bySubagent: boolean): Promise<Call> {
    const blocks = (message: StreamMessage) => (Array.isArray(message.message?.content) && Boolean(message.parent_tool_use_id) === bySubagent ? message.message.content : []);
    let answer: Promise<Answer> | undefined;
    await this.next(`a call of ${tool}`, (message) => {
      const id = message.type === "assistant" ? blocks(message).find((block) => block.type === "tool_use" && block.name === tool)?.id : undefined;
      // Listened for from here on, so an answer that comes at once is not missed.
      if (id !== undefined) {
        answer = this.next(`the answer of ${tool}`, (later) => {
          const result = later.type === "user" ? blocks(later).find((block) => block.tool_use_id === id) : undefined;
          if (result === undefined) return undefined;
          const text = typeof result.content === "string" ? result.content : (result.content ?? []).map((part) => part.text ?? "").join("\n");
          return { error: result.is_error === true, text };
        });
      }
      return id;
    });
    const call: Call = { answered: false, answer: answer! };
    void call.answer.then(() => (call.answered = true)).catch(() => {});
    return call;
  }

  /** One turn: the Human's message has the model take `steps`; resolves when the turn ends. */
  async turn(steps: ToolCall[][]): Promise<void> {
    const ended = this.next("the end of the turn", (message) => (message.type === "result" ? true : undefined));
    this.child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: script(steps) } })}\n`);
    await this.child.stdin.flush();
    await ended;
  }

  /** Has the session call one of tmb's tools; resolves once the call is made. */
  async start(tool: string, input: Record<string, unknown>): Promise<Call> {
    const made = this.made(`mcp__tmb__${tool}`, false);
    this.turn([[{ name: `mcp__tmb__${tool}`, input }]]).catch(() => {});
    return made;
  }

  /** Has the session call one of tmb's tools and end its turn; returns the call's answer. */
  call(tool: string, input: Record<string, unknown>): Promise<Answer> {
    return this.callByName(`mcp__tmb__${tool}`, input);
  }

  /** Has the session load the full definition of one of tmb's tools through the host's tool search; returns the search's answer. */
  loadTool(tool: string): Promise<Answer> {
    return this.callByName("ToolSearch", { query: `select:mcp__tmb__${tool}`, max_results: 1 });
  }

  private async callByName(name: string, input: Record<string, unknown>): Promise<Answer> {
    const made = this.made(name, false);
    await this.turn([[{ name, input }]]);
    return (await made).answer;
  }

  /** Has a background subagent call one of tmb's tools; resolves once the main session's turn has ended and the call is made. */
  async startInSubagent(tool: string, input: Record<string, unknown>): Promise<Call> {
    const made = this.made(`mcp__tmb__${tool}`, true);
    const prompt = script([[{ name: `mcp__tmb__${tool}`, input }]]);
    await this.turn([[{ name: "Agent", input: { description: "a long call", prompt, subagent_type: "general-purpose", run_in_background: true } }]]);
    return made;
  }

  /** Closes the session as its host does; its tool server's processes have to end by themselves. */
  async end(): Promise<void> {
    void this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), END_TIMEOUT_MS);
    await this.child.exited;
    clearTimeout(timer);
    this.model.stop();
  }
}
