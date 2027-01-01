// A role on Codex that asks the planner a question midway and goes on once it is answered, with the real command, hooks and
// tool server, and a stand-in for `codex` that keeps one rollout per thread, whose token totals run on when it is resumed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import "../../../src/adapters/index.ts";
import { localSessionEnvironment, type ModelUsage, writeSetting } from "../../../src/engine/index.ts";
import { OPERATIONS, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { allDone } from "../../lib/checklist.ts";
import { hostReportOf } from "../../lib/record-rows.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { executableIn, killed, until } from "../../lib/stand-in-process.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { commitWork, context, HUMAN, PLANNER, project, spec, store, useTaskProject } from "../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);
/** For a test that starts tmb, its hooks and its tool server several times over. */
const SEVERAL_STARTS_MS = 60_000;
useTaskProject();

const THREAD = "0198c0de-0000-7000-8000-000000000001";
const MODEL = "gpt-6-luna";
const LOCAL_MODEL = "qwen3:8b";
const QUESTION = { question: "Which format does the export take?", options: ["CSV", "JSON"], recommended: "JSON" };

type Call = { name: string; args: Record<string, unknown> };
/** One turn of the stand-in: tmb's tools it calls, the new input tokens it uses, whether Codex runs its end hooks, whether it hangs once its tools answered, and the plan its token line names. */
type Turn = { calls?: Call[]; tokens: number; endHooks?: boolean; hangs?: boolean; plan?: string };
type Seen = { args: string[]; prompt: string; cwd: string; answers: { ok: boolean; text: string }[] };

const codexHome = () => path.join(project, "codex-home");
const rollout = () => path.join(codexHome(), "sessions", "2026", "12", "26", `rollout-2026-12-26T10-00-00-${THREAD}.jsonl`);
const seenFile = () => path.join(project, "seen.json");
const seen = () => JSON.parse(readFileSync(seenFile(), "utf8")) as Seen;
const pidFile = () => path.join(project, "codex.pid");

let server: ReturnType<typeof Bun.serve>;
const serverUrl = () => `http://127.0.0.1:${server.port}`;
beforeEach(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => (new URL(request.url).pathname === "/v1/models" ? Response.json({ data: [{ id: LOCAL_MODEL }] }) : new Response("no", { status: 404 })),
  });
  mkdirSync(codexHome(), { recursive: true });
  writeFileSync(path.join(codexHome(), "config.toml"), `[mcp_servers.tmb]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(CLI_ENTRY)}, "mcp", "--host", "codex"]\n`);
});
afterEach(() => server.stop(true));

const script = (name: string, body: string): string => executableIn(path.join(project, "bin"), name, body);

