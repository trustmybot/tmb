// `tmb role start` on the user's own API key, with the real command, the real hooks and a stand-in for `claude` that
// tells what it was started with: who has the key, what is recorded, and what ends the run.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readSettings } from "../../../src/engine/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { hostRunLines } from "../../lib/host-runs/index.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { price } from "../../lib/prices.ts";
import { gitRepo, OWN_IDENTITY } from "../../lib/project.ts";
import { withRecordAt } from "../../lib/record.ts";
import { filesHoldingText } from "../../lib/record-texts.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { askToolServer } from "../../lib/tool-server.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const VARIABLE = "TMB_ANTHROPIC_API_KEY";
const HOST_VARIABLE = "ANTHROPIC_API_KEY";
/** Made up, and shaped like no vendor's key. */
const MADE_UP = "made-up-value-for-this-test-only";
/** What the user's own environment may hold that would sign Claude Code in another way or send the key elsewhere. */
const OTHER_SIGN_INS = {
  [HOST_VARIABLE]: "the-users-other-value",
  ANTHROPIC_AUTH_TOKEN: "the-users-token",
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  CLAUDE_CODE_OAUTH_TOKEN: "the-users-sign-in",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CODE_ENTRYPOINT: "claude-desktop",
};
const PAIR = { model: "claude-haiku-5-5", effort: "low" };

type Seen = { args: string[]; env: Record<string, string> };
type Stub = { session: string; lines: string[]; exitCode?: number; stderr?: string; staysOpen?: boolean };

let project: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-api-key-start-")));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

const openAiPrice = (model: string, kind: "input" | "output") => {
  const { cache_ttl, prompt_over, prompt_up_to, valid_from, valid_from_basis, fetched_at, ...row } = price({ vendor: "openai", model, kind, amount: 1, valid_from: "2020-01-01T00:00:00.000Z" });
  return { ...row, kind, cacheTtl: cache_ttl, promptOver: prompt_over, promptUpTo: prompt_up_to, validFrom: valid_from, validFromBasis: valid_from_basis, fetchedAt: fetched_at };
};
const withStore = <T>(use: Parameters<typeof withRecordAt<T>>[1]): T => withRecordAt(project, use);
const seenFile = () => path.join(project, "seen.json");
const seen = () => JSON.parse(readFileSync(seenFile(), "utf8")) as Seen;
const openTask = () => withStore((store) => appendOpenTask(store, project, PLANNER));
const settings = (more: Parameters<typeof writeSettings>[1] = {}) =>
  writeSettings(project, { host_roles: { "claude-code": "planner", codex: "planner" }, ...more });

/** The recorded run's lines, its first event naming `source` for the key, or left out when null, and its end replaced by `result` when given. */
function runLines(source: string | null, result?: Record<string, unknown>): string[] {
  return hostRunLines("claude-code").flatMap((line) => {
    const event = JSON.parse(line) as Record<string, unknown>;
    if (event.subtype === "init") return source === null ? [] : [JSON.stringify({ ...event, apiKeySource: source })];
    return [event.type === "result" && result !== undefined ? JSON.stringify({ type: "result", session_id: event.session_id, ...result }) : line];
  });
}