function standIn({ calls = [], tokens, endHooks = true, hangs = false, plan }: Turn): string {
  const tmb = script("tmb-from-source", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
  const file = script(
    "codex.ts",
    `import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askToolServer } from ${JSON.stringify(path.join(REPO_ROOT, "tests/lib/tool-server.ts"))};
const args = process.argv.slice(2);
const cwd = process.cwd();
const file = ${JSON.stringify(rollout())};
const at = args.indexOf("resume");
const resumed = at !== -1;
if (args.at(-1) !== "-" || (resumed && (args[at + 1] !== "${THREAD}" || at !== args.length - 3 || !existsSync(file)))) process.exit(2);
writeFileSync(${JSON.stringify(pidFile())}, String(process.pid));
const prompt = readFileSync(0, "utf8");
const provider = args.find((arg) => arg.startsWith("model_provider="))?.split('"')[1] ?? "openai";
const model = args[args.indexOf("-m") + 1];
const write = (type: string, payload: object) => {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\\n");
};
const say = (line: object) => process.stdout.write(JSON.stringify(line) + "\\n");
const hook = (name: string, event: string, more = {}) =>
  spawnSync(process.execPath, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "codex"], { cwd, encoding: "utf8", input: JSON.stringify({ session_id: "${THREAD}", cwd, hook_event_name: event, transcript_path: file, ...more }) });
const totals = resumed ? readFileSync(file, "utf8").trim().split("\\n").map((line) => JSON.parse(line)).filter(({ payload }) => payload.type === "token_count").map(({ payload }) => payload.info.total_token_usage) : [];
const before = totals.at(-1) ?? { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 };
if (!resumed) write("session_meta", { id: "${THREAD}", model_provider: provider });
say({ type: "thread.started", thread_id: "${THREAD}" });
hook("session-start", "SessionStart", { source: resumed ? "resume" : "startup", model });
hook("user-prompt-submit", "UserPromptSubmit", { prompt, model });
say({ type: "turn.started" });
write("turn_context", { model, effort: "low" });
const calls = ${JSON.stringify(calls)};
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TMB_START_")));
const answers = await askToolServer(${JSON.stringify(tmb)}, cwd, env, calls, { host: "codex", meta: { sessionId: "${THREAD}" } });
for (const [index, { name }] of calls.entries()) {
  const id = "call_${tokens}_" + index;
  write("response_item", { type: "function_call", namespace: "mcp__tmb__", name, arguments: "{}", call_id: id });
  write("response_item", { type: "function_call_output", call_id: id, output: "ok" });
  say({ type: "item.completed", item: { id: "item_" + index, type: "mcp_tool_call", server: "tmb", tool: name, status: "completed", result: { content: [{ type: "text", text: "ok" }] } } });
}
const used = { input_tokens: before.input_tokens + ${tokens} + 20, cached_input_tokens: before.cached_input_tokens + 20, output_tokens: before.output_tokens + 3, reasoning_output_tokens: before.reasoning_output_tokens + 1 };
write("event_msg", { type: "token_count", info: { total_token_usage: used, last_token_usage: { input_tokens: ${tokens} + 20 } }${plan === undefined ? "" : `, rate_limits: { plan_type: ${JSON.stringify(plan)} }`} });
writeFileSync(${JSON.stringify(seenFile())}, JSON.stringify({ args, prompt, cwd, answers }));
if (${hangs}) await Bun.sleep(60_000);
if (${endHooks}) hook("stop", "Stop");
say({ type: "item.completed", item: { id: "item_last", type: "agent_message", text: "last words" } });
say({ type: "turn.completed", usage: used });
if (${endHooks}) hook("session-end", "SessionEnd");
process.exit(0);
`,
  );
  script("codex", `#!/bin/sh\nexec '${process.execPath}' '${file}' "$@"\n`);
  return path.join(project, "bin");
}

function startBeside(args: string[], turn: Turn, extraEnv?: NodeJS.ProcessEnv) {
  rmSync(seenFile(), { force: true });
  const env = withParentClimb({ ...process.env, HOME: project, CODEX_HOME: codexHome(), PATH: `${standIn(turn)}${path.delimiter}${process.env.PATH ?? ""}`, ...extraEnv }) as Record<string, string>;
  return Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...args], { cwd: project, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
}

async function start(args: string[], turn: Turn, extraEnv?: NodeJS.ProcessEnv) {
  const child = startBeside(args, turn, extraEnv);
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { status, stdout, stderr };
}

/** Kills a start and its Codex once the role asked, before any hook of its end. */
async function startKilledOnceAsked(args: string[], tokens: number): Promise<void> {
  const child = startBeside(args, { calls: [ask], tokens, hangs: true });
  await until(() => existsSync(seenFile()) && (store.runs.startProcesses(lastRun().id)?.length ?? 0) === 2);
  child.kill("SIGKILL");
  await child.exited;
  await killed(Number(readFileSync(pidFile(), "utf8")));
}

let task: string;
let worktree: string;
beforeEach(() => {
  writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
  ({ id: task, worktree } = taskStart(store, PLANNER, spec(), context()));
});

const ask: Call = { name: "question_ask", args: { role: "worker", ...QUESTION } };
const closing = (): Call => ({ name: "task_close", args: { role: "worker", ...allDone(store, task) } });
const runs = () => store.listTaskRuns(task);
const lastRun = () => runs().at(-1)!;
const HOSTED = () => ["worker", `task_id=${task}`, "--host", "codex", "--model", MODEL, "--effort", "low"];

/** Answers the last run's question and gives the arguments that go on with it. */
async function answeredResume(): Promise<string[]> {
  const { id } = store.questions.ofRun(lastRun().id)!;
  await OPERATIONS.question_answer.run(store, PLANNER, { id, answer: "JSON, as the other exports do", answered_by: "user" }, context());
  return ["worker", "--resume", id];
}

const own = (inputTokens: number) => ({ inputTokens, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 0 });
const sum = (usages: ModelUsage[][], field: "inputTokens" | "outputTokens" | "cacheReadTokens") => usages.flat().reduce((total, usage) => total + usage[field], 0);
/** The thread's whole use, as its rollout last totals it. */
function conversationTotal() {
  const { payload } = readFileSync(rollout(), "utf8").trim().split("\n").map((line) => JSON.parse(line)).findLast((line) => line.payload.type === "token_count");
  const { input_tokens, cached_input_tokens, output_tokens } = payload.info.total_token_usage;
  return { inputTokens: input_tokens - cached_input_tokens, outputTokens: output_tokens, cacheReadTokens: cached_input_tokens };
}
function expectToAddUp(): void {
  const costs = runs().map(({ cost }) => cost!);
  expect({ inputTokens: sum(costs, "inputTokens"), outputTokens: sum(costs, "outputTokens"), cacheReadTokens: sum(costs, "cacheReadTokens") }).toEqual(conversationTotal());
}

describe.skipIf(process.platform === "win32")("a role on Codex that asks a question midway", () => {
  test.each([
    ["its stop hook", true],
    ["its rollout, when Codex ran no end hook", false],
  ])("ends as input_required, is answered, and goes on in the same thread as a run of its own that closes the task, with only its own use by %s", async (_, endHooks) => {
    const asked = await start(HOSTED(), { calls: [ask], tokens: 100, endHooks });
    const first = seen();
    expect(first.answers).toMatchObject([{ ok: true, text: expect.stringContaining("End your turn now") }]);
    expect(asked).toMatchObject({ status: 0, stderr: "" });
    expect(asked.stdout).toStartWith(`The worker asks a question and waits for the answer:\n\n${QUESTION.question}`);
    const [run] = runs();
    expect(run).toMatchObject({ outcome: "stopped", stopCause: "input_required", usageSource: "transcript", cost: [own(100)], toolCalls: 1 });

    const resume = await answeredResume();
    commitWork(worktree);
    expect(await start(resume, { calls: [closing()], tokens: 7, endHooks })).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    const next = seen();
    expect(next.answers).toMatchObject([{ ok: true }]);
    expect(store.getTask(task)?.state).toBe("done");
    expect(next.args).toEqual([...first.args.slice(0, -1), "resume", THREAD, "-"]);
    expect(next.cwd).toBe(first.cwd);
    expect(next.prompt).toContain(QUESTION.question);
    expect(next.prompt).toContain("The user's answer: JSON, as the other exports do");

    const [before, after] = runs();
    expect(before).toEqual(run!);
    expect(after).toMatchObject({ resumedFrom: run!.id, sessionId: run!.sessionId, outcome: "finished", stopCause: null, requestedModel: MODEL, model: MODEL, effort: "low", usageSource: "transcript", cost: [{ ...own(7), parts: [own(7)] }], toolCalls: 1, tools: { mcp__tmb__task_close: { calls: 1 } } });
    expect(hostReportOf(store, after!.id)).toMatchObject({ hostSessionId: THREAD, turns: 1, tokens: [{ input_tokens: 27, cached_input_tokens: 20, output_tokens: 3, reasoning_output_tokens: 1 }] });
    expectToAddUp();
  }, SEVERAL_STARTS_MS);

  test("counts each run's own use after the start and its Codex were killed, for the first run and for one that went on", async () => {
    await startKilledOnceAsked(HOSTED(), 100);
    await startKilledOnceAsked(await answeredResume(), 30);
    expect(await start(await answeredResume(), { tokens: 7 })).toMatchObject({ status: 0, stderr: "" });
    const [first, second, third] = runs();
    expect(first).toMatchObject({ stopCause: "input_required", usageSource: "transcript", cost: [own(100)], toolCalls: 1 });
    expect(second).toMatchObject({ resumedFrom: first!.id, stopCause: "input_required", usageSource: "transcript", cost: [own(30)], toolCalls: 1 });
    expect(third).toMatchObject({ resumedFrom: second!.id, cost: [own(7)], toolCalls: 0 });
    expectToAddUp();
  }, SEVERAL_STARTS_MS);

  test("goes on nowhere, and starts no Codex, once Codex lost the thread's rollout", async () => {
    await start(HOSTED(), { calls: [ask], tokens: 100 });
    const resume = await answeredResume();
    rmSync(rollout());
    const refused = await start(resume, { tokens: 1 });
    expect(refused).toMatchObject({ status: 1, stdout: "" });
    expect(refused.stderr).toContain(`role start worker task_id=${task} --host codex --model ${MODEL} --effort low\` and put the answer in it`);
    expect(existsSync(seenFile())).toBe(false);
  }, SEVERAL_STARTS_MS);

  test("a bounded hosted Codex worker launched and resumed by a local planner keeps its subscription, model and effort", async () => {
    const preferred = { model: "luna", effort: "low" };
    writeSetting(store, HUMAN, "role_hosts", { worker: "codex" });
    writeSetting(store, HUMAN, "role_models", { codex: { worker: { ...preferred, range: [preferred, preferred] } } });
    writeFileSync(path.join(codexHome(), "models_cache.json"), JSON.stringify({
      models: [{ slug: MODEL, supported_reasoning_levels: [{ effort: "low" }] }],
    }));
    const env = localSessionEnvironment({ server: serverUrl(), model: LOCAL_MODEL, effort: "high" });

    const asked = await start(["worker", `task_id=${task}`], { calls: [ask], tokens: 100, plan: "pro" }, env);
    expect(asked).toMatchObject({ status: 0, stderr: "" });
    const first = seen();
    expect(first.args.join(" ")).toContain(`-m ${MODEL} -c model_reasoning_effort=low`);
    expect(first.args.some((arg) => arg.startsWith("model_provider="))).toBe(false);
    expect(lastRun()).toMatchObject({ requestedModel: MODEL, effort: "low", billing: "subscription", provider: "openai" });

    expect(await start(await answeredResume(), { tokens: 7, plan: "pro" }, env)).toMatchObject({ status: 0, stderr: "" });
    expect(seen().args).toEqual([...first.args.slice(0, -1), "resume", THREAD, "-"]);
    expect(lastRun()).toMatchObject({ requestedModel: MODEL, effort: "low", billing: "subscription", provider: "openai" });
  }, SEVERAL_STARTS_MS);

  test("on a local server, is given question_ask, and its next turn carries the answer without the local instruction, on the thread's own provider", async () => {
    await start(["worker", `task_id=${task}`, "--host", "codex", "--server", serverUrl(), "--model", LOCAL_MODEL], { calls: [ask], tokens: 100 });
    const first = seen();
    expect(first.prompt).toContain("without asking anything except with mcp__tmb__question_ask");
    expect(first.args.find((arg) => arg.startsWith("mcp_servers.tmb.enabled_tools="))).toContain('"question_ask"');
    expect(lastRun()).toMatchObject({ stopCause: "input_required", provider: "local", cost: [{ model: LOCAL_MODEL, ...own(100) }] });

    expect(await start(await answeredResume(), { tokens: 7 })).toMatchObject({ status: 0, stderr: "" });
    const next = seen();
    expect(next.prompt).toEndWith("The user's answer: JSON, as the other exports do");
    expect(first.args).toContain("--no-subagents");
    expect(next.args).toEqual([...first.args.slice(0, -1).filter((arg) => arg !== "--no-subagents"), "resume", THREAD, "-"]);
    expect(lastRun()).toMatchObject({ model: LOCAL_MODEL, provider: "local", cost: [{ model: LOCAL_MODEL, ...own(7) }] });
    expectToAddUp();
  }, SEVERAL_STARTS_MS);
});