/** Puts a stand-in named `program` on the PATH of `env`, which raises the host's hooks, tells its start and writes its lines. */
function withStub(program: string, { session, lines, exitCode = 0, stderr = "", staysOpen = false }: Stub, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const bin = path.join(project, "bin");
  mkdirSync(bin, { recursive: true });
  const script = path.join(bin, `${program}.ts`);
  const output = lines.map((line) => `${line.replaceAll("claude-code-session-1", session)}\n`).join("");
  writeFileSync(
    script,
    `import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const cwd = process.cwd();
const hook = (name: string, event: string, more = {}) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", ${JSON.stringify(program === "claude" ? "claude-code" : program)}], { cwd, encoding: "utf8", input: JSON.stringify({ session_id: ${JSON.stringify(session)}, cwd, hook_event_name: event, transcript_path: "/none", ...more }) });
writeFileSync(${JSON.stringify(seenFile())}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
hook("session-start", "SessionStart", { source: "startup" });
process.stderr.write(${JSON.stringify(stderr)});
process.stdout.write(${JSON.stringify(output)});
if (${staysOpen}) await Bun.sleep(40_000);
hook("stop", "Stop");
process.exitCode = ${exitCode};
`,
  );
  const file = path.join(bin, program);
  writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`);
  chmodSync(file, 0o755);
  return { ...env, PATH: `${bin}${path.delimiter}${env.PATH ?? ""}` };
}

const userEnv = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => withParentClimb({ ...process.env, HOME: project, ...OTHER_SIGN_INS, [VARIABLE]: MADE_UP, ...over }) as NodeJS.ProcessEnv;

function start(args: string[], stub: Stub, over: Record<string, string | undefined> = {}, program = "claude") {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "role", "start", ...args], { cwd: project, encoding: "utf8", env: withStub(program, stub, userEnv(over)), input: "" });
  return { status, stdout, stderr };
}

const lastRun = (task: string) => withStore((store) => store.listTaskRuns(task).at(-1)!);
const sessionOf = (id: string) => withStore((store) => store.sessionOf("claude-code", id)!);

describe.skipIf(process.platform === "win32")("a role on the user's own API key", () => {
  test("whose pair says so runs with the key in its environment and its limit on its command, recorded as api while the planner's session keeps its own", () => {
    const task = openTask();
    settings({ role_models: { "claude-code": { worker: { ...PAIR, billing: "api", max_usd: 2.5 } } } });
    spawnSync(process.execPath, [CLI_ENTRY, "hook", "session-start", "--host", "claude-code"], { cwd: project, env: userEnv(), encoding: "utf8", input: JSON.stringify({ session_id: "planner", cwd: project, hook_event_name: "SessionStart", source: "startup" }) });
    withStore((store) => store.setSessionBilling("claude-code", "planner", "subscription"));

    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code"], { session: "paid", lines: runLines(HOST_VARIABLE) });
    expect(ended).toEqual({ status: 0, stdout: "<final answer>\n", stderr: "" });

    const { args, env } = seen();
    expect(env[HOST_VARIABLE]).toBe(MADE_UP);
    for (const name of [VARIABLE, ...Object.keys(OTHER_SIGN_INS).filter((each) => each !== HOST_VARIABLE)]) expect(env).not.toHaveProperty(name);
    expect(env).toMatchObject({ CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" });
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 6)).toEqual(["--model", PAIR.model, "--effort", PAIR.effort, "--max-budget-usd", "2.5"]);

    expect(lastRun(task)).toMatchObject({ role: "worker", billing: "api", requestedModel: PAIR.model, effort: PAIR.effort });
    expect(sessionOf("paid").billing).toBe("api");
    expect(sessionOf("planner").billing).toBe("subscription");
  });

  test("a different family in the range keeps the API source and configured spending cap", () => {
    const task = openTask();
    const range = [{ model: "haiku" }, { model: "opus", effort: "high" }] as const;
    const worker = { model: "sonnet", effort: "medium", range, billing: "api" as const, max_usd: 2.5 };
    settings({ role_models: { "claude-code": { worker } } });
    const flags = ["worker", `task_id=${task}`, "--host", "claude-code", "--model", "opus", "--effort", "high"];
    const stub = { session: "paid-range", lines: runLines(HOST_VARIABLE) };
    expect(start(flags, stub)).toEqual({ status: 0, stdout: "<final answer>\n", stderr: "" });
    expect(seen().args.join(" ")).toContain("--model opus --effort high --max-budget-usd 2.5");
    expect(seen().env[HOST_VARIABLE]).toBe(MADE_UP);
    expect(lastRun(task)).toMatchObject({ requestedModel: "opus", effort: "high", billing: "api" });
    expect(withStore((store) => readSettings(store).role_models?.["claude-code"]?.worker)).toEqual(worker);
    expect(start([...flags, "--max-usd", "3"], stub)).toMatchObject({ status: 1, stderr: expect.stringContaining("cannot raise the role's spending limit") });
  });

  test("started with --billing api runs so for that start alone, up to $5, and writes no setting; the next start of the role is as before", () => {
    const task = openTask();
    settings();
    expect(start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines: runLines(HOST_VARIABLE) }).status).toBe(0);
    expect(seen().args.join(" ")).toContain("--max-budget-usd 5 ");
    expect(lastRun(task).billing).toBe("api");
    expect(withStore((store) => readSettings(store).role_models)).toBeNull();

    expect(start(["worker", `task_id=${task}`, "--host", "claude-code"], { session: "plain", lines: runLines("none") }).status).toBe(0);
    const { args, env } = seen();
    for (const flag of ["--max-budget-usd", "--settings", "Edit(**)"]) expect(args).not.toContain(flag);
    // The user's own environment is theirs, but tmb's variable goes nowhere.
    expect(env).toMatchObject(OTHER_SIGN_INS);
    expect(env).not.toHaveProperty(VARIABLE);
    expect(lastRun(task)).toMatchObject({ billing: null });
    expect(sessionOf("plain").billing).toBeNull();
  });

  test("whose stored pair names a local server runs on the role header's pair with --billing api", () => {
    const task = openTask();
    const server = "http://127.0.0.1:4444";
    const flags = ["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"];
    const stub = { session: "paid-header", lines: runLines(HOST_VARIABLE) };
    settings({ role_models: { "claude-code": { worker: { model: "qwen3:8b", effort: "high", server } } } });
    expect(start(flags, stub)).toEqual({ status: 0, stdout: "<final answer>\n", stderr: "" });
    expect(seen().args.join(" ")).toContain("--model opus --effort medium ");
    expect(JSON.stringify(seen())).not.toContain("qwen3:8b");
    expect(lastRun(task)).toMatchObject({ requestedModel: "opus", effort: "medium", billing: "api" });
  });

  test("names the planner's session it was started from as its session's parent on any host and billing, does not hand that session's id on, and has none from a terminal or a session the record does not hold", () => {
    const task = openTask();
    settings();
    const planner = withStore((store) => store.openSession({ host: "claude-code", hostSessionId: "planner", role: "planner" }));
    const inPlanner = { CLAUDE_CODE_SESSION_ID: "planner" };
    const parentOf = (host: string, session: string) => withStore((store) => store.sessionOf(host, session)!.parentId);
    const worker = ["worker", `task_id=${task}`, "--host"];

    start([...worker, "claude-code", "--billing", "api"], { session: "paid", lines: runLines(HOST_VARIABLE) }, inPlanner);
    expect(seen().env).not.toHaveProperty("CLAUDE_CODE_SESSION_ID");
    expect(parentOf("claude-code", "paid")).toBe(planner);
    start([...worker, "claude-code"], { session: "plain", lines: runLines("none") }, inPlanner);
    expect(parentOf("claude-code", "plain")).toBe(planner);
    start([...worker, "codex"], { session: "other-host", lines: [] }, inPlanner, "codex");
    expect(seen().env).not.toHaveProperty("CLAUDE_CODE_SESSION_ID");
    expect(parentOf("codex", "other-host")).toBe(planner);

    start([...worker, "claude-code"], { session: "from-terminal", lines: runLines("none") });
    expect(parentOf("claude-code", "from-terminal")).toBeNull();
    start([...worker, "claude-code"], { session: "from-elsewhere", lines: runLines("none") }, { CLAUDE_CODE_SESSION_ID: "another-project" });
    expect(parentOf("claude-code", "from-elsewhere")).toBeNull();
  }, 60_000);

  test("is started by a planner's session or a terminal alone: one in a worker's, a reviewer's or a created role's session is refused in one line, starts no host and records nothing", () => {
    const task = openTask();
    settings();
    withStore((store) => {
      store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
      for (const role of ["planner", "worker", "reviewer", "designer"]) store.openSession({ host: "claude-code", hostSessionId: `${role}-session`, role });
      const session = store.openSession({ host: "codex", hostSessionId: "codex-worker", role: "worker" });
      const worker = { kind: "agent", role: "worker", host: "codex", session } as const;
      store.bindRunAgent(worker, store.appendRun(worker, { role: "worker", taskId: task }), "codex-worker", "start-of-codex");
    });
    const events = () => withStore((store) => store["log"].db.query("SELECT count(*) AS n FROM events").get());
    const before = events();
    const command = ["worker", `task_id=${task}`, "--host", "claude-code"];
    // Codex names no session to its commands, which inherit the start's own variables.
    const inside = [...["worker", "reviewer", "designer"].map((role) => [role, { CLAUDE_CODE_SESSION_ID: `${role}-session` }] as const), ["worker", { TMB_START_LINE: `task_id=${task}`, TMB_START_ID: "start-of-codex" }] as const];
    for (const [role, env] of inside) {
      const ended = start(command, { session: "never", lines: [] }, env);
      expect(ended).toMatchObject({ status: 1, stdout: "" });
      expect(ended.stderr.trim().split("\n")).toHaveLength(1);
      expect(ended.stderr).toContain(`this command runs in a ${role}'s session`);
      expect(ended.stderr).toContain("task.start");
    }
    expect(existsSync(seenFile())).toBe(false);
    expect(events()).toEqual(before);

    expect(start(command, { session: "from-planner", lines: runLines("none") }, { CLAUDE_CODE_SESSION_ID: "planner-session" }).status).toBe(0);
    expect(start(command, { session: "typed", lines: runLines("none") }).status).toBe(0);
  }, 60_000);

  test("on a host set up as the reviewer, records its claimed run and session as api too", () => {
    withStore((store) => store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." }));
    settings({ host_roles: { "claude-code": "reviewer", codex: "planner" } });
    expect(start(["designer", "agent=designer", "--host", "claude-code", "--billing", "api", "--max-usd", "1"], { session: "paid", lines: runLines(HOST_VARIABLE) }).status).toBe(0);
    const session = sessionOf("paid");
    expect(session.billing).toBe("api");
    expect(withStore((store) => store.claimedRun(session.id))).toMatchObject({ role: "designer", billing: "api", outcome: "finished" });
  });

  test.each([undefined, "", "  "])("with the key missing or blank (%p), is refused in one line before the host runs and before anything is recorded", (value) => {
    const task = openTask();
    settings();
    const events = () => withStore((store) => store["log"].db.query("SELECT count(*) AS n FROM events").get());
    const before = events();
    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines: [] }, { [VARIABLE]: value });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(ended.stderr.trim().split("\n")).toHaveLength(1);
    expect(ended.stderr).toContain(VARIABLE);
    expect(ended.stderr).toContain(`An ${HOST_VARIABLE} in the environment is not used by itself`);
    expect(existsSync(seenFile())).toBe(false);
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    expect(events()).toEqual(before);
  });

  test("that Claude Code signs in another way is ended at once, exits 1 with one line and is recorded as failed", () => {
    const task = openTask();
    settings();
    const init = runLines("none").filter((line) => line.includes('"init"'));
    const began = Date.now();
    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines: init, staysOpen: true });
    expect(Date.now() - began).toBeLessThan(25_000);
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(ended.stderr.trim().split("\n")).toHaveLength(1);
    expect(ended.stderr).toContain('Claude Code signed in with "none" and not with the key');
    const run = lastRun(task);
    expect(run).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: expect.stringContaining('signed in with "none"'), endedAt: expect.any(String) });
  });

  test("that ends well and never says how it signed in is taken as failed", () => {
    const task = openTask();
    settings();
    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines: runLines(null) });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(ended.stderr).toContain("Claude Code did not say how it signed in");
    expect(lastRun(task)).toMatchObject({ outcome: "stopped", stopCause: "failed" });
  });

  const OVER = {
    subtype: "error_max_budget_usd",
    is_error: true,
    errors: ["Reached maximum budget ($0.5)"],
    terminal_reason: "budget_exhausted",
    total_cost_usd: 0.00110868,
    usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
    model_usage_since_last_result: { "claude-haiku-5-5": { inputTokens: 40, outputTokens: 7, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.00110868 } },
  };
  test("that reaches its limit is stopped with the cause max_budget and the limit, a created role's run on no task too", () => {
    const task = openTask();
    withStore((store) => store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." }));
    settings();
    const paid = ["--host", "claude-code", "--billing", "api", "--max-usd", "0.5"];
    const lines = runLines(HOST_VARIABLE, OVER);
    expect(start(["worker", `task_id=${task}`, ...paid], { session: "paid", lines, exitCode: 1 }).status).toBe(1);
    const stopped = { outcome: "stopped", stopCause: "max_budget", stopDetail: expect.stringContaining("the run reached its limit of $0.5") };
    expect(lastRun(task)).toMatchObject({ ...stopped, cost: [{ model: "claude-haiku-5-5", inputTokens: 40, outputTokens: 7 }] });
    expect(start(["designer", "agent=designer", ...paid], { session: "drawing", lines, exitCode: 1 }).status).toBe(1);
    expect(withStore((store) => store.claimedRun(sessionOf("drawing").id))).toMatchObject(stopped);
  });

  test("on an account with no credit is stopped as failed with the API's words, though its status says success", () => {
    const task = openTask();
    settings();
    const words = "Credit balance is too low · Add funds: clau.de/add-funds";
    const lines = runLines(HOST_VARIABLE, { subtype: "success", is_error: true, result: words, total_cost_usd: 0, num_turns: 1, stop_reason: "stop_sequence" });
    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines, exitCode: 1 });
    expect(ended.status).toBe(1);
    expect(ended.stderr).toContain(words);
    expect(lastRun(task)).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: words });
  });

  test("on Codex never takes another provider's stored model to OpenAI, and starts on an OpenAI model named for the start", () => {
    const task = openTask();
    const stored = (worker: { model: string; billing?: "api" }) => settings({ role_models: { codex: { worker } } });
    const resold = "anthropic/claude-opus-4.7";
    // With a price for each, nothing but the provider stops a start.
    const priced = ["gpt-oss:20b", "gpt-6-luna", "gpt-6.3-astra", resold];
    withStore((store) => store.prices.addPrices({ prices: priced.flatMap((model) => [openAiPrice(model, "input"), openAiPrice(model, "output")]), days: [] }, [{ provider: "openai", models: priced }]));
    const home = path.join(project, "codex-home");
    mkdirSync(home);
    const startWith = (codexSettings: string, ...more: string[]) => {
      writeFileSync(path.join(home, "config.toml"), codexSettings);
      rmSync(seenFile(), { force: true });
      return start(["worker", `task_id=${task}`, "--host", "codex", ...more], { session: "codex-paid", lines: [] }, { CODEX_HOME: home, TMB_OPENAI_API_KEY: MADE_UP }, "codex");
    };
    const onOllama = 'model = "gpt-oss:20b"\nmodel_provider = "ollama"\n';
    const refusedOn = (codexSettings: string, names: string[], step: string, ...more: string[]) => {
      const ended = startWith(codexSettings, ...more);
      expect(ended).toMatchObject({ status: 1, stdout: "" });
      for (const part of [...names.map((name) => `"${name}"`), "as far as tmb can tell", `name another model with --model, or ${step}`]) expect(ended.stderr).toContain(part);
      expect(existsSync(seenFile())).toBe(false);
      expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    };
    const refusedWith = (step: string, ...more: string[]) => refusedOn(onOllama, ["gpt-oss:20b", "ollama"], step, ...more);
    const catalog = path.join(home, "models_cache.json");
    for (const listed of [true, false]) {
      if (listed) writeFileSync(catalog, JSON.stringify({ models: [{ slug: "gpt-6-luna" }] }));
      else rmSync(catalog);
      // A family tmb knows, of another vendor than the API's.
      stored({ model: resold });
      refusedOn('model_provider = "openrouter"\n', [resold, "openrouter"], "leave out --billing api", "--billing", "api");
      stored({ model: "gpt-oss:20b", billing: "api" });
      for (const asked of [[], ["--billing", "api"]]) refusedWith("change the role's model or billing in role_models", ...asked);
      stored({ model: "gpt-oss:20b" });
      for (const named of [[], ["--model", "gpt-oss:20b"]]) refusedWith("leave out --billing api", "--billing", "api", ...named);
    }
    const modelStarted = () => seen().args[seen().args.indexOf("-m") + 1];
    startWith(onOllama, "--billing", "api", "--model", "gpt-6-luna");
    expect(modelStarted()).toBe("gpt-6-luna");
    expect(seen().args.join(" ")).toContain('model_provider="tmb_openai_');
    startWith(onOllama);
    expect(modelStarted()).toBe("gpt-oss:20b");
    // A model of one of OpenAI's families may be newer than the catalog, or than tmb's own list when none was read.
    stored({ model: "gpt-6.3-astra" });
    for (const listed of [false, true]) {
      if (listed) writeFileSync(catalog, JSON.stringify({ models: [{ slug: "gpt-6-luna" }] }));
      startWith('model_provider = "proxy"\n', "--billing", "api");
      expect(modelStarted()).toBe("gpt-6.3-astra");
      expect(seen().args.join(" ")).toContain('model_provider="tmb_openai_');
    }
  });

  test("leaves the key's value in no argument, setting, record or line of output, even when the host writes it", () => {
    const task = openTask();
    settings();
    const lines = [`plain text with ${MADE_UP}`, ...runLines(HOST_VARIABLE, { subtype: "error_during_execution", is_error: true, errors: [`refused ${MADE_UP}`], result: `the answer has ${MADE_UP}` })];
    const ended = start(["worker", `task_id=${task}`, "--host", "claude-code", "--billing", "api"], { session: "paid", lines, stderr: `a warning with ${MADE_UP}\n`, exitCode: 1 });
    expect(ended.stderr).toContain("a warning with <API key>");
    expect(ended.stderr).toContain("refused <API key>");
    expect(seen().env[HOST_VARIABLE]).toBe(MADE_UP);
    expect(lastRun(task).stopDetail).toBe("refused <API key>");
    for (const text of [ended.stdout, ended.stderr, JSON.stringify(seen().args)]) expect(text).not.toContain(MADE_UP);
    expect(filesHoldingText(path.join(project, ".tmb"), MADE_UP)).toEqual([]);
  });

  test("does not hand its key to a task's checks or to another host's start", async () => {
    const task = openTask();
    const told = path.join(project, "check-env.txt");
    gitRepo(project, { ".gitignore": "/*\n!/.gitignore\n" }, "main", OWN_IDENTITY);
    settings({ checks: [`env > '${told}'`], base_branch: "main", role_models: { "claude-code": { worker: { ...PAIR, billing: "api" } } } });
    start(["worker", `task_id=${task}`, "--host", "codex"], { session: "other", lines: [] }, {}, "codex");
    expect(Object.values(seen().env)).not.toContain(MADE_UP);

    const tmb = path.join(project, "tmb-from-source");
    writeFileSync(tmb, `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
    chmodSync(tmb, 0o755);
    // As the planner's tool server has it, and as the one of a role that the key pays for does.
    const inPaidRole = { [HOST_VARIABLE]: MADE_UP, TMB_START_LINE: `task_id=${task}`, TMB_START_ID: "one-start", TMB_START_BILLING: "api" };
    for (const over of [{}, inPaidRole]) {
      rmSync(told, { force: true });
      const [answer] = await askToolServer(tmb, project, userEnv(over), [{ name: "check_dry_run", args: { role: "planner" } }]);
      expect(answer).toMatchObject({ ok: true });
      const checked = readFileSync(told, "utf8");
      expect(checked).toContain("PATH=");
      expect(checked).not.toContain(MADE_UP);
      expect(checked).not.toContain(VARIABLE);
    }
  });

  test.each([
    [["worker", "LINE", "--host", "antigravity", "--billing", "api"], 1, "Antigravity (antigravity) takes no API key from tmb yet"],
    [["worker", "LINE", "--host", "claude-code", "--billing", "api", "--server", "http://127.0.0.1:9", "--model", "m"], 1, "a local server takes no key"],
    [["worker", "LINE", "--host", "claude-code", "--max-usd", "2"], 1, "--max-usd needs --billing api"],
    [["planner", "--host", "claude-code", "--billing", "api"], 1, "takes no --billing"],
    [["worker", "LINE", "--host", "claude-code", "--billing", "subscription"], 2, "--billing takes api alone"],
    [["worker", "LINE", "--host", "claude-code", "--billing", "api", "--max-usd", "0"], 2, "--max-usd takes a positive number"],
  ] as const)("options that do not fit are refused before the host runs: %p", (args, status, why) => {
    const task = openTask();
    settings({ host_roles: { "claude-code": "planner", antigravity: "planner" } });
    const ended = start(args.map((arg) => (arg === "LINE" ? `task_id=${task}` : arg)), { session: "paid", lines: [] });
    expect(ended).toMatchObject({ status, stdout: "" });
    expect(ended.stderr).toContain(why);
    expect(existsSync(seenFile())).toBe(false);
  });
});
